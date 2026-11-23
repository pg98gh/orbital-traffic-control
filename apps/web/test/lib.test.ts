import { describe, expect, it } from 'vitest';
import type { Snapshot } from '@otc/schema';
import { Catalog, defaultFilter, visibilityMask } from '../src/lib/catalog.js';
import { Formatter, detectLang, translate } from '../src/lib/i18n.js';
import { MESSAGES } from '../src/lib/messages.js';
import { LoadError, isStale, loadData, type LoaderDeps } from '../src/lib/loader.js';
import { PrefsStore, type KeyValueStore } from '../src/lib/prefs.js';
import { FpsGovernor, initialTier, tierSettings } from '../src/lib/quality.js';
import { MAX_OFFSET_MS, SimClock } from '../src/lib/simclock.js';
import { buildUrlState, parseUrlState } from '../src/lib/url-state.js';
import { loadValidFixtures } from '../../ingest/test/helpers.js';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

function snapshot(createdAt = '2026-11-01T12:00:00.000Z'): Snapshot {
  const f = loadValidFixtures();
  const objects = [
    ...(f.stations ?? []),
    ...(f.starlink ?? []).slice(0, 5),
    ...(f['fengyun-1c-debris'] ?? []).slice(0, 3),
  ].map((o, i) => ({
    ...(o as object),
    CATEGORY: i < 3 ? 'station' : i < 8 ? 'starlink' : 'debris',
  })) as Snapshot['objects'];
  return { schemaVersion: 1, createdAt, objects };
}

describe('i18n', () => {
  it('Deutsch und Englisch haben dieselben Schlüssel', () => {
    expect(Object.keys(MESSAGES.en).sort()).toEqual(Object.keys(MESSAGES.de).sort());
  });
  it('Platzhalter und Spracherkennung', () => {
    expect(translate('de', 'status.objects', { count: '1.000' })).toBe('1.000 Objekte');
    expect(translate('en', 'passes.in', {})).toBe('in {countdown}');
    expect(detectLang(['fr-FR', 'de-AT'])).toBe('de');
    expect(detectLang(['en-US'])).toBe('en');
    expect(detectLang(['ja'])).toBe('en');
  });
  it('Formatierung: Einheiten, Dauer, relative Zeit, Zeitzone', () => {
    const de = new Formatter('de', 'metric', 'Europe/Vienna');
    expect(de.distance(408.4)).toBe('408 km');
    expect(new Formatter('en', 'imperial').distance(1.609344)).toBe('1 mi');
    expect(de.speed(7.66)).toBe('7,66 km/s');
    expect(new Formatter('en', 'imperial').speed(1.609344)).toBe('1 mi/s');
    expect(de.duration(65_000)).toBe('1:05');
    expect(de.duration(3_725_000)).toBe('1:02:05');
    expect(de.signedDuration(-60_000)).toBe('−1:00');
    expect(de.relative(0, 3 * 3_600_000)).toBe('vor 3 Stunden');
    expect(de.relative(0, 30_000)).toMatch(/Sekunden/);
    expect(de.relative(0, 5 * 60_000)).toBe('vor 5 Minuten');
    expect(de.relative(0, 3 * 86_400_000)).toBe('vor 3 Tagen');
    expect(de.dateTime(Date.UTC(2026, 10, 10, 12))).toContain('13:00'); // UTC intern, Anzeige lokal
    expect(de.time(Date.UTC(2026, 10, 10, 12))).toBe('13:00');
    expect(de.weekdayTime(Date.UTC(2026, 10, 10, 12))).toMatch(/Di/);
    expect(de.degrees(51.64)).toBe('51,6°');
  });
});

