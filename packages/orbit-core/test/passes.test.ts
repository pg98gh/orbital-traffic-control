import { describe, expect, it } from 'vitest';
import {
  earthShadowFraction,
  isSunlit,
  ommToSatrec,
  orbitTrackEcef,
  predictPasses,
  propagate,
  propagateBatchEcef,
  propagateEci,
  sunElevationDeg,
  sunPositionEci,
  geodeticToEcef,
  eciToEcef,
  gmst,
  lookAngles,
  type SatRec,
} from '../src/index.js';
import { ISS_EPOCH_MS, ISS_OMM, omm } from './helpers.js';

function iss(): SatRec {
  const r = ommToSatrec(ISS_OMM);
  if (!r.ok) throw new Error(r.reason);
  return r.satrec;
}

describe('Sonne und Erdschatten', () => {
  const equinoxNoon = Date.UTC(2024, 2, 20, 12, 7); // Sonne nahe Zenit bei 0°/0°
  it('Sonnenhöhe: Mittag am Äquator hoch, Mitternacht tief', () => {
    expect(sunElevationDeg({ latDeg: 0, lonDeg: 0, heightKm: 0 }, equinoxNoon)).toBeGreaterThan(85);
    expect(sunElevationDeg({ latDeg: 0, lonDeg: 180, heightKm: 0 }, equinoxNoon)).toBeLessThan(-85);
  });

  it('Schatten-Grenzfälle: Kernschatten, Ein-/Austritt, beleuchtet', () => {
    const s = sunPositionEci(equinoxNoon);
    const n = Math.hypot(s.x, s.y, s.z);
    const u = { x: s.x / n, y: s.y / n, z: s.z / n };
    // Senkrecht zur Sonnenrichtung
    const p0 = { x: -u.y, y: u.x, z: 0 };
    const pn = Math.hypot(p0.x, p0.y, p0.z);
    const p = { x: p0.x / pn, y: p0.y / pn, z: p0.z / pn };
    const at = (along: number, perp: number) => ({
      x: u.x * along + p.x * perp,
      y: u.y * along + p.y * perp,
      z: u.z * along + p.z * perp,
    });
    // Direkt hinter der Erde: Kernschatten
    expect(earthShadowFraction(at(-7000, 0), equinoxNoon)).toBe(1);
    expect(isSunlit(at(-7000, 0), equinoxNoon)).toBe(false);
    // Sonnenseite: voll beleuchtet
    expect(earthShadowFraction(at(7000, 0), equinoxNoon)).toBe(0);
    // Schattengrenze: knapp innerhalb vs. knapp außerhalb des Erdradius
    expect(isSunlit(at(-7000, 6300), equinoxNoon)).toBe(false);
    expect(isSunlit(at(-7000, 6450), equinoxNoon)).toBe(true);
    // Halbschatten: Anteil strikt zwischen 0 und 1
    const f = earthShadowFraction(at(-7000, 6378), equinoxNoon);
    expect(f).toBeGreaterThan(0);
    expect(f).toBeLessThan(1);
  });
});

