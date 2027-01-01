import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { webhookAlertSink } from '../src/alert.js';
import { mergeGroups, refineCategory } from '../src/categorize.js';
import { DEFAULT_SOURCE_URL, loadConfig } from '../src/config.js';
import { jsonLogger, silentLogger } from '../src/log.js';
import { buildSnapshot, decodeSnapshot } from '../src/snapshot.js';
import { SourceHttpError, fetchGroup } from '../src/source.js';
import { FsStorage, MemoryStorage, assertValidKey } from '../src/storage.js';
import { checkRecord } from '../src/validate.js';
import { CapturingLogger, FIXTURE_DIR, NOW, loadValidFixtures } from './helpers.js';

describe('Konfiguration', () => {
  it('Standardwerte und Gruppenliste', () => {
    const c = loadConfig({});
    expect(c.SOURCE_URL_TEMPLATE).toBe(DEFAULT_SOURCE_URL);
    expect(c.MIN_INTERVAL_MINUTES).toBeGreaterThanOrEqual(110);
    expect(c.groups[0]).toEqual({ group: 'stations', category: 'station' });
    expect(c.INGEST_ENABLED).toBe(true);
  });

  it('lehnt unsichere oder kaputte Werte ab', () => {
    expect(() => loadConfig({ SOURCE_URL_TEMPLATE: 'http://x/{group}' })).toThrow();
    expect(() => loadConfig({ SOURCE_URL_TEMPLATE: 'https://x/' })).toThrow();
    expect(() => loadConfig({ ALERT_WEBHOOK_URL: 'http://hook' })).toThrow();
    expect(() => loadConfig({ GROUPS: 'a:station,a:debris' })).toThrow(/Duplikate/);
    expect(() => loadConfig({ GROUPS: '../x:station' })).toThrow(/Gruppenname/);
    expect(() => loadConfig({ GROUPS: 'x:unbekannt' })).toThrow();
    expect(() => loadConfig({ GROUPS: ' , ' })).toThrow(/leer/);
    expect(loadConfig({ INGEST_ENABLED: '0', GROUPS: '' }).INGEST_ENABLED).toBe(false);
  });
});

