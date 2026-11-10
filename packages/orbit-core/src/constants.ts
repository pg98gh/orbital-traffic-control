/** WGS-84-Ellipsoid */
export const WGS84_A_KM = 6378.137;
export const WGS84_F = 1 / 298.257223563;
export const WGS84_E2 = WGS84_F * (2 - WGS84_F);
export const WGS84_B_KM = WGS84_A_KM * (1 - WGS84_F);

/** Gravitationsparameter Erde (WGS-72, wie SGP4) in km³/s² */
export const MU_EARTH_KM3_S2 = 398600.8;
/** Äquatorradius für Bahnhöhen (SGP4 nutzt WGS-72: 6378.135 km) */
export const EARTH_RADIUS_KM = 6378.135;

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;
export const MS_PER_MIN = 60_000;
export const MS_PER_DAY = 86_400_000;
/** Julianisches Datum der Unix-Epoche 1970-01-01T00:00:00Z */
export const JD_UNIX_EPOCH = 2440587.5;
/** Astronomische Einheit in km */
export const AU_KM = 149_597_870.7;
