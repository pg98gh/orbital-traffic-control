import { describe, expect, it } from 'vitest';
import { ManifestSchema, SnapshotSchema } from '@otc/schema';
import { clearHalt, loadManifest, loadState, rollbackData, runIngest } from '../src/ingest.js';
import { MANIFEST_KEY, snapshotKey } from '../src/keys.js';
import { decodeSnapshot } from '../src/snapshot.js';
import { MemoryStorage } from '../src/storage.js';
import {
  fixtureResponder,
  jsonResponse,
  loadValidFixtures,
  makeDeps,
  readFixture,
} from './helpers.js';

const TWO_HOURS = 2 * 3_600_000;

async function snapshotOf(storage: MemoryStorage) {
  const m = await loadManifest(storage);
  if (!m) throw new Error('kein Manifest');
  const gz = await storage.get(snapshotKey(m.current.hash));
  if (!gz) throw new Error('kein Snapshot');
  return SnapshotSchema.parse(decodeSnapshot(gz));
}

describe('Ingest: gültige Antwort', () => {
  it('schreibt Snapshot und danach Manifest (Manifest zuletzt)', async () => {
    const t = makeDeps(fixtureResponder());
    const order: string[] = [];
    const put = t.storage.put.bind(t.storage);
    t.storage.put = async (key, data) => {
      order.push(key);
      return put(key, data);
    };
    const res = await runIngest(t.deps);
    expect(res.result).toBe('ok');
    const snapIdx = order.findIndex((k) => k.startsWith('snapshots/'));
    const manIdx = order.indexOf(MANIFEST_KEY);
    expect(snapIdx).toBeGreaterThanOrEqual(0);
    expect(manIdx).toBeGreaterThan(snapIdx);
    // Danach nur noch Zustand/Logs, keine Snapshot-Schreibvorgänge
    expect(order.slice(manIdx + 1).every((k) => !k.startsWith('snapshots/'))).toBe(true);

    const manifest = ManifestSchema.parse(await loadManifest(t.storage));
    expect(manifest.previous).toBeNull();
    expect(manifest.sources.every((s) => s.status === 'ok')).toBe(true);
    const snap = await snapshotOf(t.storage);
    expect(snap.objects.length).toBe(manifest.current.objectCount);
    expect(t.alerts).toHaveLength(0);
    // Jede Gruppe genau einmal abgerufen, mit User-Agent
    expect(t.calls).toHaveLength(t.deps.config.groups.length);
  });

  it('führt Gruppen per NORAD-ID zusammen, spezifischste Kategorie gewinnt', async () => {
    const t = makeDeps(fixtureResponder());
    await runIngest(t.deps);
    const snap = await snapshotOf(t.storage);
    const ids = snap.objects.map((o) => o.NORAD_CAT_ID);
    expect(new Set(ids).size).toBe(ids.length);
    const byId = new Map(snap.objects.map((o) => [o.NORAD_CAT_ID, o]));
    expect(byId.get(25544)?.CATEGORY).toBe('station'); // auch in „active“ enthalten
    expect(byId.get(44000)?.CATEGORY).toBe('starlink');
    expect(byId.get(41866)?.CATEGORY).toBe('weather');
    expect(byId.get(30000)?.CATEGORY).toBe('rocket-body'); // R/B in „active“
    expect(byId.get(49863)?.CATEGORY).toBe('debris');
    expect(byId.get(270001)?.CATEGORY).toBe('other'); // 6-stellige ID
  });

  it('behält den vorherigen Snapshot als previous', async () => {
    const t = makeDeps(fixtureResponder());
    await runIngest(t.deps);
    const first = await loadManifest(t.storage);
    t.advance(TWO_HOURS);
    await runIngest(t.deps);
    const second = await loadManifest(t.storage);
    expect(second?.current.hash).not.toBe(first?.current.hash);
    expect(second?.previous?.hash).toBe(first?.current.hash);
  });

  it('überspringt Läufe innerhalb des Mindestintervalls (Usage-Policy)', async () => {
    const t = makeDeps(fixtureResponder());
    await runIngest(t.deps);
    const callsAfterFirst = t.calls.length;
    t.advance(30 * 60_000);
    const res = await runIngest(t.deps);
    expect(res.result).toBe('skipped');
    expect(t.calls.length).toBe(callsAfterFirst);
    expect((await loadState(t.storage)).lastIngest?.result).toBe('ok');
  });

  it('Kill-Switch: kein Abruf', async () => {
    const t = makeDeps(fixtureResponder(), { env: { INGEST_ENABLED: 'false' } });
    expect((await runIngest(t.deps)).result).toBe('skipped');
    expect(t.calls).toHaveLength(0);
  });

  it('Objektname mit <script> wird unverändert als Text gespeichert', async () => {
    const data = loadValidFixtures();
    const stations = [...(data.stations ?? [])] as Record<string, unknown>[];
    stations[1] = { ...stations[1], OBJECT_NAME: '<script>alert(1)</script>' };
    const t = makeDeps(fixtureResponder({ stations }));
    await runIngest(t.deps);
    const snap = await snapshotOf(t.storage);
    expect(snap.objects.some((o) => o.OBJECT_NAME === '<script>alert(1)</script>')).toBe(true);
  });

  it('1 % ungültige Datensätze: veröffentlicht ohne diese, Warnung geloggt', async () => {
    const data = loadValidFixtures();
    const starlink = [...(data.starlink ?? [])] as Record<string, unknown>[];
    starlink[150] = { ...starlink[150], ECCENTRICITY: 1.5 };
    starlink[151] = { ...starlink[151], MEAN_MOTION: 25 };
    starlink[152] = { ...starlink[152], EPOCH: '2020-01-01T00:00:00' };
    starlink[153] = { ...starlink[153], NORAD_CAT_ID: -5 };
    const t = makeDeps(fixtureResponder({ starlink }));
    const res = await runIngest(t.deps);
    expect(res.result).toBe('ok');
    const snap = await snapshotOf(t.storage);
    expect(snap.objects.find((o) => o.NORAD_CAT_ID === 44000 + 150 * 7)).toBeUndefined();
    expect(t.logger.has('ingest.rejected_records', 'warn')).toBe(true);
    expect(t.alerts).toHaveLength(0);
  });
});

