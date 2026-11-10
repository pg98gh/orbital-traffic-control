import { z } from 'zod';

export const IngestResultSchema = z.object({
  at: z.iso.datetime(),
  result: z.enum(['ok', 'skipped', 'failed']),
  reason: z.string().max(500),
});
export type IngestResult = z.infer<typeof IngestResultSchema>;

export const HealthSchema = z.object({
  status: z.enum(['ok', 'degraded', 'down']),
  snapshotAgeMinutes: z.number().int().nonnegative().nullable(),
  lastIngest: IngestResultSchema.nullable(),
  version: z.string().max(64),
});
export type Health = z.infer<typeof HealthSchema>;

/** Persistenter Ingest-Zustand (nur serverseitig, enthält keine Nutzerdaten). */
export const IngestStateSchema = z.object({
  lastFetched: z.record(z.string(), z.iso.datetime()),
  lastIngest: IngestResultSchema.nullable(),
  /** Gesetzt, wenn die Quelle mit 301/403/404 geantwortet hat; Ingest bleibt bis zur manuellen Freigabe gestoppt. */
  haltedReason: z.string().max(500).nullable(),
});
export type IngestState = z.infer<typeof IngestStateSchema>;

/** Status-Grenzen laut OPERATIONS.md */
export const DEGRADED_AFTER_MINUTES = 6 * 60;
export const DOWN_AFTER_MINUTES = 48 * 60;

export function healthStatus(snapshotAgeMinutes: number | null): Health['status'] {
  if (snapshotAgeMinutes === null || snapshotAgeMinutes >= DOWN_AFTER_MINUTES) return 'down';
  if (snapshotAgeMinutes >= DEGRADED_AFTER_MINUTES) return 'degraded';
  return 'ok';
}