describe('Lade-Kette', () => {
  function deps(
    routes: Record<string, () => Response | Promise<Response>>,
    cached: Snapshot | null = null,
  ) {
    const written: Snapshot[] = [];
    const d: LoaderDeps = {
      fetch: (async (input: string) => {
        const r = routes[input];
        if (!r) throw new TypeError('offline');
        return r();
      }) as typeof fetch,
      lastSnapshot: {
        read: async () => cached,
        write: async (s) => {
          written.push(s);
        },
      },
      decompressGzip: async (b) => new TextDecoder().decode(b),
    };
    return { d, written };
  }
  const manifest = (prev: boolean) => ({
    schemaVersion: 1,
    current: { hash: HASH_A, createdAt: '2026-11-01T12:00:00.000Z', objectCount: 11, bytes: 1 },
    previous: prev
      ? { hash: HASH_B, createdAt: '2026-11-01T10:00:00.000Z', objectCount: 11, bytes: 1 }
      : null,
    sources: [],
  });
  const json = (b: unknown) => () => new Response(JSON.stringify(b));

  it('1. current', async () => {
    const { d, written } = deps({
      '/api/manifest': json(manifest(true)),
      [`/api/snapshot/${HASH_A}`]: json(snapshot()),
    });
    const r = await loadData(d);
    expect(r.source).toBe('current');
    expect(r.hash).toBe(HASH_A);
    expect(written).toHaveLength(1);
  });
  it('2. previous bei Fehler', async () => {
    const { d } = deps({
      '/api/manifest': json(manifest(true)),
      [`/api/snapshot/${HASH_A}`]: () => new Response('x', { status: 500 }),
      [`/api/snapshot/${HASH_B}`]: json(snapshot()),
    });
    expect((await loadData(d)).source).toBe('previous');
  });
  it('3. Cache, wenn Manifest nicht erreichbar', async () => {
    const { d } = deps({}, snapshot());
    expect((await loadData(d)).source).toBe('cache');
  });
  it('4. gebündelter Fallback', async () => {
    const { d } = deps({ '/fallback/snapshot.json.gz': json(snapshot()) });
    expect((await loadData(d)).source).toBe('fallback');
  });
  it('5. Fehler mit allen Versuchen', async () => {
    const { d } = deps({
      '/api/manifest': json({ kaputt: true }),
      '/fallback/snapshot.json.gz': () => new Response('', { status: 404 }),
    });
    const err = await loadData(d).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LoadError);
    expect((err as LoadError).attempts.length).toBeGreaterThanOrEqual(3);
  });
  it('ungültiger Snapshot wird abgelehnt', async () => {
    const { d } = deps(
      {
        '/api/manifest': json(manifest(false)),
        [`/api/snapshot/${HASH_A}`]: json({ schemaVersion: 2 }),
      },
      snapshot(),
    );
    expect((await loadData(d)).source).toBe('cache');
  });
  it('Datenalter > 7 Tage', () => {
    expect(isStale({ createdAt: '2026-11-01T00:00:00Z' }, Date.parse('2026-11-09T00:00:00Z'))).toBe(
      true,
    );
    expect(isStale({ createdAt: '2026-11-01T00:00:00Z' }, Date.parse('2026-11-02T00:00:00Z'))).toBe(
      false,
    );
  });
});

describe('Simulationsuhr', () => {
  it('Pause, Rate, Versatz, Begrenzung ±24 h, Jetzt', () => {
    const c = new SimClock(0);
    expect(c.now(1000)).toBe(1000);
    c.setRate(1000, 1000);
    expect(c.now(2000)).toBe(1000 + 1000 * 1000);
    c.pause(2000);
    expect(c.paused).toBe(true);
    expect(c.animating).toBe(false);
    expect(c.now(9000)).toBe(c.now(2000));
    c.play(9000);
    c.setOffset(10 * MAX_OFFSET_MS, 9000);
    expect(c.offset(9000)).toBe(MAX_OFFSET_MS);
    c.setOffset(-3_600_000, 9000);
    expect(c.offset(9000)).toBe(-3_600_000);
    c.reset(50_000);
    expect(c.now(50_000)).toBe(50_000);
    expect(c.rate).toBe(1);
  });
});

describe('Qualitätsstufen', () => {
  const base = {
    webgl: true,
    deviceMemoryGb: 8,
    coarsePointer: false,
    devicePixelRatio: 2,
    hardwareConcurrency: 8,
  };
  it('Startwahl', () => {
    expect(initialTier(base)).toBe('high');
    expect(initialTier({ ...base, webgl: false })).toBe('2d');
    expect(initialTier({ ...base, deviceMemoryGb: 2 })).toBe('low');
    expect(initialTier({ ...base, coarsePointer: true })).toBe('medium');
    expect(initialTier({ ...base, hardwareConcurrency: 2 })).toBe('medium');
    expect(initialTier({ ...base, softwareRenderer: true })).toBe('low');
  });
  it('Einstellungen je Stufe', () => {
    expect(tierSettings('high', 3, false).resolutionScale).toBe(2);
    expect(tierSettings('medium', 2, false).resolutionScale).toBe(1.5);
    expect(tierSettings('low', 2, false)).toMatchObject({ showDebris: false, updateHz: 0.5 });
    expect(tierSettings('low', 2, true).showDebris).toBe(true);
    expect(tierSettings('2d', 2, false).atmosphere).toBe(false);
  });
  it('Governor misst Renderdauer: stuft bei > 33 ms ab, nie nach oben, mit Abkühlzeit', () => {
    const g = new FpsGovernor(4, 5000);
    expect(g.suggest('high', 0)).toBe('high'); // zu wenige Messwerte
    for (let k = 0; k < 4; k++) g.frame(8); // schnelles Gerät, selten gerendert
    expect(g.averageMs()).toBe(8);
    expect(g.suggest('high', 100_000)).toBe('high'); // seltene, schnelle Frames → keine Abstufung
    for (let k = 0; k < 4; k++) g.frame(120);
    expect(g.suggest('high', 100_000)).toBe('medium');
    for (let k = 0; k < 4; k++) g.frame(120);
    expect(g.suggest('medium', 102_000)).toBe('medium'); // Abkühlzeit
    expect(g.suggest('medium', 106_000)).toBe('low');
    for (let k = 0; k < 4; k++) g.frame(500);
    expect(g.suggest('low', 200_000)).toBe('low'); // nie automatisch nach 2D
    g.frame(Number.NaN);
    g.frame(-1);
    // Sehr langsame Frames: Abstufung bereits nach 3 Messwerten (Median), Ausreißer allein genügt nicht
    const fast = new FpsGovernor(8, 5000);
    fast.frame(900);
    fast.frame(10);
    fast.frame(12);
    expect(fast.suggest('high', 1000)).toBe('high');
    fast.frame(400);
    fast.frame(450);
    expect(fast.suggest('high', 1000)).toBe('medium');
    g.reset();
    expect(g.averageMs()).toBeNull();
  });
});