describe('Ingest: fehlerhafte Antworten → nichts veröffentlicht, Alarm', () => {
  async function withPrevious(responder: Parameters<typeof makeDeps>[0]) {
    const good = makeDeps(fixtureResponder());
    await runIngest(good.deps);
    const before = await good.storage.get(MANIFEST_KEY);
    good.advance(TWO_HOURS);
    const bad = makeDeps(responder, { storage: good.storage, now: good.deps.now() });
    const res = await runIngest(bad.deps);
    const after = await good.storage.get(MANIFEST_KEY);
    return { res, bad, before, after };
  }

  it('leere Antwort', async () => {
    const t = makeDeps(
      fixtureResponder(
        Object.fromEntries(
          Object.keys(loadValidFixtures()).map((g) => [
            g,
            JSON.parse(readFixture('empty.json')) as unknown,
          ]),
        ),
      ),
    );
    const res = await runIngest(t.deps);
    expect(res.result).toBe('failed');
    expect(await t.storage.get(MANIFEST_KEY)).toBeNull();
    expect(t.alerts).toHaveLength(1);
  });

  it('halbierte Objektzahl', async () => {
    const data = loadValidFixtures();
    const halved = Object.fromEntries(
      Object.entries(data).map(([g, l]) => [g, l.slice(0, Math.floor(l.length / 2))]),
    );
    const { res, bad, before, after } = await withPrevious(fixtureResponder(halved));
    expect(res.result).toBe('failed');
    expect(res.reason).toMatch(/Objektanzahl/);
    expect(after).toEqual(before);
    expect(bad.alerts).toHaveLength(1);
  });

  it('ungültiges JSON', async () => {
    const { res, bad, before, after } = await withPrevious(
      fixtureResponder({ gnss: new Response(readFixture('invalid-json.json'), { status: 200 }) }),
    );
    expect(res.result).toBe('failed');
    expect(res.reason).toMatch(/kein gültiges JSON/);
    expect(after).toEqual(before);
    expect(bad.alerts).toHaveLength(1);
  });

  it('Antwort ist kein Array', async () => {
    const t = makeDeps(fixtureResponder({ stations: { error: 'x' } }));
    expect((await runIngest(t.deps)).reason).toMatch(/kein JSON-Array/);
  });

  it('10 % ungültige Datensätze', async () => {
    const data = loadValidFixtures();
    const active = (data.active ?? []).map((o, i) =>
      i % 3 === 0 ? { ...(o as object), INCLINATION: 400 } : o,
    );
    const { res, after, before, bad } = await withPrevious(fixtureResponder({ active }));
    expect(res.result).toBe('failed');
    expect(res.reason).toMatch(/verworfen/);
    expect(after).toEqual(before);
    expect(bad.alerts).toHaveLength(1);
  });

  it('Nicht-Timeout-Netzwerkfehler (z. B. DNS/TLS): kein Retry, Abbruch', async () => {
    const t = makeDeps(() => {
      throw new TypeError('fetch failed');
    });
    expect((await runIngest(t.deps)).result).toBe('failed');
    expect(t.calls).toHaveLength(1);
    expect(t.sleeps).toHaveLength(0);
  });

  it.each([403, 404, 301, 303, 429])(
    'HTTP %i: kein Retry, Abbruch, Halt bis zur Freigabe, Alarm',
    async (status) => {
      const t = makeDeps(
        () =>
          new Response('nein', {
            status,
            headers: status === 301 ? { location: 'https://x' } : {},
          }),
      );
      const res = await runIngest(t.deps);
      expect(res.result).toBe('failed');
      expect(t.calls).toHaveLength(1);
      expect(t.sleeps).toHaveLength(0);
      expect(t.alerts[0]?.severity).toBe('high');
      expect((await loadState(t.storage)).haltedReason).toMatch(String(status));
      // Folgelauf bleibt angehalten
      t.advance(TWO_HOURS);
      expect((await runIngest(t.deps)).result).toBe('skipped');
      expect(t.calls).toHaveLength(1);
      await clearHalt(t.storage);
      expect((await loadState(t.storage)).haltedReason).toBeNull();
    },
  );

  it('HTTP 503: kein Retry, Abbruch, nächster Lauf darf es erneut versuchen', async () => {
    const t = makeDeps(() => new Response('busy', { status: 503 }));
    const res = await runIngest(t.deps);
    expect(res.result).toBe('failed');
    expect(t.calls).toHaveLength(1);
    expect(t.alerts[0]?.severity).toBe('medium');
    expect((await loadState(t.storage)).haltedReason).toBeNull();
  });

  it('Timeout: max. 2 Retries mit Backoff, dann Abbruch', async () => {
    const t = makeDeps(() => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    });
    const res = await runIngest(t.deps);
    expect(res.result).toBe('failed');
    expect(t.calls).toHaveLength(3);
    expect(t.sleeps).toEqual([5000, 10000]);
    expect(t.alerts).toHaveLength(1);
  });

  it('Timeout, dann Erfolg beim Retry', async () => {
    const ok = fixtureResponder();
    let first = true;
    const t = makeDeps((g, u) => {
      if (first) {
        first = false;
        throw new DOMException('timeout', 'TimeoutError');
      }
      return ok(g, u);
    });
    expect((await runIngest(t.deps)).result).toBe('ok');
    expect(t.sleeps).toEqual([5000]);
  });

  it('Überschreitung des Größenlimits (Content-Length und gestreamt)', async () => {
    const big = JSON.stringify(loadValidFixtures().active);
    const t1 = makeDeps(() => new Response(big, { status: 200 }), {
      env: { MAX_BYTES_PER_GROUP: '2048' },
    });
    expect((await runIngest(t1.deps)).reason).toMatch(/überschreitet/);
    expect(t1.alerts).toHaveLength(1);
    const t2 = makeDeps(
      () => new Response(big, { status: 200, headers: { 'content-length': String(big.length) } }),
      { env: { MAX_BYTES_PER_GROUP: '2048' } },
    );
    expect((await runIngest(t2.deps)).reason).toMatch(/überschreitet/);
    expect(t2.calls).toHaveLength(1);
  });

  it('Schreibfehler mitten im Lauf: altes Manifest bleibt gültig', async () => {
    const good = makeDeps(fixtureResponder());
    await runIngest(good.deps);
    const before = await good.storage.get(MANIFEST_KEY);
    const oldManifest = await loadManifest(good.storage);
    good.advance(TWO_HOURS);
    good.storage.failPut = (k) => k.startsWith('snapshots/');
    const res = await runIngest(good.deps);
    expect(res.result).toBe('failed');
    expect(await good.storage.get(MANIFEST_KEY)).toEqual(before);
    // Snapshot, auf den das alte Manifest zeigt, ist weiterhin lesbar
    expect(await good.storage.get(snapshotKey(oldManifest?.current.hash ?? ''))).not.toBeNull();
  });

  it('beschädigter Snapshot beim Zurücklesen → Manifest bleibt unverändert', async () => {
    const t = makeDeps(fixtureResponder());
    const get = t.storage.get.bind(t.storage);
    t.storage.get = async (key) => {
      const v = await get(key);
      return key.startsWith('snapshots/') && v ? v.slice(1) : v;
    };
    const res = await runIngest(t.deps);
    expect(res.result).toBe('failed');
    expect(res.reason).toMatch(/Hash/);
    expect(await t.storage.get(MANIFEST_KEY)).toBeNull();
  });

  it('nach Teilfehler werden bereits geladene Gruppen im nächsten Lauf nicht erneut abgerufen', async () => {
    let failGnss = true;
    const ok = fixtureResponder();
    const t = makeDeps((g, u) =>
      g === 'gnss' && failGnss ? new Response('', { status: 503 }) : ok(g, u),
    );
    expect((await runIngest(t.deps)).result).toBe('failed');
    const firstCalls = [...t.calls];
    failGnss = false;
    t.advance(20 * 60_000);
    expect((await runIngest(t.deps)).result).toBe('ok');
    const second = t.calls
      .slice(firstCalls.length)
      .map((u) => new URL(u).searchParams.get('GROUP'));
    expect(second).not.toContain('stations');
    expect(second).toContain('gnss');
    const m = await loadManifest(t.storage);
    expect(m?.sources.find((s) => s.group === 'stations')?.status).toBe('skipped');
  });
});

