import { ManifestSchema, SnapshotSchema, type Manifest, type Snapshot } from '@otc/schema';

export type DataSource = 'current' | 'previous' | 'cache' | 'fallback';

export interface LoadResult {
  snapshot: Snapshot;
  source: DataSource;
  manifest: Manifest | null;
  /** Hash, unter dem der Snapshot geladen wurde (null für Cache/Fallback) */
  hash: string | null;
}

export interface LoaderDeps {
  fetch: typeof fetch;
  /** Liest/schreibt den zuletzt erfolgreich geladenen Snapshot (Cache Storage). */
  lastSnapshot: {
    read(): Promise<Snapshot | null>;
    write(snapshot: Snapshot): Promise<void>;
  };
  decompressGzip(data: ArrayBuffer): Promise<string>;
  manifestTimeoutMs?: number;
  snapshotTimeoutMs?: number;
}

export class LoadError extends Error {
  constructor(readonly attempts: string[]) {
    super('Keine Datenquelle verfügbar');
    this.name = 'LoadError';
  }
}

async function getJson(f: typeof fetch, url: string, timeoutMs: number): Promise<unknown> {
  const res = await f(url, { signal: AbortSignal.timeout(timeoutMs), credentials: 'same-origin' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

export async function loadManifest(deps: LoaderDeps): Promise<Manifest> {
  return ManifestSchema.parse(
    await getJson(deps.fetch, '/api/manifest', deps.manifestTimeoutMs ?? 5000),
  );
}

export async function loadSnapshotByHash(deps: LoaderDeps, hash: string): Promise<Snapshot> {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Ungültiger Hash');
  return SnapshotSchema.parse(
    await getJson(deps.fetch, `/api/snapshot/${hash}`, deps.snapshotTimeoutMs ?? 60_000),
  );
}

/**
 * Lade-Kette (ARCHITECTURE.md): Manifest → current → previous → letzter gespeicherter Snapshot →
 * mitgelieferter Fallback → Fehler. Ab Stufe 2 zeigt die UI ein Banner mit Datenalter.
 */
export async function loadData(deps: LoaderDeps): Promise<LoadResult> {
  const attempts: string[] = [];
  let manifest: Manifest | null = null;
  try {
    manifest = await loadManifest(deps);
  } catch (err) {
    attempts.push(`manifest: ${(err as Error).message}`);
  }
  if (manifest) {
    const candidates: [DataSource, string][] = [['current', manifest.current.hash]];
    if (manifest.previous) candidates.push(['previous', manifest.previous.hash]);
    for (const [source, hash] of candidates) {
      try {
        const snapshot = await loadSnapshotByHash(deps, hash);
        await deps.lastSnapshot.write(snapshot).catch(() => undefined);
        return { snapshot, source, manifest, hash };
      } catch (err) {
        attempts.push(`${source}: ${(err as Error).message}`);
      }
    }
  }
  try {
    const cached = await deps.lastSnapshot.read();
    if (cached)
      return { snapshot: SnapshotSchema.parse(cached), source: 'cache', manifest, hash: null };
    attempts.push('cache: leer');
  } catch (err) {
    attempts.push(`cache: ${(err as Error).message}`);
  }
  try {
    const res = await deps.fetch('/fallback/snapshot.json.gz', {
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await deps.decompressGzip(await res.arrayBuffer());
    return {
      snapshot: SnapshotSchema.parse(JSON.parse(text)),
      source: 'fallback',
      manifest,
      hash: null,
    };
  } catch (err) {
    attempts.push(`fallback: ${(err as Error).message}`);
  }
  throw new LoadError(attempts);
}

export const STALE_AFTER_MS = 7 * 86_400_000;

export function isStale(snapshot: Pick<Snapshot, 'createdAt'>, nowMs: number): boolean {
  return nowMs - Date.parse(snapshot.createdAt) > STALE_AFTER_MS;
}
