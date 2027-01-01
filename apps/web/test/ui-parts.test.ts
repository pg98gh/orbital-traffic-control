import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CityLoader, parseCities } from '../src/ui/cities.js';
import { countdownText } from '../src/ui/views/passes.js';

const ok = [{ de: 'Wien', en: 'Vienna', lat: 48.21, lon: 16.37 }];

describe('Städteliste (cities.json)', () => {
  it('akzeptiert gültige Einträge und die ausgelieferte cities.json', () => {
    expect(parseCities(ok)).toEqual(ok);
    const shipped = JSON.parse(
      readFileSync(new URL('../public/data/cities.json', import.meta.url), 'utf8'),
    ) as unknown;
    expect(parseCities(shipped).length).toBeGreaterThan(100);
  });

  it.each([
    ['kein Array', { de: 'x' }],
    ['Breite außerhalb', [{ ...ok[0], lat: 91 }]],
    ['Länge außerhalb', [{ ...ok[0], lon: -181 }]],
    ['Name leer', [{ ...ok[0], de: '' }]],
    ['Name zu lang', [{ ...ok[0], en: 'x'.repeat(81) }]],
    ['Steuerzeichen', [{ ...ok[0], de: 'Wi\u0000en' }]],
    ['C1-Steuerzeichen', [{ ...ok[0], de: 'Wi\u0085en' }]],
    ['Bidi-Override', [{ ...ok[0], en: 'Vie\u202Enna' }]],
    ['Nullbreite', [{ ...ok[0], en: 'Vie\u200Bnna' }]],
    ['zusätzliche Felder', [{ ...ok[0], __proto__x: 1 }]],
    ['zu viele Einträge', Array.from({ length: 5001 }, () => ok[0])],
  ])('lehnt ab: %s', (_name, data) => {
    expect(() => parseCities(data)).toThrow();
  });

  it('lädt einmal, cached, und meldet HTTP-Fehler', async () => {
    let calls = 0;
    const loader = new CityLoader(async () => {
      calls++;
      return new Response(JSON.stringify(ok), { status: 200 });
    });
    expect(await loader.load()).toEqual(ok);
    expect(await loader.load()).toEqual(ok);
    expect(calls).toBe(1);
    expect(loader.find('vienna')).toEqual(ok[0]);
    expect(loader.find('WIEN')).toEqual(ok[0]);
    expect(loader.find('graz')).toBeUndefined();
    const failing = new CityLoader(async () => new Response('x', { status: 404 }));
    await expect(failing.load()).rejects.toThrow(/404/);
  });
});

describe('Countdown-Text für Überflüge', () => {
  const t = (key: string, p?: Record<string, string | number>) =>
    key === 'passes.in' ? `in ${p?.countdown}` : key;
  const duration = (ms: number) => `${Math.round(ms / 60_000)} min`;

  it('vorher, während, danach', () => {
    expect(countdownText(0, 600_000, 900_000, t, duration)).toBe('in 10 min');
    expect(countdownText(700_000, 600_000, 900_000, t, duration)).toBe('passes.inProgress');
    expect(countdownText(600_000, 600_000, 900_000, t, duration)).toBe('passes.inProgress');
    expect(countdownText(900_001, 600_000, 900_000, t, duration)).toBe('');
  });

  it('ungültige Zeiten ergeben leeren Text statt NaN', () => {
    expect(countdownText(0, Number.NaN, 900_000, t, duration)).toBe('');
  });
});
