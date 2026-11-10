import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Alert } from '../src/alert.js';
import { loadConfig, type IngestConfig } from '../src/config.js';
import type { IngestDeps } from '../src/ingest.js';
import type { Logger, LogLevel } from '../src/log.js';
import { MemoryStorage } from '../src/storage.js';

export const FIXTURE_DIR = fileURLToPath(new URL('./fixtures/', import.meta.url));
/** Fixtures haben Epoche ~2026-11-01T12:00Z; „jetzt“ liegt einen Tag später. */
export const NOW = Date.parse('2026-11-02T00:17:00Z');

export function loadValidFixtures(): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const f of readdirSync(`${FIXTURE_DIR}valid`)) {
    out[f.replace(/\.json$/, '')] = JSON.parse(
      readFileSync(`${FIXTURE_DIR}valid/${f}`, 'utf8'),
    ) as unknown[];
  }
  return out;
}

export function readFixture(name: string): string {
  return readFileSync(`${FIXTURE_DIR}${name}`, 'utf8');
}

export type Responder = (group: string, url: string) => Response | Promise<Response>;

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function fakeFetch(responder: Responder) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const group = new URL(url).searchParams.get('GROUP') ?? '';
    return responder(group, url);
  }) as typeof fetch;
  return { impl, calls };
}

export function fixtureResponder(overrides: Partial<Record<string, unknown>> = {}): Responder {
  const data = loadValidFixtures();
  return (group) => {
    if (group in overrides) {
      const o = overrides[group];
      if (o instanceof Response) return o;
      return jsonResponse(o);
    }
    return jsonResponse(data[group] ?? []);
  };
}

export class CapturingLogger implements Logger {
  readonly entries: { level: LogLevel; event: string; fields: Record<string, unknown> }[] = [];
  log(level: LogLevel, event: string, fields: Record<string, unknown> = {}) {
    this.entries.push({ level, event, fields });
  }
  has(event: string, level?: LogLevel) {
    return this.entries.some((e) => e.event === event && (!level || e.level === level));
  }
}

export function testConfig(env: Record<string, string> = {}): IngestConfig {
  return loadConfig({ DATA_DIR: '/unused', ENVIRONMENT: 'test', ...env });
}

export function makeDeps(
  responder: Responder,
  opts: { storage?: MemoryStorage; now?: number; env?: Record<string, string> } = {},
) {
  const storage = opts.storage ?? new MemoryStorage();
  let now = opts.now ?? NOW;
  storage.now = () => now;
  const alerts: Alert[] = [];
  const logger = new CapturingLogger();
  const sleeps: number[] = [];
  const f = fakeFetch(responder);
  const deps: IngestDeps = {
    config: testConfig(opts.env),
    storage,
    logger,
    alert: async (a) => {
      alerts.push(a);
    },
    now: () => now,
    fetchImpl: f.impl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  };
  return {
    deps,
    storage,
    alerts,
    logger,
    sleeps,
    calls: f.calls,
    advance: (ms: number) => {
      now += ms;
    },
  };
}
