import { gstime } from 'satellite.js';
import { JD_UNIX_EPOCH, MS_PER_DAY } from './constants.js';

/** Julianisches Datum (UTC) aus ms seit Unix-Epoche. */
export function julianDate(timeMs: number): number {
  return timeMs / MS_PER_DAY + JD_UNIX_EPOCH;
}

/** ms seit Unix-Epoche aus Julianischem Datum. */
export function msFromJulianDate(jd: number): number {
  return (jd - JD_UNIX_EPOCH) * MS_PER_DAY;
}

/** Greenwich Mean Sidereal Time [rad] zu einem Zeitpunkt (IAU-82, wie SGP4/TEME). */
export function gmst(timeMs: number): number {
  return gstime(julianDate(timeMs));
}

/**
 * Parst einen OMM-EPOCH-String als UTC. OMM-Epochen haben keine Zeitzone, sind aber per
 * Definition UTC; ohne Suffix würde `Date.parse` lokale Zeit annehmen.
 */
export function parseEpochUtc(epoch: string): number {
  const trimmed = epoch.trim();
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const ms = Date.parse(hasZone ? trimmed : `${trimmed}Z`);
  return ms;
}
