import type { OmmRecord } from '@otc/schema';

/**
 * ISS-Bahnelemente (Beispiel-TLE aus der satellite.js-Dokumentation, Epoche 2019-06-05),
 * hier als gleichwertiger OMM-Datensatz. EPOCH = Jahr 2019, Tag 156.50900463.
 */
export const ISS_TLE: [string, string] = [
  '1 25544U 98067A   19156.50900463  .00003075  00000-0  59442-4 0  9992',
  '2 25544  51.6433  59.2583 0008217  16.4489 347.6017 15.51174618173442',
];

export function epochFromTle(yy: number, doy: number): string {
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  const ms = Date.UTC(year, 0, 1) + (doy - 1) * 86_400_000;
  return new Date(ms).toISOString().replace('Z', '');
}

export const ISS_OMM: OmmRecord = {
  OBJECT_NAME: 'ISS (ZARYA)',
  OBJECT_ID: '1998-067A',
  EPOCH: epochFromTle(19, 156.50900463),
  MEAN_MOTION: 15.51174618,
  ECCENTRICITY: 0.0008217,
  INCLINATION: 51.6433,
  RA_OF_ASC_NODE: 59.2583,
  ARG_OF_PERICENTER: 16.4489,
  MEAN_ANOMALY: 347.6017,
  EPHEMERIS_TYPE: 0,
  CLASSIFICATION_TYPE: 'U',
  NORAD_CAT_ID: 25544,
  ELEMENT_SET_NO: 999,
  REV_AT_EPOCH: 17344,
  BSTAR: 0.59442e-4,
  MEAN_MOTION_DOT: 0.00003075,
  MEAN_MOTION_DDOT: 0,
};

export const ISS_EPOCH_MS = Date.parse(`${ISS_OMM.EPOCH}Z`);

export function omm(overrides: Partial<OmmRecord>): OmmRecord {
  return { ...ISS_OMM, ...overrides };
}
