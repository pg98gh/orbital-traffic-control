import {
  IngestStateSchema,
  ManifestSchema,
  OmmRecordSchema,
  SNAPSHOT_SCHEMA_VERSION,
  type IngestResult,
  type IngestState,
  type Manifest,
  type OmmRecord,
  type SourceStatus,
} from '@otc/schema';
import { z } from 'zod';
import type { AlertSink } from './alert.js';
import { mergeGroups } from './categorize.js';
import type { IngestConfig } from './config.js';
import { MANIFEST_KEY, STATE_KEY, groupCacheKey, ingestLogKey, snapshotKey } from './keys.js';
import type { Logger } from './log.js';
import { buildSnapshot, sha256Hex } from './snapshot.js';
import { SourceHttpError, SourceNetworkError, SourceSizeError, fetchGroup } from './source.js';
import { UnsafeUrlError } from './urlguard.js';
import type { Storage } from './storage.js';
import { validateGroupPayload } from './validate.js';

export interface IngestDeps {
  config: IngestConfig;
  storage: Storage;
  logger: Logger;
  alert: AlertSink;
  now: () => number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
const RUNBOOK = 'docs/OPERATIONS.md#rb-1-daten-veraltet--ingest-schlägt-fehl';

const EMPTY_STATE: IngestState = { lastFetched: {}, lastIngest: null, haltedReason: null };

const CachedGroupSchema = z.object({
  fetchedAt: z.iso.datetime(),
  records: z.array(OmmRecordSchema),
});

async function readJson<T>(storage: Storage, key: string, schema: z.ZodType<T>): Promise<T | null> {
  const bytes = await storage.get(key);
  if (!bytes) return null;
  return schema.parse(JSON.parse(new TextDecoder().decode(bytes)));
}

export async function loadState(storage: Storage): Promise<IngestState> {
  return (await readJson(storage, STATE_KEY, IngestStateSchema)) ?? EMPTY_STATE;
}

export async function loadManifest(storage: Storage): Promise<Manifest | null> {
  return readJson(storage, MANIFEST_KEY, ManifestSchema);
}

class AbortIngest extends Error {
  constructor(
    readonly reason: string,
    readonly options: { halt?: boolean; severity?: 'medium' | 'high' } = {},
  ) {
    super(reason);
  }
}

/**
 * Ein Ingest-Lauf: Abruf → Validierung → Normalisierung → Komprimierung → Hash → Schreiben →
 * Zurücklesen/Prüfen → Manifest (zuletzt). Bei jedem Fehler bleibt das alte Manifest gültig.
 */
export async function runIngest(deps: IngestDeps): Promise<IngestResult> {
  const { config, storage, logger, alert } = deps;
  const startedMs = deps.now();
  const at = new Date(startedMs).toISOString();
  const state = await loadState(storage);

  const finish = async (
    result: IngestResult['result'],
    reason: string,
    patch: Partial<IngestState> = {},
    extra: Record<string, unknown> = {},
  ): Promise<IngestResult> => {
    const outcome: IngestResult = { at, result, reason: reason.slice(0, 500) };
    // Ein übersprungener Lauf überschreibt nicht das Ergebnis des letzten echten Laufs.
    const lastIngest = result === 'skipped' && state.lastIngest ? state.lastIngest : outcome;
    const next: IngestState = { ...state, ...patch, lastIngest };
    try {
      await storage.put(STATE_KEY, JSON.stringify(next));
      await storage.append(
        ingestLogKey(at),
        JSON.stringify({ ...outcome, durationMs: deps.now() - startedMs, ...extra }),
      );
    } catch (err) {
      logger.log('error', 'ingest.state_write_failed', { error: String(err) });
    }
    logger.log(result === 'failed' ? 'error' : 'info', 'ingest.finished', {
      result,
      reason,
      durationMs: deps.now() - startedMs,
      ...extra,
    });
    return outcome;
  };

  if (!config.INGEST_ENABLED) return finish('skipped', 'Ingest per Kill-Switch deaktiviert');
  if (state.haltedReason) {
    return finish(
      'skipped',
      `Ingest angehalten: ${state.haltedReason}. Manuelle Freigabe nötig (RB-1).`,
    );
  }
  if (
    state.lastIngest?.result === 'ok' &&
    startedMs - Date.parse(state.lastIngest.at) < config.MIN_INTERVAL_MINUTES * MIN_MS
  ) {
    return finish(
      'skipped',
      `Letzter erfolgreicher Lauf jünger als ${config.MIN_INTERVAL_MINUTES} min`,
    );
  }

  const lastFetched = { ...state.lastFetched };
  const sources: SourceStatus[] = [];
  try {
    const perGroup: { config: (typeof config.groups)[number]; records: OmmRecord[] }[] = [];
    let total = 0;
    let rejected = 0;

    for (const g of config.groups) {
      // Jede Gruppe höchstens einmal pro Quell-Update laden; sonst Zwischenstand verwenden.
      const prev = lastFetched[g.group];
      if (prev && startedMs - Date.parse(prev) < config.MIN_INTERVAL_MINUTES * MIN_MS) {
        const cached = await readJson(storage, groupCacheKey(g.group), CachedGroupSchema);
        if (cached) {
          perGroup.push({ config: g, records: cached.records });
          sources.push({
            name: config.SOURCE_NAME,
            group: g.group,
            fetchedAt: cached.fetchedAt,
            status: 'skipped',
          });
          continue;
        }
      }
      const text = await fetchGroup(g.group, {
        urlTemplate: config.SOURCE_URL_TEMPLATE,
        userAgent: config.USER_AGENT,
        timeoutMs: config.FETCH_TIMEOUT_MS,
        maxBytes: config.MAX_BYTES_PER_GROUP,
        fixtureDir: config.SOURCE_FIXTURE_DIR,
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
      });
      const fetchedAt = new Date(deps.now()).toISOString();
      lastFetched[g.group] = fetchedAt;
      let v;
      try {
        v = validateGroupPayload(text, startedMs, config.MAX_EPOCH_AGE_DAYS);
      } catch (err) {
        throw new AbortIngest(`Gruppe ${g.group}: ${(err as Error).message}`);
      }
      logger.log(v.rejected > 0 ? 'warn' : 'info', 'ingest.group', {
        group: g.group,
        objectCount: v.valid.length,
        rejected: v.rejected,
        reasons: v.reasons,
        sourceStatus: 200,
      });
      total += v.total;
      rejected += v.rejected;
      perGroup.push({ config: g, records: v.valid });
      sources.push({ name: config.SOURCE_NAME, group: g.group, fetchedAt, status: 'ok' });
      await storage.put(groupCacheKey(g.group), JSON.stringify({ fetchedAt, records: v.valid }));
    }

    if (total > 0 && rejected / total > config.MAX_REJECT_RATIO) {
      throw new AbortIngest(
        `${rejected} von ${total} Datensätzen verworfen (> ${(config.MAX_REJECT_RATIO * 100).toFixed(0)} %)`,
      );
    }
    const objects = mergeGroups(perGroup);
    if (objects.length === 0) throw new AbortIngest('Keine gültigen Objekte erhalten');

    const manifest = await loadManifest(storage);
    if (manifest && objects.length < manifest.current.objectCount * config.MIN_COUNT_RATIO) {
      throw new AbortIngest(
        `Objektanzahl ${objects.length} < ${(config.MIN_COUNT_RATIO * 100).toFixed(0)} % des vorherigen Snapshots (${manifest.current.objectCount})`,
      );
    }

    const built = buildSnapshot(objects, at);
    const key = snapshotKey(built.hash);
    await storage.put(key, built.gzipped);
    const readBack = await storage.get(key);
    if (!readBack || sha256Hex(readBack) !== built.hash) {
      throw new AbortIngest('Zurückgelesener Snapshot stimmt nicht mit dem Hash überein');
    }

    const current = {
      hash: built.hash,
      createdAt: built.createdAt,
      objectCount: built.objectCount,
      bytes: built.bytes,
    };
    const nextManifest: Manifest = {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      current,
      previous:
        manifest && manifest.current.hash !== built.hash
          ? manifest.current
          : (manifest?.previous ?? null),
      sources,
    };
    await storage.put(MANIFEST_KEY, JSON.stringify(nextManifest)); // immer zuletzt

    await cleanup(storage, nextManifest, startedMs, config).catch((err: unknown) =>
      logger.log('warn', 'ingest.cleanup_failed', { error: String(err) }),
    );
    if (rejected > 0) {
      logger.log('warn', 'ingest.rejected_records', { rejected, total });
    }
    return finish(
      'ok',
      `${objects.length} Objekte veröffentlicht`,
      { lastFetched },
      {
        objectCount: objects.length,
        snapshotHash: built.hash,
        rejected,
      },
    );
  } catch (err) {
    let reason: string;
    let halt = false;
    let severity: 'medium' | 'high' = 'medium';
    if (err instanceof SourceHttpError) {
      reason = err.message;
      if ((err.status >= 300 && err.status < 400) || [403, 404, 429].includes(err.status)) {
        halt = true; // Kein Retry, Mensch muss prüfen (Sperre oder URL-Änderung)
        severity = 'high';
      }
    } else if (err instanceof UnsafeUrlError) {
      reason = `Unsicheres Ziel: ${err.message}`;
      halt = true; // möglicher SSRF-/DNS-Rebinding-Versuch → Mensch prüft
      severity = 'high';
    } else if (err instanceof SourceSizeError || err instanceof SourceNetworkError) {
      reason = err.message;
    } else if (err instanceof AbortIngest) {
      reason = err.reason;
      halt = err.options.halt ?? false;
      severity = err.options.severity ?? 'medium';
    } else {
      reason = `Interner Fehler: ${(err as Error).message}`;
    }
    await alert({
      severity,
      title: halt ? 'Ingest angehalten' : 'Ingest fehlgeschlagen, letzter Snapshot bleibt aktiv',
      detail: reason,
      runbook: RUNBOOK,
    });
    return finish('failed', reason, { lastFetched, ...(halt ? { haltedReason: reason } : {}) });
  }
}

/** Entfernt alte Snapshots (nie current/previous), Gruppen-Cache bleibt, Logs nach Aufbewahrungsfrist. */
async function cleanup(storage: Storage, manifest: Manifest, nowMs: number, config: IngestConfig) {
  const keep = new Set([snapshotKey(manifest.current.hash)]);
  if (manifest.previous) keep.add(snapshotKey(manifest.previous.hash));
  for (const f of await storage.list('snapshots/')) {
    if (!keep.has(f.key) && nowMs - f.modifiedMs > config.SNAPSHOT_RETENTION_DAYS * DAY_MS) {
      await storage.delete(f.key);
    }
  }
  for (const f of await storage.list('ingest-log/')) {
    if (nowMs - f.modifiedMs > config.LOG_RETENTION_DAYS * DAY_MS) await storage.delete(f.key);
  }
}

/** Hebt einen Halt (nach 301/403/404) auf. Nur nach Klärung der Ursache durch einen Menschen. */
export async function clearHalt(storage: Storage): Promise<void> {
  const state = await loadState(storage);
  await storage.put(STATE_KEY, JSON.stringify({ ...state, haltedReason: null }));
}

/**
 * Daten-Rollback (RB-3): Manifest zeigt auf `previous`. Der bisher aktuelle Snapshot wird zu
 * `previous`, damit ein erneuter Rollback rückgängig macht.
 */
export async function rollbackData(storage: Storage): Promise<Manifest> {
  const manifest = await loadManifest(storage);
  if (!manifest?.previous) throw new Error('Kein vorheriger Snapshot vorhanden');
  const prevBytes = await storage.get(snapshotKey(manifest.previous.hash));
  if (!prevBytes || sha256Hex(prevBytes) !== manifest.previous.hash) {
    throw new Error('Vorheriger Snapshot fehlt oder ist beschädigt');
  }
  const next: Manifest = { ...manifest, current: manifest.previous, previous: manifest.current };
  await storage.put(MANIFEST_KEY, JSON.stringify(next));
  return next;
}
