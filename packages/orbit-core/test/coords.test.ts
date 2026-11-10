import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  compassPoint,
  ecefToEci,
  ecefToGeodetic,
  eciToEcef,
  geodeticToEcef,
  gmst,
  julianDate,
  lookAngles,
  msFromJulianDate,
  normalizeLonDeg,
  parseEpochUtc,
  WGS84_A_KM,
  WGS84_B_KM,
} from '../src/index.js';

/** Kleinste Winkeldifferenz in Grad, berücksichtigt den Übergang 360° → 0°. */
function angDiff(a: number, b: number): number {
  return ((((a - b) % 360) + 540) % 360) - 180;
}

describe('Zeit', () => {
  it('Unix-Epoche und J2000', () => {
    expect(julianDate(0)).toBe(2440587.5);
    expect(julianDate(Date.UTC(2000, 0, 1, 12))).toBe(2451545);
    expect(msFromJulianDate(2451545)).toBe(Date.UTC(2000, 0, 1, 12));
  });

  it('GMST zu J2000 ≈ 280,46062°', () => {
    const deg = (gmst(Date.UTC(2000, 0, 1, 12)) * 180) / Math.PI;
    expect(deg).toBeCloseTo(280.46062, 3);
  });

  it('EPOCH ohne Zeitzone = UTC, mit Zone respektiert', () => {
    expect(parseEpochUtc('2026-11-09T20:00:00.000')).toBe(Date.UTC(2026, 10, 9, 20));
    expect(parseEpochUtc('2026-11-09T20:00:00Z')).toBe(Date.UTC(2026, 10, 9, 20));
    expect(parseEpochUtc('2026-11-09T21:00:00+01:00')).toBe(Date.UTC(2026, 10, 9, 20));
    expect(parseEpochUtc('Unsinn')).toBeNaN();
  });
});

describe('Geodätische Koordinaten (WGS-84)', () => {
  it('bekannte Punkte', () => {
    const eq = geodeticToEcef({ latDeg: 0, lonDeg: 0, heightKm: 0 });
    expect(eq.x).toBeCloseTo(WGS84_A_KM, 9);
    expect(eq.y).toBeCloseTo(0, 9);
    expect(eq.z).toBeCloseTo(0, 9);
    const pole = geodeticToEcef({ latDeg: 90, lonDeg: 0, heightKm: 0 });
    expect(pole.z).toBeCloseTo(WGS84_B_KM, 6);
    const lon90 = geodeticToEcef({ latDeg: 0, lonDeg: 90, heightKm: 100 });
    expect(lon90.y).toBeCloseTo(WGS84_A_KM + 100, 9);
  });

  it('Pole und Polachse', () => {
    expect(ecefToGeodetic({ x: 0, y: 0, z: WGS84_B_KM + 10 })).toEqual({
      latDeg: 90,
      lonDeg: 0,
      heightKm: expect.closeTo(10, 9) as unknown as number,
    });
    expect(ecefToGeodetic({ x: 0, y: 0, z: -WGS84_B_KM }).latDeg).toBe(-90);
  });

  it('Datumsgrenze: Längengrad bleibt in [-180, 180)', () => {
    const g = ecefToGeodetic(geodeticToEcef({ latDeg: 10, lonDeg: 179.9999, heightKm: 1 }));
    expect(g.lonDeg).toBeCloseTo(179.9999, 6);
    expect(normalizeLonDeg(180)).toBe(-180);
    expect(normalizeLonDeg(-181)).toBe(179);
    expect(normalizeLonDeg(540)).toBe(-180);
  });

  it('Hin- und Rückweg geodätisch ↔ ECEF (Property-based)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -89.999, max: 89.999, noNaN: true }),
        fc.double({ min: -180, max: 179.999, noNaN: true }),
        fc.double({ min: -0.5, max: 40_000, noNaN: true }),
        (latDeg, lonDeg, heightKm) => {
          const g = ecefToGeodetic(geodeticToEcef({ latDeg, lonDeg, heightKm }));
          expect(g.latDeg).toBeCloseTo(latDeg, 8);
          expect(angDiff(g.lonDeg, lonDeg)).toBeCloseTo(0, 8);
          expect(g.heightKm).toBeCloseTo(heightKm, 6);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('ECI ↔ ECEF ist eine Rotation (Property-based)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -50_000, max: 50_000, noNaN: true }),
        fc.double({ min: -50_000, max: 50_000, noNaN: true }),
        fc.double({ min: -50_000, max: 50_000, noNaN: true }),
        fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
        (x, y, z, g) => {
          const back = ecefToEci(eciToEcef({ x, y, z }, g), g);
          expect(back.x).toBeCloseTo(x, 6);
          expect(back.y).toBeCloseTo(y, 6);
          expect(back.z).toBe(z);
          const e = eciToEcef({ x, y, z }, g);
          expect(Math.hypot(e.x, e.y, e.z)).toBeCloseTo(Math.hypot(x, y, z), 6);
        },
      ),
    );
  });
});

describe('Blickwinkel', () => {
  const obs = { latDeg: 48.2, lonDeg: 16.37, heightKm: 0.2 };
  const obsEcef = geodeticToEcef(obs);

  it('Ziel im Zenit → Elevation 90°', () => {
    const up = geodeticToEcef({ ...obs, heightKm: 500 });
    const l = lookAngles(obs, obsEcef, up);
    expect(l.elevationDeg).toBeCloseTo(90, 6);
    expect(l.rangeKm).toBeCloseTo(499.8, 6);
  });

  it('Ziel im Norden am Horizont → Azimut 0°, Elevation ≈ 0°', () => {
    // Punkt 1 km entlang der lokalen Nordrichtung
    const lat = (obs.latDeg * Math.PI) / 180;
    const lon = (obs.lonDeg * Math.PI) / 180;
    const north = {
      x: -Math.sin(lat) * Math.cos(lon),
      y: -Math.sin(lat) * Math.sin(lon),
      z: Math.cos(lat),
    };
    const target = { x: obsEcef.x + north.x, y: obsEcef.y + north.y, z: obsEcef.z + north.z };
    const l = lookAngles(obs, obsEcef, target);
    expect(angDiff(l.azimuthDeg, 0)).toBeCloseTo(0, 6);
    expect(l.elevationDeg).toBeCloseTo(0, 6);
  });

  it('Himmelsrichtungen', () => {
    expect(compassPoint(0)).toBe('N');
    expect(compassPoint(359)).toBe('N');
    expect(compassPoint(44)).toBe('NE');
    expect(compassPoint(90)).toBe('E');
    expect(compassPoint(180)).toBe('S');
    expect(compassPoint(-90)).toBe('W');
    expect(compassPoint(315)).toBe('NW');
  });
});
