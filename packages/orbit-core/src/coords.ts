import { DEG, RAD, WGS84_A_KM, WGS84_B_KM, WGS84_E2 } from './constants.js';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Geodätische Position auf WGS-84. Winkel in Grad, Höhe in km. */
export interface Geodetic {
  latDeg: number;
  lonDeg: number;
  heightKm: number;
}

/** Normalisiert einen Längengrad auf [-180, 180). */
export function normalizeLonDeg(lon: number): number {
  const x = (((lon + 180) % 360) + 360) % 360;
  return x - 180;
}

/** Rotation TEME/ECI → ECEF um die z-Achse mit GMST [rad] (Polbewegung vernachlässigt). */
export function eciToEcef(eci: Vec3, gmstRad: number): Vec3 {
  const c = Math.cos(gmstRad);
  const s = Math.sin(gmstRad);
  return { x: c * eci.x + s * eci.y, y: -s * eci.x + c * eci.y, z: eci.z };
}

/** Inverse von {@link eciToEcef}. */
export function ecefToEci(ecef: Vec3, gmstRad: number): Vec3 {
  const c = Math.cos(gmstRad);
  const s = Math.sin(gmstRad);
  return { x: c * ecef.x - s * ecef.y, y: s * ecef.x + c * ecef.y, z: ecef.z };
}

/** Geodätisch (WGS-84) → ECEF [km]. */
export function geodeticToEcef(g: Geodetic): Vec3 {
  const lat = g.latDeg * DEG;
  const lon = g.lonDeg * DEG;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const n = WGS84_A_KM / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  return {
    x: (n + g.heightKm) * cosLat * Math.cos(lon),
    y: (n + g.heightKm) * cosLat * Math.sin(lon),
    z: (n * (1 - WGS84_E2) + g.heightKm) * sinLat,
  };
}

/**
 * ECEF [km] → geodätisch (WGS-84), Verfahren nach Bowring mit zwei Iterationen.
 * Genauigkeit für Höhen zwischen -100 km und GEO deutlich besser als 1 mm.
 */
export function ecefToGeodetic(p: Vec3): Geodetic {
  const lon = Math.atan2(p.y, p.x);
  const r = Math.hypot(p.x, p.y);
  if (r < 1e-9) {
    // Auf der Polachse
    const latDeg = p.z >= 0 ? 90 : -90;
    return { latDeg, lonDeg: 0, heightKm: Math.abs(p.z) - WGS84_B_KM };
  }
  const ep2 = (WGS84_A_KM * WGS84_A_KM - WGS84_B_KM * WGS84_B_KM) / (WGS84_B_KM * WGS84_B_KM);
  let beta = Math.atan2(WGS84_A_KM * p.z, WGS84_B_KM * r);
  let lat = 0;
  for (let i = 0; i < 3; i++) {
    const sb = Math.sin(beta);
    const cb = Math.cos(beta);
    lat = Math.atan2(
      p.z + ep2 * WGS84_B_KM * sb * sb * sb,
      r - WGS84_E2 * WGS84_A_KM * cb * cb * cb,
    );
    beta = Math.atan2(WGS84_B_KM * Math.sin(lat), WGS84_A_KM * Math.cos(lat));
  }
  const sinLat = Math.sin(lat);
  const n = WGS84_A_KM / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const cosLat = Math.cos(lat);
  const heightKm =
    Math.abs(cosLat) > 1e-10
      ? r / cosLat - n
      : Math.abs(p.z) / Math.abs(sinLat) - n * (1 - WGS84_E2);
  return { latDeg: lat * RAD, lonDeg: normalizeLonDeg(lon * RAD), heightKm };
}

/** Blickwinkel eines Ziels (ECEF) von einem Beobachter (geodätisch). */
export interface LookAngles {
  azimuthDeg: number;
  elevationDeg: number;
  rangeKm: number;
}

/** Topozentrische Umrechnung (SEZ/ENU) mit geodätischer Beobachterbreite und -höhe. */
export function lookAngles(observer: Geodetic, observerEcef: Vec3, target: Vec3): LookAngles {
  const lat = observer.latDeg * DEG;
  const lon = observer.lonDeg * DEG;
  const dx = target.x - observerEcef.x;
  const dy = target.y - observerEcef.y;
  const dz = target.z - observerEcef.z;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);
  const east = -sinLon * dx + cosLon * dy;
  const north = -sinLat * cosLon * dx - sinLat * sinLon * dy + cosLat * dz;
  const up = cosLat * cosLon * dx + cosLat * sinLon * dy + sinLat * dz;
  const rangeKm = Math.hypot(east, north, up);
  const elevationDeg = Math.asin(up / rangeKm) * RAD;
  let azimuthDeg = Math.atan2(east, north) * RAD;
  if (azimuthDeg < 0) azimuthDeg += 360;
  return { azimuthDeg, elevationDeg, rangeKm };
}

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export type CompassPoint = (typeof COMPASS_8)[number];

/** Azimut [°] → 8-teilige Himmelsrichtung (Schlüssel für i18n). */
export function compassPoint(azimuthDeg: number): CompassPoint {
  const idx = Math.round((((azimuthDeg % 360) + 360) % 360) / 45) % 8;
  return COMPASS_8[idx] ?? 'N';
}
