import type { OmmRecord } from '@otc/schema';
import { EARTH_RADIUS_KM, MU_EARTH_KM3_S2 } from './constants.js';

export type OrbitClass = 'LEO' | 'MEO' | 'GEO' | 'HEO';

export interface OrbitParameters {
  periodMinutes: number;
  semiMajorAxisKm: number;
  apogeeKm: number;
  perigeeKm: number;
  inclinationDeg: number;
  eccentricity: number;
  orbitClass: OrbitClass;
}

/** Siderischer Tag in Minuten (Periode einer geosynchronen Bahn). */
export const SIDEREAL_DAY_MIN = 1436.0682;

/**
 * Orbitklasse:
 * - HEO: Exzentrizität ≥ 0,25 (z. B. Molniya, GTO)
 * - GEO: geosynchron (Periode ±60 min um einen siderischen Tag) und nahezu kreisförmig (e < 0,05)
 * - LEO: Apogäum < 2000 km
 * - MEO: alles Übrige (inkl. seltener Bahnen oberhalb GEO)
 */
export function classifyOrbit(
  periodMinutes: number,
  eccentricity: number,
  apogeeKm: number,
): OrbitClass {
  if (eccentricity >= 0.25) return 'HEO';
  if (Math.abs(periodMinutes - SIDEREAL_DAY_MIN) <= 60 && eccentricity < 0.05) return 'GEO';
  if (apogeeKm < 2000) return 'LEO';
  return 'MEO';
}

/** Bahnparameter aus den mittleren OMM-Elementen (Kepler, ohne Störungen). */
export function orbitParameters(
  omm: Pick<OmmRecord, 'MEAN_MOTION' | 'ECCENTRICITY' | 'INCLINATION'>,
): OrbitParameters {
  const revPerDay = omm.MEAN_MOTION;
  const n = (revPerDay * 2 * Math.PI) / 86_400; // rad/s
  const a = Math.cbrt(MU_EARTH_KM3_S2 / (n * n));
  const e = omm.ECCENTRICITY;
  const periodMinutes = 1440 / revPerDay;
  const apogeeKm = a * (1 + e) - EARTH_RADIUS_KM;
  const perigeeKm = a * (1 - e) - EARTH_RADIUS_KM;
  return {
    periodMinutes,
    semiMajorAxisKm: a,
    apogeeKm,
    perigeeKm,
    inclinationDeg: omm.INCLINATION,
    eccentricity: e,
    orbitClass: classifyOrbit(periodMinutes, e, apogeeKm),
  };
}
