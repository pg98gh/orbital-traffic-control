import { sgp4, type SatRec } from 'satellite.js';
import { MS_PER_MIN } from './constants.js';
import { ecefToGeodetic, eciToEcef, type Geodetic, type Vec3 } from './coords.js';
import { gmst, julianDate, msFromJulianDate } from './time.js';

export interface OrbitState {
  timeMs: number;
  /** TEME-Position [km] */
  eci: Vec3;
  /** TEME-Geschwindigkeit [km/s] */
  velocityEci: Vec3;
  /** Erdfeste Position [km] */
  ecef: Vec3;
  geodetic: Geodetic;
  /** Betrag der inertialen Geschwindigkeit [km/s] */
  speedKmS: number;
}

/** Epoche eines satrec in ms (UTC). */
export function satrecEpochMs(satrec: SatRec): number {
  return msFromJulianDate(satrec.jdsatepoch);
}

/** Minuten seit Epoche für SGP4. */
export function minutesSinceEpoch(satrec: SatRec, timeMs: number): number {
  return (julianDate(timeMs) - satrec.jdsatepoch) * (86_400_000 / MS_PER_MIN);
}

/** TEME-Position/Geschwindigkeit oder null bei SGP4-Fehler (z. B. Zerfall). */
export function propagateEci(satrec: SatRec, timeMs: number): { r: Vec3; v: Vec3 } | null {
  const pv = sgp4(satrec, minutesSinceEpoch(satrec, timeMs));
  if (!pv) return null;
  const r = pv.position;
  const v = pv.velocity;
  if (
    !Number.isFinite(r.x) ||
    !Number.isFinite(r.y) ||
    !Number.isFinite(r.z) ||
    !Number.isFinite(v.x) ||
    !Number.isFinite(v.y) ||
    !Number.isFinite(v.z)
  ) {
    return null;
  }
  return { r: { x: r.x, y: r.y, z: r.z }, v: { x: v.x, y: v.y, z: v.z } };
}

/** Vollständiger Bahnzustand zu einem Zeitpunkt; null wenn das Objekt nicht propagierbar ist. */
export function propagate(satrec: SatRec, timeMs: number): OrbitState | null {
  const pv = propagateEci(satrec, timeMs);
  if (!pv) return null;
  const ecef = eciToEcef(pv.r, gmst(timeMs));
  return {
    timeMs,
    eci: pv.r,
    velocityEci: pv.v,
    ecef,
    geodetic: ecefToGeodetic(ecef),
    speedKmS: Math.hypot(pv.v.x, pv.v.y, pv.v.z),
  };
}

/**
 * Batch-Propagation in ein vorab alloziertes Float64Array (3 Werte pro Objekt, ECEF).
 * Ungültige/zerfallene Objekte erhalten NaN. `scale` erlaubt z. B. Meter (1000) für Cesium.
 * Keine Allokationen pro Objekt außer dem Rückgabeobjekt von SGP4 selbst.
 *
 * @returns Anzahl gültiger Positionen
 */
export function propagateBatchEcef(
  satrecs: readonly (SatRec | null)[],
  timeMs: number,
  out: Float64Array,
  scale = 1,
): number {
  if (out.length < satrecs.length * 3) {
    throw new RangeError('Ausgabepuffer zu klein');
  }
  const g = gmst(timeMs);
  const c = Math.cos(g);
  const s = Math.sin(g);
  const jd = julianDate(timeMs);
  let valid = 0;
  for (let i = 0; i < satrecs.length; i++) {
    const satrec = satrecs[i];
    const o = i * 3;
    const pv = satrec ? sgp4(satrec, (jd - satrec.jdsatepoch) * 1440) : null;
    const r = pv?.position;
    if (!r || !Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.z)) {
      out[o] = Number.NaN;
      out[o + 1] = Number.NaN;
      out[o + 2] = Number.NaN;
      continue;
    }
    out[o] = (c * r.x + s * r.y) * scale;
    out[o + 1] = (-s * r.x + c * r.y) * scale;
    out[o + 2] = r.z * scale;
    valid++;
  }
  return valid;
}

/**
 * Bahnlinie im erdfesten System: `points` Stützpunkte über eine Umlaufperiode, zentriert um
 * `centerMs`. Ungültige Punkte werden ausgelassen.
 */
export function orbitTrackEcef(
  satrec: SatRec,
  centerMs: number,
  periodMinutes: number,
  points = 180,
): Vec3[] {
  const track: Vec3[] = [];
  const spanMs = periodMinutes * MS_PER_MIN;
  const startMs = centerMs - spanMs / 2;
  for (let i = 0; i <= points; i++) {
    const t = startMs + (spanMs * i) / points;
    const pv = propagateEci(satrec, t);
    if (pv) track.push(eciToEcef(pv.r, gmst(t)));
  }
  return track;
}