describe('Überflug-Vorhersage', () => {
  // Zeitpunkt T0, an dem der Beobachter exakt unter dem Satelliten steht → Zenitdurchgang
  const t0 = ISS_EPOCH_MS + 5 * 3_600_000;
  const sub = propagate(iss(), t0);
  if (!sub) throw new Error('Propagation fehlgeschlagen');
  const observer = { latDeg: sub.geodetic.latDeg, lonDeg: sub.geodetic.lonDeg, heightKm: 0 };

  it('Zenitdurchgang: TCA ± 1 s, Maximalhöhe ≈ 90°', () => {
    const passes = predictPasses(iss(), observer, t0 - 30 * 60_000, t0 + 30 * 60_000);
    expect(passes).toHaveLength(1);
    const p = passes[0];
    if (!p) return;
    expect(Math.abs(p.tcaMs - t0)).toBeLessThan(1000);
    expect(p.maxElevationDeg).toBeGreaterThan(89.5);
    // Dauer eines Zenitüberflugs auf ~410 km Höhe: ~10 min
    expect((p.losMs - p.aosMs) / 60_000).toBeGreaterThan(9);
    expect((p.losMs - p.aosMs) / 60_000).toBeLessThan(11.5);
    expect(p.aosMs).toBeLessThan(p.tcaMs);
    expect(p.tcaMs).toBeLessThan(p.losMs);
    expect(p.startsInProgress).toBe(false);
    expect(p.endsAfterWindow).toBe(false);
  });

  it('AOS/LOS liegen auf ± 1 s genau am Horizont', () => {
    const passes = predictPasses(iss(), observer, t0 - 30 * 60_000, t0 + 30 * 60_000);
    const p = passes[0];
    if (!p) throw new Error('kein Überflug');
    const satrec = iss();
    const obsEcef = geodeticToEcef(observer);
    const el = (t: number) => {
      const pv = propagateEci(satrec, t);
      if (!pv) throw new Error('Propagation fehlgeschlagen');
      return lookAngles(observer, obsEcef, eciToEcef(pv.r, gmst(t))).elevationDeg;
    };
    expect(el(p.aosMs - 1000)).toBeLessThan(0);
    expect(el(p.aosMs + 1000)).toBeGreaterThan(0);
    expect(el(p.losMs - 1000)).toBeGreaterThan(0);
    expect(el(p.losMs + 1000)).toBeLessThan(0);
  });

  it('Pfad, Sichtbarkeit und Azimute sind konsistent', () => {
    const passes = predictPasses(iss(), observer, t0 - 3 * 86_400_000, t0 + 3 * 86_400_000, {
      pathPoints: 11,
    });
    expect(passes.length).toBeGreaterThan(5);
    for (const p of passes) {
      expect(p.path).toHaveLength(11);
      expect(p.visible).toBe(p.path.some((x) => x.visible));
      for (const pt of p.path) {
        expect(pt.azimuthDeg).toBeGreaterThanOrEqual(0);
        expect(pt.azimuthDeg).toBeLessThan(360);
        expect(pt.elevationDeg).toBeGreaterThan(-0.1);
      }
    }
    // Aufsteigend sortiert, ohne Überlappung
    for (let i = 1; i < passes.length; i++) {
      expect(passes[i]?.aosMs).toBeGreaterThan(passes[i - 1]?.losMs ?? Infinity);
    }
  });

  it('Mindest-Maximalhöhe filtert flache Überflüge', () => {
    const all = predictPasses(iss(), observer, t0, t0 + 2 * 86_400_000);
    const high = predictPasses(iss(), observer, t0, t0 + 2 * 86_400_000, {
      minMaxElevationDeg: 30,
    });
    expect(high.length).toBeLessThan(all.length);
    expect(high.every((p) => p.maxElevationDeg >= 30)).toBe(true);
  });

  it('Überflug läuft zu Fensterbeginn bzw. -ende', () => {
    const [startPass] = predictPasses(iss(), observer, t0, t0 + 20 * 60_000);
    expect(startPass?.startsInProgress).toBe(true);
    expect(startPass?.aosMs).toBe(t0);
    const passes = predictPasses(iss(), observer, t0 - 20 * 60_000, t0);
    expect(passes.at(-1)?.endsAfterWindow).toBe(true);
    expect(passes.at(-1)?.losMs).toBe(t0);
  });

  it('maxPasses begrenzt die Ergebnisliste', () => {
    expect(predictPasses(iss(), observer, t0, t0 + 3 * 86_400_000, { maxPasses: 2 })).toHaveLength(
      2,
    );
  });

  it('nicht propagierbares Objekt → leere Liste bzw. Abbruch ohne Exception', () => {
    const r = ommToSatrec(omm({ MEAN_MOTION: 16.3, BSTAR: 0.01, MEAN_MOTION_DOT: 0.05 }));
    if (!r.ok) throw new Error(r.reason);
    const later = ISS_EPOCH_MS + 2 * 365 * 86_400_000;
    expect(predictPasses(r.satrec, observer, later, later + 86_400_000)).toEqual([]);
  });

  it('Zerfall mitten im Überflug → Pass wird verworfen, keine Exception, kein NaN', () => {
    const r = ommToSatrec(omm({ MEAN_MOTION: 16.3, BSTAR: 0.01, MEAN_MOTION_DOT: 0.05 }));
    if (!r.ok) throw new Error(r.reason);
    const s = r.satrec;
    // Zerfallszeitpunkt per Bisektion bestimmen
    let lo = ISS_EPOCH_MS;
    let hi = ISS_EPOCH_MS + 2 * 365 * 86_400_000;
    expect(propagate(s, lo)).not.toBeNull();
    while (hi - lo > 1000) {
      const mid = (lo + hi) / 2;
      if (propagate(s, mid)) lo = mid;
      else hi = mid;
    }
    for (const before of [20_000, 90_000, 240_000]) {
      const sub = propagate(s, lo - before);
      if (!sub) continue;
      const obs = { latDeg: sub.geodetic.latDeg, lonDeg: sub.geodetic.lonDeg, heightKm: 0 };
      const passes = predictPasses(s, obs, lo - 30 * 60_000, lo + 30 * 60_000, { stepSeconds: 5 });
      for (const p of passes) {
        expect(
          Number.isFinite(p.aosMs) && Number.isFinite(p.losMs) && Number.isFinite(p.tcaMs),
        ).toBe(true);
        expect(p.losMs).toBeLessThanOrEqual(lo);
      }
    }
  });

  it('ist deterministisch', () => {
    const a = predictPasses(iss(), observer, t0, t0 + 86_400_000);
    const b = predictPasses(iss(), observer, t0, t0 + 86_400_000);
    expect(a).toStrictEqual(b);
  });
});

