/**
 * SGP4-Referenztest gegen die offiziellen Verifikationsvektoren (Vallado et al. 2006,
 * „Revisiting Spacetrack Report #3“). Quelle der Dateien: siehe test/fixtures/README.md.
 * Toleranz laut docs/TESTING.md: Position < 1 m, Geschwindigkeit < 1 mm/s.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { twoline2satrec, sgp4 } from 'satellite.js';

const dir = fileURLToPath(new URL('./fixtures/', import.meta.url));
const tleText = readFileSync(`${dir}SGP4-VER.TLE`, 'utf8');
const refText = readFileSync(`${dir}tcppver.out`, 'utf8');

interface Case {
  satnum: string;
  line1: string;
  line2: string;
  rows: { t: number; r: [number, number, number]; v: [number, number, number] }[];
}

function parse(): Case[] {
  const tles = new Map<string, { line1: string; line2: string }>();
  const lines = tleText.split('\n').filter((l) => !l.startsWith('#'));
  for (let i = 0; i < lines.length; i++) {
    const l1 = lines[i] ?? '';
    const l2 = lines[i + 1] ?? '';
    if (l1.startsWith('1 ') && l2.startsWith('2 ')) {
      tles.set(String(Number.parseInt(l1.slice(2, 7), 10)), {
        line1: l1.slice(0, 69),
        line2: l2.slice(0, 69),
      });
      i++;
    }
  }
  const cases: Case[] = [];
  let current: Case | undefined;
  for (const raw of refText.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    const header = /^(\d+) xx$/.exec(line);
    if (header) {
      const satnum = String(Number.parseInt(header[1] ?? '', 10));
      const tle = tles.get(satnum);
      if (!tle) throw new Error(`TLE für ${satnum} fehlt`);
      current = { satnum, ...tle, rows: [] };
      cases.push(current);
      continue;
    }
    const n = line.split(/\s+/).map(Number);
    if (!current || n.length < 7) continue;
    current.rows.push({
      t: n[0] ?? Number.NaN,
      r: [n[1] ?? Number.NaN, n[2] ?? Number.NaN, n[3] ?? Number.NaN],
      v: [n[4] ?? Number.NaN, n[5] ?? Number.NaN, n[6] ?? Number.NaN],
    });
  }
  return cases;
}

const cases = parse();

describe('SGP4-Verifikationsvektoren (Vallado 2006)', () => {
  it('enthält alle Fälle', () => {
    expect(cases.length).toBe(33); // 32 Fälle + Fehlerfall 33334
    expect(cases.every((c) => c.rows.length > 0)).toBe(true);
  });

  /**
   * Fall 33334 ist im Testset absichtlich fehlerhaft (Mittlere Bewegung praktisch 0,
   * „try and check error code 2“). Der Referenzcode gibt nur die Startzeile aus und meldet dann
   * einen Fehler. Wir erwarten hier einen definierten Fehler statt eines Ergebnisses.
   */
  const EXPECTED_ERROR = new Set(['33334']);

  it('Fall 33334 liefert einen definierten SGP4-Fehler statt NaN', () => {
    const c = cases.find((x) => x.satnum === '33334');
    expect(c).toBeDefined();
    if (!c) return;
    const satrec = twoline2satrec(c.line1, c.line2);
    expect(sgp4(satrec, 0)).toBeNull();
    expect(satrec.error).not.toBe(0);
  });

  for (const c of cases.filter((x) => !EXPECTED_ERROR.has(x.satnum))) {
    it(`Satellit ${c.satnum}: ${c.rows.length} Zeitpunkte, |Δr| < 1 m, |Δv| < 1 mm/s`, () => {
      const satrec = twoline2satrec(c.line1, c.line2);
      for (const row of c.rows) {
        const pv = sgp4(satrec, row.t);
        expect(pv, `t=${row.t}`).not.toBeNull();
        if (!pv) continue;
        const dr = Math.hypot(
          pv.position.x - row.r[0],
          pv.position.y - row.r[1],
          pv.position.z - row.r[2],
        );
        const dv = Math.hypot(
          pv.velocity.x - row.v[0],
          pv.velocity.y - row.v[1],
          pv.velocity.z - row.v[2],
        );
        expect(dr, `Satellit ${c.satnum} t=${row.t} Δr [km]`).toBeLessThan(1e-3);
        expect(dv, `Satellit ${c.satnum} t=${row.t} Δv [km/s]`).toBeLessThan(1e-6);
      }
    });
  }
});
