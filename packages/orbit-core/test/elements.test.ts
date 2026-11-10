import { describe, expect, it } from 'vitest';
import { classifyOrbit, orbitParameters } from '../src/index.js';

describe('Bahnparameter', () => {
  it('ISS: Periode ~92,8 min, LEO, Höhe ~400 km', () => {
    const p = orbitParameters({
      MEAN_MOTION: 15.51174618,
      ECCENTRICITY: 0.0008217,
      INCLINATION: 51.6433,
    });
    expect(p.periodMinutes).toBeCloseTo(92.83, 1);
    expect(p.orbitClass).toBe('LEO');
    expect(p.perigeeKm).toBeGreaterThan(390);
    expect(p.apogeeKm).toBeLessThan(420);
    expect(p.inclinationDeg).toBe(51.6433);
  });

  it('GEO: geostationär, Höhe ~35 786 km', () => {
    const p = orbitParameters({ MEAN_MOTION: 1.00271, ECCENTRICITY: 0.0002, INCLINATION: 0.05 });
    expect(p.orbitClass).toBe('GEO');
    expect(p.semiMajorAxisKm).toBeCloseTo(42164, -1);
  });

  it('GPS: MEO', () => {
    expect(
      orbitParameters({ MEAN_MOTION: 2.0056, ECCENTRICITY: 0.01, INCLINATION: 55 }).orbitClass,
    ).toBe('MEO');
  });

  it('Molniya: HEO', () => {
    expect(
      orbitParameters({ MEAN_MOTION: 2.0057, ECCENTRICITY: 0.72, INCLINATION: 63.4 }).orbitClass,
    ).toBe('HEO');
  });

  it('Grenzfälle der Klassifikation', () => {
    expect(classifyOrbit(1436, 0.06, 35_000)).toBe('MEO');
    expect(classifyOrbit(1436, 0.25, 50_000)).toBe('HEO');
    expect(classifyOrbit(127, 0.001, 1999)).toBe('LEO');
    expect(classifyOrbit(128, 0.001, 2001)).toBe('MEO');
  });
});
