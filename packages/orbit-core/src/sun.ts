import { shadowFraction, sunPos } from 'satellite.js';
import { AU_KM } from './constants.js';
import { eciToEcef, geodeticToEcef, lookAngles, type Geodetic, type Vec3 } from './coords.js';
import { gmst, julianDate } from './time.js';

/** Sonnenposition im ECI-System [km] (Vallado, Genauigkeit ~0,01°). */
export function sunPositionEci(timeMs: number): Vec3 {
  const { rsun } = sunPos(julianDate(timeMs));
  return { x: rsun.x * AU_KM, y: rsun.y * AU_KM, z: rsun.z * AU_KM };
}

/** Sonnenhöhe über dem Horizont des Beobachters [°] (ohne Refraktion). */
export function sunElevationDeg(observer: Geodetic, timeMs: number): number {
  const sunEcef = eciToEcef(sunPositionEci(timeMs), gmst(timeMs));
  return lookAngles(observer, geodeticToEcef(observer), sunEcef).elevationDeg;
}

/**
 * Anteil der von der Erde verdeckten Sonnenscheibe, gesehen vom Satelliten
 * (konisches Schattenmodell mit Halbschatten aus satellite.js): 0 = voll beleuchtet, 1 = Kernschatten.
 */
export function earthShadowFraction(satEciKm: Vec3, timeMs: number): number {
  const { rsun } = sunPos(julianDate(timeMs));
  return shadowFraction(rsun, satEciKm);
}

/** Satellit gilt als beleuchtet, wenn weniger als die Hälfte der Sonnenscheibe verdeckt ist. */
export function isSunlit(satEciKm: Vec3, timeMs: number): boolean {
  return earthShadowFraction(satEciKm, timeMs) < 0.5;
}

/** Bürgerliche Dämmerung: Sonne unter −6°. */
export const TWILIGHT_SUN_ELEVATION_DEG = -6;
