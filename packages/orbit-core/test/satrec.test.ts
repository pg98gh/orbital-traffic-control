import { describe, expect, it } from 'vitest';
import { sgp4, twoline2satrec } from 'satellite.js';
import { canPropagateAtEpoch, ommToSatrec, propagate, satrecEpochMs } from '../src/index.js';
import { ISS_EPOCH_MS, ISS_OMM, ISS_TLE, omm } from './helpers.js';

function mustSatrec(o = ISS_OMM) {
  const r = ommToSatrec(o);
  if (!r.ok) throw new Error(r.reason);
  return r.satrec;
}

describe('ommToSatrec', () => {
  it('OMM-Eingabe entspricht der TLE-Eingabe (< 1 m über 3 Tage)', () => {
    const fromOmm = mustSatrec();
    const fromTle = twoline2satrec(ISS_TLE[0], ISS_TLE[1]);
    for (const t of [0, 90, 720, 4320]) {
      const a = sgp4(fromOmm, t);
      const b = sgp4(fromTle, t);
      expect(a && b).toBeTruthy();
      if (!a || !b) return;
      const d = Math.hypot(
        a.position.x - b.position.x,
        a.position.y - b.position.y,
        a.position.z - b.position.z,
      );
      expect(d).toBeLessThan(1e-3);
    }
  });

  it('verarbeitet 6-stellige NORAD-IDs (≥ 100000)', () => {
    const satrec = mustSatrec(omm({ NORAD_CAT_ID: 270_123 }));
    expect(satrec.satnum).toContain('270123');
    expect(propagate(satrec, ISS_EPOCH_MS)).not.toBeNull();
  });

  it.each(['+00:00', 'z', 'Z', '+0000'])('EPOCH mit Suffix %s ergibt gültige Epoche', (suffix) => {
    const r = ommToSatrec(omm({ EPOCH: `${ISS_OMM.EPOCH}${suffix}` }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Number.isFinite(r.satrec.jdsatepoch)).toBe(true);
    expect(Math.abs(satrecEpochMs(r.satrec) - ISS_EPOCH_MS)).toBeLessThan(1);
    expect(propagate(r.satrec, ISS_EPOCH_MS + 60_000)).not.toBeNull();
  });

  it('interpretiert EPOCH ohne Zeitzone als UTC', () => {
    expect(Math.abs(satrecEpochMs(mustSatrec()) - ISS_EPOCH_MS)).toBeLessThan(1);
  });

  it.each([
    ['eccentricity', omm({ ECCENTRICITY: 1 })],
    ['eccentricity', omm({ ECCENTRICITY: -0.1 })],
    ['mean-motion', omm({ MEAN_MOTION: 0 })],
    ['inclination', omm({ INCLINATION: 181 })],
    ['non-finite', omm({ BSTAR: Number.NaN })],
    ['non-finite', omm({ MEAN_MOTION: Number.POSITIVE_INFINITY })],
    ['epoch', omm({ EPOCH: 'kein Datum' })],
  ] as const)('liefert definierten Fehler %s statt Exception', (reason, input) => {
    expect(ommToSatrec(input)).toEqual({ ok: false, reason });
  });

  it('Mittlere Bewegung nahe 0 (Vallado-Fall 33334) → definierter Init-Fehler', () => {
    expect(ommToSatrec(omm({ MEAN_MOTION: 0.00001, ECCENTRICITY: 0.5602877 }))).toEqual({
      ok: false,
      reason: 'sgp4-init',
    });
  });

  it('Testpropagation zur Epoche gelingt für gültige Bahnen', () => {
    expect(canPropagateAtEpoch(mustSatrec())).toBe(true);
  });
});

describe('propagate', () => {
  it('liefert plausible ISS-Höhe und Geschwindigkeit', () => {
    const s = propagate(mustSatrec(), ISS_EPOCH_MS + 3_600_000);
    expect(s).not.toBeNull();
    if (!s) return;
    expect(s.geodetic.heightKm).toBeGreaterThan(380);
    expect(s.geodetic.heightKm).toBeLessThan(440);
    expect(s.speedKmS).toBeGreaterThan(7.5);
    expect(s.speedKmS).toBeLessThan(7.8);
    expect(Math.abs(s.geodetic.latDeg)).toBeLessThanOrEqual(51.7);
  });

  it('zerfallene Bahn → null statt Absturz', () => {
    // Sehr niedrige Bahn mit hohem Luftwiderstand, 2 Jahre nach Epoche
    const satrec = mustSatrec(omm({ MEAN_MOTION: 16.3, BSTAR: 0.01, MEAN_MOTION_DOT: 0.05 }));
    expect(propagate(satrec, ISS_EPOCH_MS + 2 * 365 * 86_400_000)).toBeNull();
  });

  it('ist deterministisch (bitgleiches Ergebnis)', () => {
    const t = ISS_EPOCH_MS + 12_345_678;
    const a = propagate(mustSatrec(), t);
    const b = propagate(mustSatrec(), t);
    expect(a).toStrictEqual(b);
  });
});
