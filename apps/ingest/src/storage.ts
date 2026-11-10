import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
  appendFile,
} from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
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

export class FsStorage implements Storage {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(key: string): string {
    assertValidKey(key);
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new Error('Ungültiger Speicherschlüssel');
    return p;
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await readFile(this.path(key)));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async put(key: string, data: Uint8Array | string): Promise<void> {
    const target = this.path(key);
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${randomBytes(6).toString('hex')}`;
    await writeFile(tmp, data, { mode: 0o644 });
    await rename(tmp, target);
  }

  async append(key: string, line: string): Promise<void> {
    const target = this.path(key);
    await mkdir(dirname(target), { recursive: true });
    await appendFile(target, line.endsWith('\n') ? line : `${line}\n`, { mode: 0o644 });
  }

  async list(prefix: string): Promise<{ key: string; modifiedMs: number }[]> {
    const dir = this.path(prefix.replace(/\/$/, ''));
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
      const s = await stat(join(dir, name));
      if (s.isFile())
        out.push({ key: `${prefix.replace(/\/$/, '')}/${name}`, modifiedMs: s.mtimeMs });
    }
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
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
    this.files.delete(key);
  }
}
