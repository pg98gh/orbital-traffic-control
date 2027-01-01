import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { CACHE } from './headers.js';
import { negotiateEncoding } from './encoding.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.gz': 'application/gzip',
  '.ktx2': 'image/ktx2',
  '.glb': 'model/gltf-binary',
  '.xml': 'application/xml',
};

export interface StaticFile {
  body: Uint8Array;
  type: string;
  cacheControl: string;
  encoding: 'br' | 'gzip' | null;
  etag: string;
}

export function cacheControlFor(urlPath: string): string {
  if (urlPath.startsWith('/assets/')) return CACHE.immutable; // gehashte Dateinamen
  if (urlPath.startsWith('/cesium/')) return CACHE.immutable; // versionierter Pfad
  if (urlPath === '/sw.js') return CACHE.noCache;
  if (urlPath === '/' || urlPath.endsWith('.html')) return CACHE.html;
  if (urlPath.startsWith('/fallback/')) return CACHE.short;
  return CACHE.day;
}

/**
 * Statische Dateien aus WEB_ROOT. Liefert vorkomprimierte Varianten (.br/.gz, beim Build erzeugt),
 * wenn der Client sie akzeptiert. Kein Verzeichnis-Listing, keine Dotfiles, kein Pfad-Traversal.
 */
export class StaticFiles {
  private readonly root: string;
  static readonly MAX_ENTRIES = 5000;
  private readonly cache = new Map<string, StaticFile>();

  constructor(
    root: string,
    private readonly cacheInMemory = true,
  ) {
    this.root = resolve(root);
  }

  private safePath(urlPath: string): string | null {
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    if (decoded.includes('\0') || decoded.split('/').some((seg) => seg.startsWith('.')))
      return null;
    const p = resolve(this.root, `.${decoded}`);
    if (p !== this.root && !p.startsWith(this.root + sep)) return null;
    return p;
  }

  async get(urlPath: string, acceptEncoding: string): Promise<StaticFile | null> {
    // RFC-konform (q=0 schließt aus); br nur, wenn lieber als gzip oder gleich gern
    const wantsBr = negotiateEncoding(acceptEncoding, ['br', 'gzip']) === 'br';
    const wantsGzip = negotiateEncoding(acceptEncoding, ['gzip']) === 'gzip';
    const key = `${urlPath}|${wantsBr ? 'br' : wantsGzip ? 'gz' : 'id'}`;
    const hit = this.cacheInMemory ? this.cache.get(key) : undefined;
    if (hit) return hit;
    const file = await this.load(urlPath, wantsBr, wantsGzip);
    // Nur Treffer cachen (Fehltreffer würden bei zufälligen URLs den Speicher füllen) und begrenzt
    if (this.cacheInMemory && file && this.cache.size < StaticFiles.MAX_ENTRIES)
      this.cache.set(key, file);
    return file;
  }

  private async load(
    urlPath: string,
    wantsBr: boolean,
    wantsGzip: boolean,
  ): Promise<StaticFile | null> {
    const p = this.safePath(urlPath);
    if (!p) return null;
    try {
      const s = await stat(p);
      if (!s.isFile()) return null;
    } catch {
      return null;
    }
    const ext = extname(p).toLowerCase();
    const type = TYPES[ext] ?? 'application/octet-stream';
    const base = { type, cacheControl: cacheControlFor(urlPath) };
    // Bereits komprimierte Formate nicht erneut verpacken
    if (ext !== '.gz') {
      for (const [enc, suffix, wanted] of [
        ['br', '.br', wantsBr],
        ['gzip', '.gz', wantsGzip],
      ] as const) {
        if (!wanted) continue;
        try {
          const body = new Uint8Array(await readFile(p + suffix));
          return { ...base, body, encoding: enc, etag: `"${s32(body)}-${enc}"` };
        } catch {
          /* keine vorkomprimierte Variante */
        }
      }
    }
    const body = new Uint8Array(await readFile(p));
    return { ...base, body, encoding: null, etag: `"${s32(body)}"` };
  }
}

/** Schneller, nicht-kryptografischer Hash für ETags (FNV-1a 32 Bit + Länge). */
function s32(data: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i] ?? 0;
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}-${data.length.toString(16)}`;
}