describe('Speicher', () => {
  const dir = mkdtempSync(join(tmpdir(), 'otc-store-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('FsStorage: schreibt atomar, liest, listet, löscht', async () => {
    const s = new FsStorage(dir);
    expect(await s.get('manifest.json')).toBeNull();
    await s.put('snapshots/abc.json.gz', new Uint8Array([1, 2, 3]));
    await s.put('manifest.json', '{}');
    expect([...((await s.get('snapshots/abc.json.gz')) ?? [])]).toEqual([1, 2, 3]);
    await s.append('ingest-log/2026-11-02.jsonl', '{"a":1}');
    await s.append('ingest-log/2026-11-02.jsonl', '{"a":2}\n');
    expect(
      new TextDecoder().decode((await s.get('ingest-log/2026-11-02.jsonl')) ?? new Uint8Array()),
    ).toBe('{"a":1}\n{"a":2}\n');
    expect((await s.list('snapshots/')).map((f) => f.key)).toEqual(['snapshots/abc.json.gz']);
    expect(await s.list('gibtsnicht/')).toEqual([]);
    expect(readdirSync(join(dir, 'snapshots')).some((n) => n.includes('.tmp-'))).toBe(false);
    await s.delete('snapshots/abc.json.gz');
    expect(await s.get('snapshots/abc.json.gz')).toBeNull();
  });

  it('FsStorage: folgt keinen symbolischen Links (Lesen, Anhängen) und ersetzt sie beim Schreiben', async () => {
    const s = new FsStorage(dir);
    const outside = mkdtempSync(join(tmpdir(), 'otc-outside-'));
    writeFileSync(join(outside, 'secret.txt'), 'geheim');
    mkdirSync(join(dir, 'links'), { recursive: true });
    symlinkSync(join(outside, 'secret.txt'), join(dir, 'links', 'manifest.json'));
    symlinkSync(join(outside, 'secret.txt'), join(dir, 'links', 'log.jsonl'));
    await expect(s.get('links/manifest.json')).rejects.toThrow();
    await expect(s.append('links/log.jsonl', 'x')).rejects.toThrow();
    await s.put('links/manifest.json', '{"neu":true}');
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('geheim');
    expect(lstatSync(join(dir, 'links', 'manifest.json')).isSymbolicLink()).toBe(false);
    expect((await s.list('links/')).map((f) => f.key)).toEqual(['links/manifest.json']);
    rmSync(outside, { recursive: true, force: true });
  });

  it('FsStorage: Verzeichnisse im Pfad dürfen keine symbolischen Links sein', async () => {
    const s = new FsStorage(dir);
    const outside = mkdtempSync(join(tmpdir(), 'otc-outside-'));
    writeFileSync(join(outside, 'manifest.json'), 'geheim');
    symlinkSync(outside, join(dir, 'umweg'));
    await expect(s.get('umweg/manifest.json')).rejects.toThrow(/Link/);
    await expect(s.put('umweg/neu.json', '{}')).rejects.toThrow(/Link/);
    await expect(s.append('umweg/log.jsonl', 'x')).rejects.toThrow(/Link/);
    await expect(s.list('umweg/')).rejects.toThrow(/Link/);
    await expect(s.delete('umweg/manifest.json')).rejects.toThrow(/Link/);
    expect(readdirSync(outside)).toEqual(['manifest.json']);
    expect(readFileSync(join(outside, 'manifest.json'), 'utf8')).toBe('geheim');
    rmSync(outside, { recursive: true, force: true });
  });

  it('FsStorage: räumt verwaiste Temp-Dateien nach einem Absturz auf (nur alte, nur reguläre Dateien)', async () => {
    const s = new FsStorage(dir);
    mkdirSync(join(dir, 'aufr', 'snapshots'), { recursive: true });
    const old = join(dir, 'aufr', 'snapshots', 'x.json.gz.tmp-0123456789ab');
    const fresh = join(dir, 'aufr', 'snapshots', 'y.json.gz.tmp-ba9876543210');
    const keep = join(dir, 'aufr', 'snapshots', 'z.json.gz');
    for (const f of [old, fresh, keep]) writeFileSync(f, 'x');
    const past = new Date(Date.now() - 2 * 3_600_000);
    utimesSync(old, past, past);
    utimesSync(keep, past, past);
    expect(await s.removeStaleTemp(3_600_000, Date.now())).toBe(1);
    expect(readdirSync(join(dir, 'aufr', 'snapshots')).sort()).toEqual([
      'y.json.gz.tmp-ba9876543210',
      'z.json.gz',
    ]);
  });

  it('FsStorage: lässt bei Fehlern keine Temp-Datei zurück', async () => {
    const s = new FsStorage(dir);
    mkdirSync(join(dir, 'kaputt', 'manifest.json'), { recursive: true }); // Ziel ist ein Verzeichnis
    await expect(s.put('kaputt/manifest.json', '{}')).rejects.toThrow();
    expect(readdirSync(join(dir, 'kaputt')).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });

  it('FsStorage: synchronisiert Datei und Verzeichnis vor bzw. nach dem Umbenennen', async () => {
    const calls: string[] = [];
    const s = new FsStorage(dir, { onSync: (what) => calls.push(what) });
    await s.put('sync/manifest.json', '{}');
    expect(calls).toEqual(['file', 'dir']);
  });

  it('verhindert Pfad-Traversal und ungültige Schlüssel', async () => {
    const s = new FsStorage(dir);
    for (const k of ['../etc/passwd', '/abs', 'a/../../b', 'A-Groß', '', 'a//b']) {
      expect(() => assertValidKey(k)).toThrow();
      await expect(s.get(k)).rejects.toThrow();
    }
    const m = new MemoryStorage();
    await expect(m.put('../x', 'y')).rejects.toThrow();
  });
});

describe('Quelle', () => {
  it('Fixture-Verzeichnis statt HTTP', async () => {
    const text = await fetchGroup('stations', {
      urlTemplate: DEFAULT_SOURCE_URL,
      userAgent: 'test',
      timeoutMs: 1000,
      maxBytes: 10_000_000,
      fixtureDir: `${FIXTURE_DIR}valid`,
    });
    expect(JSON.parse(text)).toHaveLength(3);
    await expect(
      fetchGroup('active', {
        urlTemplate: DEFAULT_SOURCE_URL,
        userAgent: 'test',
        timeoutMs: 1000,
        maxBytes: 100,
        fixtureDir: `${FIXTURE_DIR}valid`,
      }),
    ).rejects.toThrow(/überschreitet/);
  });

  it('setzt User-Agent, folgt keinen Redirects, kodiert Gruppennamen', async () => {
    let seen: RequestInit | undefined;
    let seenUrl = '';
    const text = await fetchGroup('a b', {
      urlTemplate: 'https://example.invalid/gp?GROUP={group}',
      userAgent: 'OTC-Test/1.0',
      timeoutMs: 1000,
      maxBytes: 1000,
      fetchImpl: (async (u: string, init: RequestInit) => {
        seen = init;
        seenUrl = u;
        return new Response('[]');
      }) as unknown as typeof fetch,
    });
    expect(text).toBe('[]');
    expect(seenUrl).toBe('https://example.invalid/gp?GROUP=a%20b');
    expect((seen?.headers as Record<string, string>)['User-Agent']).toBe('OTC-Test/1.0');
    expect(seen?.redirect).toBe('manual');
  });

  it('leerer Body und HTTP-Fehlerklasse', async () => {
    const base = {
      urlTemplate: 'https://e.invalid/{group}',
      userAgent: 'x',
      timeoutMs: 1000,
      maxBytes: 10,
    };
    expect(
      await fetchGroup('g', {
        ...base,
        fetchImpl: (async () => new Response(null, { status: 200 })) as typeof fetch,
      }),
    ).toBe('');
    const err = await fetchGroup('g', {
      ...base,
      fetchImpl: (async () => new Response('x', { status: 418 })) as typeof fetch,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceHttpError);
    expect((err as SourceHttpError).status).toBe(418);
  });
});

describe('Validierung einzelner Datensätze', () => {
  const base = (loadValidFixtures().stations ?? [])[0] as Record<string, unknown>;
  it.each([
    ['schema', { OBJECT_NAME: 5 }],
    ['epoch-invalid', { EPOCH: '2026-99-99Tkaputt' }],
    ['epoch-future', { EPOCH: '2026-11-05T00:00:00' }],
    ['epoch-too-old', { EPOCH: '2026-08-01T00:00:00' }],
    ['mean-motion', { MEAN_MOTION: 0 }],
    ['eccentricity', { ECCENTRICITY: 1 }],
    ['inclination', { INCLINATION: -1 }],
    ['propagation', { MEAN_MOTION: 0.00001, ECCENTRICITY: 0.56 }],
  ])('%s', (reason, patch) => {
    expect(checkRecord({ ...base, ...patch }, NOW, 60)).toEqual({ ok: false, reason });
  });
  it('gültiger Datensatz, NORAD-ID ohne Längenannahme', () => {
    expect(checkRecord({ ...base, NORAD_CAT_ID: 1_234_567 }, NOW, 60).ok).toBe(true);
  });
});

describe('Kategorien', () => {
  it('verfeinert allgemeine Gruppen per Namensmuster', () => {
    expect(refineCategory('other', 'SL-16 R/B')).toBe('rocket-body');
    expect(refineCategory('other', 'FENGYUN 1C DEB')).toBe('debris');
    expect(refineCategory('other', 'DEBUT')).toBe('other');
    expect(refineCategory('starlink', 'X R/B')).toBe('starlink');
  });

  it('jüngste Epoche gewinnt bei Duplikaten, Kategorie der ersten Gruppe bleibt', () => {
    const rec = (loadValidFixtures().stations ?? [])[0] as never;
    const newer = { ...(rec as object), EPOCH: '2026-11-01T23:00:00', OBJECT_NAME: 'NEU' } as never;
    const merged = mergeGroups([
      { config: { group: 'stations', category: 'station' }, records: [rec] },
      { config: { group: 'active', category: 'other' }, records: [newer] },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.OBJECT_NAME).toBe('NEU');
    expect(merged[0]?.CATEGORY).toBe('station');
  });
});

describe('Snapshot', () => {
  it('ist deterministisch und dekodierbar', () => {
    const a = buildSnapshot([], '2026-11-02T00:00:00.000Z');
    const b = buildSnapshot([], '2026-11-02T00:00:00.000Z');
    expect(a.hash).toBe(b.hash);
    expect(a.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(decodeSnapshot(a.gzipped)).toEqual({
      schemaVersion: 1,
      createdAt: '2026-11-02T00:00:00.000Z',
      objects: [],
    });
  });
});

describe('Alarme', () => {
  const alert = { severity: 'high', title: 'T', detail: 'D', runbook: 'RB' } as const;

  it('sendet JSON an den Webhook, ohne Secret zu loggen', async () => {
    const logger = new CapturingLogger();
    let body = '';
    const sink = webhookAlertSink('https://hook.invalid/secret-token', 'staging', logger, (async (
      _u: string,
      init: RequestInit,
    ) => {
      body = String(init.body);
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch);
    await sink(alert);
    expect(JSON.parse(body)).toMatchObject({ severity: 'high', environment: 'staging' });
    expect(JSON.stringify(logger.entries)).not.toContain('secret-token');
  });

  it('Zustellfehler brechen nicht ab', async () => {
    const logger = new CapturingLogger();
    await webhookAlertSink(
      'https://h.invalid',
      'p',
      logger,
      (async () => new Response('', { status: 500 })) as typeof fetch,
    )(alert);
    await webhookAlertSink('https://h.invalid', 'p', logger, (async () => {
      throw new Error('down');
    }) as typeof fetch)(alert);
    await webhookAlertSink(undefined, 'p', logger)(alert);
    expect(logger.entries.filter((e) => e.event === 'alert.delivery_failed')).toHaveLength(2);
  });

  it('Logger', () => {
    silentLogger.log('info', 'x');
    const out = process.stdout.write;
    const err = process.stderr.write;
    const lines: string[] = [];
    process.stdout.write = ((s: string) => lines.push(s)) as never;
    process.stderr.write = ((s: string) => lines.push(s)) as never;
    try {
      jsonLogger.log('info', 'a', { n: 1 });
      jsonLogger.log('error', 'b');
    } finally {
      process.stdout.write = out;
      process.stderr.write = err;
    }
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ level: 'info', event: 'a', n: 1 });
    expect(JSON.parse(lines[1] ?? '')).toMatchObject({ level: 'error', event: 'b' });
  });
});
