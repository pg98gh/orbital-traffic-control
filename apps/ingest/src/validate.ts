import { OmmRecordSchema, type OmmRecord } from '@otc/schema';
import { canPropagateAtEpoch, ommToSatrec, parseEpochUtc } from '@otc/orbit-core';

export type RejectReason =
  | 'schema'
  | 'epoch-invalid'
  | 'epoch-future'
  | 'epoch-too-old'
  | 'mean-motion'
  | 'eccentricity'
  | 'inclination'
  | 'propagation';

export interface ValidationResult {
  valid: OmmRecord[];
  total: number;
  rejected: number;
  reasons: Partial<Record<RejectReason, number>>;
}

const DAY_MS = 86_400_000;

/** Prüft einen einzelnen Datensatz (Plausibilitätsgrenzen aus DATA_SOURCES.md). */
export function checkRecord(
  raw: unknown,
  nowMs: number,
  maxEpochAgeDays: number,
): { ok: true; record: OmmRecord } | { ok: false; reason: RejectReason } {
  const parsed = OmmRecordSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: 'schema' };
  const r = parsed.data;
  const epochMs = parseEpochUtc(r.EPOCH);
  if (!Number.isFinite(epochMs)) return { ok: false, reason: 'epoch-invalid' };
  if (epochMs > nowMs + DAY_MS) return { ok: false, reason: 'epoch-future' };
  if (epochMs < nowMs - maxEpochAgeDays * DAY_MS) return { ok: false, reason: 'epoch-too-old' };
  if (!(r.MEAN_MOTION > 0 && r.MEAN_MOTION < 18)) return { ok: false, reason: 'mean-motion' };
  if (!(r.ECCENTRICITY >= 0 && r.ECCENTRICITY < 1)) return { ok: false, reason: 'eccentricity' };
  if (!(r.INCLINATION >= 0 && r.INCLINATION <= 180)) return { ok: false, reason: 'inclination' };
  const s = ommToSatrec(r);
  if (!s.ok || !canPropagateAtEpoch(s.satrec)) return { ok: false, reason: 'propagation' };
  return { ok: true, record: r };
}

/**
 * Parst und validiert die Antwort einer Gruppe. Wirft bei ungültigem JSON oder wenn die
 * Antwort kein Array ist; einzelne ungültige Datensätze werden gezählt und verworfen.
 */
export function validateGroupPayload(
  text: string,
  nowMs: number,
  maxEpochAgeDays: number,
): ValidationResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Antwort ist kein gültiges JSON');
  }
  if (!Array.isArray(data)) throw new Error('Antwort ist kein JSON-Array');
  const valid: OmmRecord[] = [];
  const reasons: Partial<Record<RejectReason, number>> = {};
  for (const item of data) {
    const res = checkRecord(item, nowMs, maxEpochAgeDays);
    if (res.ok) valid.push(res.record);
    else reasons[res.reason] = (reasons[res.reason] ?? 0) + 1;
  }
  return { valid, total: data.length, rejected: data.length - valid.length, reasons };
}