describe('Daten-Rollback', () => {
  it('setzt current auf previous und ist umkehrbar', async () => {
    const t = makeDeps(fixtureResponder());
    await expect(rollbackData(t.storage)).rejects.toThrow(/Kein vorheriger/);
    await runIngest(t.deps);
    t.advance(TWO_HOURS);
    await runIngest(t.deps);
    const m = await loadManifest(t.storage);
    const rolled = await rollbackData(t.storage);
    expect(rolled.current.hash).toBe(m?.previous?.hash);
    expect(rolled.previous?.hash).toBe(m?.current.hash);
    const back = await rollbackData(t.storage);
    expect(back.current.hash).toBe(m?.current.hash);
  });

  it('verweigert Rollback auf beschädigten Snapshot', async () => {
    const t = makeDeps(fixtureResponder());
    await runIngest(t.deps);
    t.advance(TWO_HOURS);
    await runIngest(t.deps);
    const m = await loadManifest(t.storage);
    await t.storage.put(snapshotKey(m?.previous?.hash ?? ''), 'kaputt');
    await expect(rollbackData(t.storage)).rejects.toThrow(/beschädigt/);
  });
});

describe('Aufräumen', () => {
  it('löscht alte Snapshots außer current/previous und alte Logs', async () => {
    const t = makeDeps(fixtureResponder());
    await t.storage.put('snapshots/' + 'a'.repeat(64) + '.json.gz', 'alt');
    await t.storage.append('ingest-log/2026-01-01.jsonl', '{}');
    t.advance(40 * 86_400_000);
    await runIngest(t.deps);
    t.advance(TWO_HOURS);
    await runIngest(t.deps);
    const snaps = await t.storage.list('snapshots/');
    expect(snaps).toHaveLength(2);
    expect(await t.storage.get('ingest-log/2026-01-01.jsonl')).toBeNull();
  });
});

describe('Antwort-Hilfen', () => {
  it('jsonResponse', async () => {
    expect(await jsonResponse('x').text()).toBe('x');
  });
});