describe('Batch-Propagation', () => {
  it('schreibt ECEF in den Puffer, NaN für ungültige Objekte', () => {
    const satrecs = [iss(), null, iss()];
    const out = new Float64Array(9);
    const t = ISS_EPOCH_MS + 1000;
    expect(propagateBatchEcef(satrecs, t, out, 1000)).toBe(2);
    const single = propagate(iss(), t);
    expect(out[0]).toBeCloseTo((single?.ecef.x ?? 0) * 1000, 3);
    expect(out[2]).toBeCloseTo((single?.ecef.z ?? 0) * 1000, 3);
    expect(out[3]).toBeNaN();
    expect(out[6]).toBe(out[0]);
  });

  it('lehnt zu kleinen Puffer ab', () => {
    expect(() => propagateBatchEcef([iss()], 0, new Float64Array(2))).toThrow(RangeError);
  });

  it('Performance: 50 000 Objekte in vertretbarer Zeit', () => {
    const base = iss();
    const satrecs = Array.from({ length: 50_000 }, () => base);
    const out = new Float64Array(150_000);
    propagateBatchEcef(satrecs, ISS_EPOCH_MS, out); // Aufwärmen (JIT)
    const start = performance.now();
    propagateBatchEcef(satrecs, ISS_EPOCH_MS + 60_000, out);
    const ms = performance.now() - start;
    // Ziel laut BUILD_PLAN: < 50 ms auf Desktop. CI-Runner sind langsamer → großzügige Grenze.
    expect(ms).toBeLessThan(400);
  });
});

describe('Bahnlinie', () => {
  it('liefert points+1 Stützpunkte auf Bahnradius', () => {
    const track = orbitTrackEcef(iss(), ISS_EPOCH_MS, 92.8, 180);
    expect(track).toHaveLength(181);
    for (const p of track) {
      const r = Math.hypot(p.x, p.y, p.z);
      expect(r).toBeGreaterThan(6700);
      expect(r).toBeLessThan(6830);
    }
  });
});