describe('Einstellungen (localStorage)', () => {
  const mem = (): KeyValueStore & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    };
  };
  it('speichert, bereinigt und löscht', () => {
    const s = mem();
    const p = new PrefsStore(s);
    p.update({
      lang: 'de',
      units: 'imperial',
      location: { name: 'Wien', latDeg: 48.2, lonDeg: 16.37, heightKm: 0.2 },
    });
    expect(p.load()).toMatchObject({ lang: 'de', units: 'imperial', location: { name: 'Wien' } });
    p.update({ location: undefined });
    expect(p.load().location).toBeUndefined();
    s.data.set(
      'otc.prefs.v1',
      JSON.stringify({
        lang: 'xx',
        location: { name: 'X', latDeg: 200, lonDeg: 0, heightKm: 0 },
        quality: 'ultra',
      }),
    );
    expect(p.load()).toEqual({});
    s.data.set('otc.prefs.v1', '{kaputt');
    expect(p.load()).toEqual({});
    p.clear();
    expect(s.data.size).toBe(0);
  });
  it('blockierter Speicher wirft nie', () => {
    const throwing: KeyValueStore = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceeded');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };
    const p = new PrefsStore(throwing);
    expect(p.load()).toEqual({});
    expect(p.save({ lang: 'de' })).toBe(false);
    expect(() => p.clear()).not.toThrow();
    expect(new PrefsStore(null).save({})).toBe(false);
  });
});

describe('URL-Zustand', () => {
  it('nur Objekt und Kamera, ungültige Werte ignoriert', () => {
    expect(parseUrlState('?sat=25544&cam=16.37,48.20,20000')).toEqual({
      norad: 25544,
      camera: { lonDeg: 16.37, latDeg: 48.2, heightKm: 20000 },
    });
    expect(parseUrlState('?sat=abc&cam=999,0,1')).toEqual({});
    expect(parseUrlState('?cam=1,2')).toEqual({});
    expect(
      buildUrlState({
        norad: 270001,
        camera: { lonDeg: 1.234, latDeg: -5.678, heightKm: 12345.6 },
      }),
    ).toBe('?sat=270001&cam=1.23%2C-5.68%2C12346');
    expect(buildUrlState({})).toBe('');
  });
});

describe('Katalog', () => {
  const cat = new Catalog(snapshot().objects);
  it('Suche nach Name (Teilstring, Groß/Klein) und NORAD-ID', () => {
    expect(cat.search('iss').map((e) => e.norad)).toEqual([49044, 25544]); // Präfixtreffer alphabetisch
    expect(cat.search('25544')[0]?.name).toBe('ISS (ZARYA)');
    expect(cat.search('2554').length).toBeGreaterThan(0);
    expect(cat.search('tianhe')[0]?.norad).toBe(48274);
    expect(cat.search('  ')).toEqual([]);
    expect(cat.byId(25544)?.category).toBe('station');
    expect(cat.byId(1)).toBeUndefined();
  });
  it('Sichtbarkeitsmaske aus Filter und Trümmer-Einstellung', () => {
    const f = defaultFilter();
    expect(visibilityMask(cat, f, true).reduce((a, b) => a + b, 0)).toBe(cat.size);
    expect(visibilityMask(cat, f, false).reduce((a, b) => a + b, 0)).toBe(cat.size - 3);
    f.categories.delete('starlink');
    expect(visibilityMask(cat, f, true).reduce((a, b) => a + b, 0)).toBe(cat.size - 5);
    f.orbits.clear();
    expect(visibilityMask(cat, f, true).reduce((a, b) => a + b, 0)).toBe(0);
  });
});
