import { json2satrec, sgp4, type SatRec } from 'satellite.js';
import type { OmmRecord } from '@otc/schema';
import { parseEpochUtc } from './time.js';

export type { SatRec } from 'satellite.js';

export type InvalidReason =
  | 'non-finite'
  | 'eccentricity'
  | 'mean-motion'
  | 'inclination'
  | 'epoch'
  | 'sgp4-init'
  | 'sgp4-propagation';

export type SatrecResult = { ok: true; satrec: SatRec } | { ok: false; reason: InvalidReason };

const NUMERIC_FIELDS = [
  'MEAN_MOTION',
  'ECCENTRICITY',
  'INCLINATION',
  'RA_OF_ASC_NODE',
  'ARG_OF_PERICENTER',
  'MEAN_ANOMALY',
  'BSTAR',
  'MEAN_MOTION_DOT',
  'MEAN_MOTION_DDOT',
] as const;

/**
 * OMM-Datensatz → SGP4-satrec. Liefert nie eine Exception; ungültige Bahnen werden mit Grund
 * gemeldet, damit das Objekt als „ungültig“ markiert werden kann (BUILD_PLAN Phase 1).
 * Es wird ausschließlich OMM verarbeitet (ADR-003), auch für 6-stellige NORAD-IDs.
 */
export function ommToSatrec(omm: OmmRecord): SatrecResult {
  for (const f of NUMERIC_FIELDS) {
    if (!Number.isFinite(omm[f])) return { ok: false, reason: 'non-finite' };
  }
  if (omm.ECCENTRICITY < 0 || omm.ECCENTRICITY >= 1) return { ok: false, reason: 'eccentricity' };
  if (omm.MEAN_MOTION <= 0) return { ok: false, reason: 'mean-motion' };
  if (omm.INCLINATION < 0 || omm.INCLINATION > 180) return { ok: false, reason: 'inclination' };
  const epochMs = parseEpochUtc(omm.EPOCH);
  if (!Number.isFinite(epochMs)) return { ok: false, reason: 'epoch' };

  let satrec: SatRec;
  try {
    satrec = json2satrec({
      OBJECT_NAME: omm.OBJECT_NAME,
      OBJECT_ID: omm.OBJECT_ID ?? '',
      // Normalisiert (UTC, „Z“): satellite.js hängt sonst blind „Z“ an und liefert bei
      // Suffixen wie „+00:00“ oder „z“ jdsatepoch = NaN
      EPOCH: new Date(epochMs).toISOString(),
      MEAN_MOTION: omm.MEAN_MOTION,
      ECCENTRICITY: omm.ECCENTRICITY,
      INCLINATION: omm.INCLINATION,
      RA_OF_ASC_NODE: omm.RA_OF_ASC_NODE,
      ARG_OF_PERICENTER: omm.ARG_OF_PERICENTER,
      MEAN_ANOMALY: omm.MEAN_ANOMALY,
      NORAD_CAT_ID: omm.NORAD_CAT_ID,
      ELEMENT_SET_NO: omm.ELEMENT_SET_NO ?? 999,
      BSTAR: omm.BSTAR,
      MEAN_MOTION_DOT: omm.MEAN_MOTION_DOT,
      MEAN_MOTION_DDOT: omm.MEAN_MOTION_DDOT,
    });
  } catch {
    return { ok: false, reason: 'sgp4-init' };
  }
  if (satrec.error !== 0) return { ok: false, reason: 'sgp4-init' };
  if (!Number.isFinite(satrec.jdsatepoch)) return { ok: false, reason: 'epoch' };
  return { ok: true, satrec };
}

/**
 * Testpropagation zur Epoche (Pflichtprüfung im Ingest, DATA_SOURCES.md).
 * true, wenn SGP4 zur Epoche eine endliche Position liefert.
 */
export function canPropagateAtEpoch(satrec: SatRec): boolean {
  const pv = sgp4(satrec, 0);
  if (!pv) return false;
  const { x, y, z } = pv.position;
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z);
}
