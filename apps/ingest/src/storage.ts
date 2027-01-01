import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * Objektspeicher-Abstraktion (ersetzt R2, siehe ADR-004). Schlüssel sind relative Pfade aus
 * einer festen Zeichenmenge; Nutzereingaben werden nie ungeprüft zu Schlüsseln.
 */
export interface Storage {
  get(key: string): Promise<Uint8Array | null>;
  /** Atomar: Leser sehen entweder die alte oder die neue Datei, nie eine halbe. */
  put(key: string, data: Uint8Array | string): Promise<void>;
  append(key: string, line: string): Promise<void>;
  list(prefix: string): Promise<{ key: string; modifiedMs: number }[]>;
  delete(key: string): Promise<void>;
}

const SEGMENT = /^[a-z0-9][a-z0-9._-]{0,127}$/;

export function assertValidKey(key: string): void {
  const segments = key.split('/');
  if (key.length > 512 || key.includes('..') || !segments.every((seg) => SEGMENT.test(seg))) {
    throw new Error(`Ungültiger Speicherschlüssel`);
  }
}

/** Lesen/Anhängen ohne symbolische Links im letzten Pfadteil (O_NOFOLLOW → ELOOP); Verzeichnisse prüft `realDirs`. */
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
/** Name der temporären Dateien von `put` (Ziel + `.tmp-` + 12 Hex-Zeichen). */
const TMP_NAME = /\.tmp-[0-9a-f]{12}$/;

export interface FsStorageOptions {
  /** Nur für Tests: meldet jeden fsync-Aufruf. */
  onSync?: (what: 'file' | 'dir') => void;
}

export class FsStorage implements Storage {
  private readonly root: string;
  private readonly onSync: FsStorageOptions['onSync'];

  constructor(root: string, opts: FsStorageOptions = {}) {
    this.root = resolve(root);
    this.onSync = opts.onSync;
  }

  private path(key: string): string {
    assertValidKey(key);
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new Error('Ungültiger Speicherschlüssel');
    return p;
  }

  /**
   * Jedes Verzeichnis zwischen Wurzel und `dir` (einschließlich) muss ein echtes Verzeichnis sein,
   * kein symbolischer Link (O_NOFOLLOW schützt nur den letzten Pfadteil). Fehlende Teile sind erlaubt.
   */
  private async realDirs(dir: string): Promise<void> {
    let cur = this.root;
    for (const seg of relative(this.root, dir).split(sep).filter(Boolean)) {
      cur = join(cur, seg);
      try {
        const st = await lstat(cur);
        if (st.isSymbolicLink() || !st.isDirectory())
          throw new Error('Speicherpfad enthält einen symbolischen Link oder keine Verzeichnisse');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw err;
      }
    }
  }

  async get(key: string): Promise<Uint8Array | null> {
    const p = this.path(key);
    await this.realDirs(dirname(p));
    try {
      const fh = await open(p, constants.O_RDONLY | NOFOLLOW);
      try {
        return new Uint8Array(await fh.readFile());
      } finally {
        await fh.close();
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async put(key: string, data: Uint8Array | string): Promise<void> {
    const target = this.path(key);
    await this.realDirs(dirname(target));
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${randomBytes(6).toString('hex')}`;
    try {
      // O_EXCL: legt garantiert eine neue Datei an, schreibt nie durch einen vorhandenen Link
      const fh = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
      try {
        await fh.writeFile(data);
        await fh.sync(); // Inhalt liegt auf dem Datenträger, bevor der Name umgehängt wird
        this.onSync?.('file');
      } finally {
        await fh.close();
      }
      await rename(tmp, target); // ersetzt auch einen Link selbst, nie dessen Ziel
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    await this.syncDir(dirname(target)); // das Umbenennen überlebt einen Stromausfall
  }

  private async syncDir(dir: string): Promise<void> {
    const fh = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      await fh.sync();
      this.onSync?.('dir');
    } finally {
      await fh.close();
    }
  }

  async append(key: string, line: string): Promise<void> {
    const target = this.path(key);
    await this.realDirs(dirname(target));
    await mkdir(dirname(target), { recursive: true });
    const fh = await open(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | NOFOLLOW,
      0o644,
    );
    try {
      await fh.writeFile(line.endsWith('\n') ? line : `${line}\n`);
    } finally {
      await fh.close();
    }
  }

  async list(prefix: string): Promise<{ key: string; modifiedMs: number }[]> {
    const dir = this.path(prefix.replace(/\/$/, ''));
    await this.realDirs(dir);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const out: { key: string; modifiedMs: number }[] = [];
    for (const name of names) {
      if (name.includes('.tmp-')) continue;
      const s = await lstat(join(dir, name)); // Links werden nie gelistet
      if (s.isFile())
        out.push({ key: `${prefix.replace(/\/$/, '')}/${name}`, modifiedMs: s.mtimeMs });
    }
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

  async delete(key: string): Promise<void> {
    const p = this.path(key);
    await this.realDirs(dirname(p));
    await rm(p, { force: true });
  }

  /**
   * Entfernt Temp-Dateien, die ein abgestürzter Lauf (OOM, SIGKILL) hinterlassen hat und die älter als
   * `maxAgeMs` sind (laufende Schreibvorgänge bleiben unberührt). Folgt keinen Links, löscht nur
   * reguläre Dateien mit dem Namensmuster von `put`. Gibt die Anzahl gelöschter Dateien zurück.
   */
  async removeStaleTemp(maxAgeMs: number, nowMs: number): Promise<number> {
    let removed = 0;
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 4) return; // Schlüssel sind flach; schützt vor tiefen, fremden Bäumen
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw err;
      }
      for (const name of names) {
        const p = join(dir, name);
        const st = await lstat(p);
        if (st.isDirectory()) await walk(p, depth + 1);
        else if (st.isFile() && TMP_NAME.test(name) && nowMs - st.mtimeMs > maxAgeMs) {
          await rm(p, { force: true });
          removed++;
        }
      }
    };
    await walk(this.root, 0);
    return removed;
  }
}

/** In-Memory-Speicher für Tests, mit optional injizierbaren Fehlern. */
export class MemoryStorage implements Storage {
  readonly files = new Map<string, { data: Uint8Array; modifiedMs: number }>();
  failPut: ((key: string) => boolean) | null = null;
  now: () => number = () => Date.now();

  async get(key: string): Promise<Uint8Array | null> {
    assertValidKey(key);
    return this.files.get(key)?.data ?? null;
  }

  async put(key: string, data: Uint8Array | string): Promise<void> {
    assertValidKey(key);
    if (this.failPut?.(key)) throw new Error(`Simulierter Schreibfehler: ${key}`);
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    this.files.set(key, { data: bytes, modifiedMs: this.now() });
  }

  async append(key: string, line: string): Promise<void> {
    const old = (await this.get(key)) ?? new Uint8Array();
    const add = new TextEncoder().encode(line.endsWith('\n') ? line : `${line}\n`);
    const merged = new Uint8Array(old.length + add.length);
    merged.set(old);
    merged.set(add, old.length);
    this.files.set(key, { data: merged, modifiedMs: this.now() });
  }

  async list(prefix: string): Promise<{ key: string; modifiedMs: number }[]> {
    const p = prefix.endsWith('/') ? prefix : `${prefix}/`;
    return [...this.files.entries()]
      .filter(([k]) => k.startsWith(p))
      .map(([key, v]) => ({ key, modifiedMs: v.modifiedMs }))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  async delete(key: string): Promise<void> {
    assertValidKey(key);
    this.files.delete(key);
  }
}
