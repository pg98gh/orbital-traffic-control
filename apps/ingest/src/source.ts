import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  UnsafeUrlError,
  assertPublicResolution,
  assertSafeOutboundUrl,
  createGuardedFetch,
  dnsResolver,
  type HostResolver,
} from './urlguard.js';

/** Nicht-200-Antwort der Quelle. Laut Usage-Policy: kein automatischer Retry. */
export class SourceHttpError extends Error {
  constructor(
    readonly status: number,
    readonly group: string,
  ) {
    super(`Quelle antwortet HTTP ${status} für Gruppe ${group}`);
    this.name = 'SourceHttpError';
  }
}

export class SourceSizeError extends Error {
  constructor(
    readonly group: string,
    readonly limit: number,
  ) {
    super(`Antwort für Gruppe ${group} überschreitet ${limit} Bytes`);
    this.name = 'SourceSizeError';
  }
}

export class SourceNetworkError extends Error {
  constructor(
    readonly group: string,
    readonly attempts: number,
    cause: unknown,
  ) {
    super(`Netzwerkfehler für Gruppe ${group} nach ${attempts} Versuchen`, { cause });
    this.name = 'SourceNetworkError';
  }
}

export interface FetchOptions {
  urlTemplate: string;
  userAgent: string;
  timeoutMs: number;
  maxBytes: number;
  /** Lokale Fixtures statt HTTP (Entwicklung, E2E). */
  fixtureDir?: string | undefined;
  fetchImpl?: typeof fetch;
  /**
   * DNS-Auflösung für die SSRF-Prüfung. Standard: echte Auflösung. Achtung: mit eigenem `fetchImpl`
   * (nur Tests) entfällt die Prüfung je Verbindung; dann wird nur vorab geprüft, wenn `resolveHost` gesetzt ist.
   */
  resolveHost?: HostResolver;
  sleep?: (ms: number) => Promise<void>;
  /** Maximal 2 Wiederholungen, nur bei Netzwerkfehler/Timeout (DATA_SOURCES.md). */
  maxRetries?: number;
  backoffMs?: number;
}

function isTimeout(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function readLimited(res: Response, maxBytes: number, group: string): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? 'NaN');
  if (Number.isFinite(declared) && declared > maxBytes) throw new SourceSizeError(group, maxBytes);
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new SourceSizeError(group, maxBytes);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Lädt eine Gruppe als Text (JSON). Wirft eine der Source*-Fehlerklassen. */
export async function fetchGroup(group: string, opts: FetchOptions): Promise<string> {
  if (opts.fixtureDir) {
    const text = await readFile(join(opts.fixtureDir, `${group}.json`), 'utf8');
    if (Buffer.byteLength(text) > opts.maxBytes) throw new SourceSizeError(group, opts.maxBytes);
    return text;
  }
  // Standard: guardedFetch prüft bei jeder Verbindung die tatsächlich verwendeten Adressen (SSRF/Rebinding)
  const doFetch = opts.fetchImpl ?? createGuardedFetch(opts.resolveHost ?? dnsResolver);
  const sleep = opts.sleep ?? defaultSleep;
  const maxRetries = opts.maxRetries ?? 2;
  const backoff = opts.backoffMs ?? 5000;
  const url = opts.urlTemplate.replace('{group}', encodeURIComponent(group));
  const target = assertSafeOutboundUrl(url);
  const resolver = opts.resolveHost ?? (opts.fetchImpl ? null : dnsResolver);
  if (resolver) {
    try {
      await assertPublicResolution(target.hostname, resolver);
    } catch (err) {
      if (err instanceof UnsafeUrlError) throw err;
      throw new SourceNetworkError(group, 1, err); // DNS-Fehler
    }
  }
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) await sleep(backoff * 2 ** (attempt - 1));
    let res: Response;
    try {
      res = await doFetch(url, {
        headers: { 'User-Agent': opts.userAgent, Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
    } catch (err) {
      if (err instanceof UnsafeUrlError) throw err;
      lastErr = err;
      if (isTimeout(err)) continue; // nur Timeout → Retry (DATA_SOURCES.md)
      throw new SourceNetworkError(group, attempt + 1, err);
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => undefined);
      throw new SourceHttpError(res.status, group);
    }
    try {
      return await readLimited(res, opts.maxBytes, group);
    } catch (err) {
      if (err instanceof SourceSizeError) throw err;
      lastErr = err;
      if (isTimeout(err)) continue; // Lese-Timeout → Retry
      throw new SourceNetworkError(group, attempt + 1, err);
    }
  }
  throw new SourceNetworkError(group, maxRetries + 1, lastErr);
}
