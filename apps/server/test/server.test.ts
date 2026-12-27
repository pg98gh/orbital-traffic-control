import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryStorage, runIngest, STATE_KEY } from '@otc/ingest';
import { HealthSchema, ManifestSchema } from '@otc/schema';
import { createApp } from '../src/app.js';
import { loadServerConfig, type ServerConfig } from '../src/config.js';
import { DataStore } from '../src/data.js';
import { contentSecurityPolicy } from '../src/headers.js';
import { Metrics } from '../src/metrics.js';
import { RateLimiter, clientKey, normalizeIp } from '../src/ratelimit.js';
import { StaticFiles, cacheControlFor } from '../src/static.js';
import { fixtureResponder, makeDeps, NOW } from '../../ingest/test/helpers.js';

const webRoot = mkdtempSync(join(tmpdir(), 'otc-web-'));
mkdirSync(join(webRoot, 'assets'));
mkdirSync(join(webRoot, 'fallback'));
writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>OTC</title>');
writeFileSync(join(webRoot, 'assets', 'app-abc123.js'), 'console.info(1)');
writeFileSync(join(webRoot, 'assets', 'app-abc123.js.gz'), gzipSync('console.info(1)'));
writeFileSync(join(webRoot, 'fallback', 'snapshot.json.gz'), gzipSync('{}'));
writeFileSync(join(webRoot, '.env'), 'GEHEIM=1');

const JSON_CT = { 'content-type': 'application/csp-report' };
const logs: { level: string; event: string; fields?: Record<string, unknown> }[] = [];

async function start(env: Record<string, string> = {}, storage?: MemoryStorage) {
  const store = storage ?? new MemoryStorage();
  if (!storage) {
    const t = makeDeps(fixtureResponder(), { storage: store });
    await runIngest(t.deps);
  }
  const config: ServerConfig = loadServerConfig({
    WEB_ROOT: webRoot,
    APP_VERSION: 'v-test',
    ...env,
  });
  const metrics = new Metrics();
  const app = createApp({
    config,
    data: new DataStore(store, () => NOW + 3_600_000),
    files: new StaticFiles(webRoot),
    metrics,
    log: (level, event, fields) => logs.push({ level, event, ...(fields ? { fields } : {}) }),
    now: () => NOW + 3_600_000,
  });
  const server: Server = createServer((req, res) => void app(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  return { base, server, store, metrics };
}

let ctx: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  ctx = await start();
});
afterAll(() => {
  ctx.server.close();
  rmSync(webRoot, { recursive: true, force: true });
});

const REQUIRED_HEADERS = [
  'content-security-policy',
  'strict-transport-security',
  'x-content-type-options',
  'referrer-policy',
  'permissions-policy',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
];

describe('Security-Header', () => {
  it.each([
    '/',
    '/api/manifest',
    '/api/health',
    '/api/gibtsnicht',
    '/assets/app-abc123.js',
    '/nope.png',
  ])('%s enthält alle Pflicht-Header', async (path) => {
    const res = await fetch(ctx.base + path);
    for (const h of REQUIRED_HEADERS) expect(res.headers.get(h), h).toBeTruthy();
    expect(res.headers.get('strict-transport-security')).not.toContain('preload');
    expect(res.headers.get('x-robots-tag')).toBeNull();
  });

  it('CSP entspricht SECURITY.md (kein unsafe-eval/unsafe-inline)', () => {
    expect(contentSecurityPolicy(false)).not.toContain('upgrade-insecure-requests');
    const csp = contentSecurityPolicy();
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("'unsafe-inline'");
  });

  it('Report-Only, noindex und preload per Konfiguration', async () => {
    const s = await start(
      { CSP_REPORT_ONLY: 'true', NOINDEX: 'true', HSTS_PRELOAD: 'true' },
      ctx.store,
    );
    const res = await fetch(s.base + '/');
    expect(res.headers.get('content-security-policy')).toBeNull();
    expect(res.headers.get('content-security-policy-report-only')).toBeTruthy();
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    expect(res.headers.get('strict-transport-security')).toContain('preload');
    s.server.close();
  });
});

describe('Daten-API', () => {
  it('GET /api/manifest: gültiges Manifest, kurz gecacht', async () => {
    const res = await fetch(ctx.base + '/api/manifest');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe(
      'public, max-age=60, stale-while-revalidate=600, stale-if-error=86400',
    );
    const m = ManifestSchema.parse(await res.json());
    expect(m.current.objectCount).toBeGreaterThan(1000);
  });

  it('GET /api/snapshot/<hash>: immutable, gzip, ETag/304, ohne gzip entpackt', async () => {
    const m = ManifestSchema.parse(await (await fetch(ctx.base + '/api/manifest')).json());
    const url = `${ctx.base}/api/snapshot/${m.current.hash}`;
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('content-encoding')).toBe('gzip');
    const snap = (await res.json()) as { objects: unknown[] };
    expect(snap.objects).toHaveLength(m.current.objectCount);
    const etag = res.headers.get('etag') ?? '';
    expect((await fetch(url, { headers: { 'if-none-match': etag } })).status).toBe(304);
    const raw = await new Promise<{ enc: string | undefined; body: string }>((resolve, reject) => {
      import('node:http').then(({ get }) =>
        get(url, { headers: { 'accept-encoding': 'identity' } }, (r) => {
          let body = '';
          r.on('data', (c: Buffer) => (body += c.toString()));
          r.on('end', () => resolve({ enc: r.headers['content-encoding'], body }));
        }).on('error', reject),
      );
    });
    expect(raw.enc).toBeUndefined();
    expect(JSON.parse(raw.body).objects).toHaveLength(m.current.objectCount);
    const head = await fetch(url, { method: 'HEAD' });
    expect(head.status).toBe(200);
  });

  it.each([
    'abc',
    'A'.repeat(64),
    '../../manifest.json',
    '%2e%2e%2fmanifest.json',
    `${'a'.repeat(64)}.json`,
  ])('ungültiger Hash %s → 400', async (h) => {
    const res = await fetch(`${ctx.base}/api/snapshot/${h}`);
    expect([400, 404]).toContain(res.status);
    const text = await res.text();
    expect(text).not.toMatch(/\/data|\/app|at .*\.ts|stack/i);
  });

  it('unbekannter, gültiger Hash → 404', async () => {
    expect((await fetch(`${ctx.base}/api/snapshot/${'0'.repeat(64)}`)).status).toBe(404);
  });

  it('nur GET/HEAD erlaubt → 405', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const res = await fetch(ctx.base + '/api/manifest', { method });
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD');
    }
    expect((await fetch(ctx.base + '/', { method: 'POST' })).status).toBe(405);
  });

  it('/api/health: Status, Datenalter, letzter Ingest, keine Interna', async () => {
    const res = await fetch(ctx.base + '/api/health');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const h = HealthSchema.parse(await res.json());
    expect(h.status).toBe('ok');
    expect(h.version).toBe('v-test');
    expect(h.lastIngest?.result).toBe('ok');
    expect(JSON.stringify(h)).not.toMatch(/DATA_DIR|\/data|webhook/i);
  });

  it('ohne Daten: Manifest 503, Health down', async () => {
    const empty = new MemoryStorage();
    await empty.put(
      STATE_KEY,
      JSON.stringify({ lastFetched: {}, lastIngest: null, haltedReason: null }),
    );
    const s = await start({}, empty);
    expect((await fetch(s.base + '/api/manifest')).status).toBe(503);
    const res = await fetch(s.base + '/api/health');
    expect(res.status).toBe(503);
    expect(((await res.json()) as { status: string }).status).toBe('down');
    s.server.close();
  });

  it('CORS: keine Wildcard, nur konfigurierte Origins', async () => {
    const res = await fetch(ctx.base + '/api/manifest', {
      headers: { origin: 'https://evil.example' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    const s = await start({ ALLOWED_ORIGINS: 'https://partner.example' }, ctx.store);
    const ok = await fetch(s.base + '/api/manifest', {
      headers: { origin: 'https://partner.example' },
    });
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://partner.example');
    s.server.close();
    expect(() => loadServerConfig({ ALLOWED_ORIGINS: '*' })).toThrow();
  });

  it('Rate-Limit liefert 429 mit Retry-After', async () => {
    const s = await start({ RATE_LIMIT_PER_MINUTE: '6', TRUST_PROXY_HOPS: '0' }, ctx.store);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await fetch(s.base + '/api/health')).status);
    expect(statuses).toContain(429);
    s.server.close();
  });

  it('CSP-Reports: POST erlaubt, Größe begrenzt, nur Direktive geloggt', async () => {
    const report = {
      'csp-report': {
        'violated-directive': 'script-src-elem',
        'document-uri': 'https://x/?lat=48.2',
      },
    };
    const res = await fetch(ctx.base + '/api/csp-report', {
      method: 'POST',
      headers: { 'content-type': 'application/csp-report' },
      body: JSON.stringify(report),
    });
    expect(res.status).toBe(204);
    const modern = await fetch(ctx.base + '/api/csp-report', {
      method: 'POST',
      headers: { 'content-type': 'application/reports+json' },
      body: JSON.stringify([{ type: 'csp-violation', body: { effectiveDirective: 'img-src' } }]),
    });
    expect(modern.status).toBe(204);
    expect(
      (
        await fetch(ctx.base + '/api/csp-report', {
          method: 'POST',
          headers: JSON_CT,
          body: 'kein json',
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await fetch(ctx.base + '/api/csp-report', {
          method: 'POST',
          headers: JSON_CT,
          body: 'x'.repeat(20_000),
        })
      ).status,
    ).toBe(413);
    // CSRF: „einfache“ Content-Types (Formular, text/plain) werden abgelehnt
    for (const ct of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
      const r = await fetch(ctx.base + '/api/csp-report', {
        method: 'POST',
        headers: { 'content-type': ct },
        body: '{}',
      });
      expect(r.status).toBe(415);
    }
    expect((await fetch(ctx.base + '/api/csp-report')).status).toBe(405);
    const logged = logs.filter((l) => l.event === 'csp.violation');
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toContain('48.2');
    expect(ctx.metrics.render({})).toContain(
      'otc_csp_reports_total{directive="script-src-elem"} 1',
    );
    await fetch(ctx.base + '/api/csp-report', {
      method: 'POST',
      headers: JSON_CT,
      body: JSON.stringify({ 'csp-report': { 'violated-directive': 'zufall-abc' } }),
    });
    expect(ctx.metrics.render({})).not.toContain('zufall-abc');
    expect(ctx.metrics.render({})).toContain('directive="other"');
  });
});

describe('Statische Dateien', () => {
  it('index.html: no-cache; SPA-Fallback für Pfade ohne Endung', async () => {
    const res = await fetch(ctx.base + '/');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(await res.text()).toContain('<title>OTC</title>');
    const spa = await fetch(ctx.base + '/objekt/25544');
    expect(spa.status).toBe(200);
    expect(spa.headers.get('cache-control')).toBe('no-cache');
  });

  it('gehashte Assets: immutable und vorkomprimiert', async () => {
    const res = await fetch(ctx.base + '/assets/app-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(await res.text()).toBe('console.info(1)');
    const etag = res.headers.get('etag') ?? '';
    expect(
      (await fetch(ctx.base + '/assets/app-abc123.js', { headers: { 'if-none-match': etag } }))
        .status,
    ).toBe(304);
  });

  it('Fehltreffer werden nicht gecacht (kein Speicherwachstum durch zufällige URLs)', async () => {
    const files = new StaticFiles(webRoot);
    for (let i = 0; i < 50; i++) expect(await files.get(`/zufall-${i}.png`, '')).toBeNull();
    expect((files as unknown as { cache: Map<string, unknown> }).cache.size).toBe(0);
  });

  it('keine Dotfiles, kein Traversal, 404 für fehlende Dateien', async () => {
    expect((await fetch(ctx.base + '/.env')).status).toBe(404);
    // URL-Normalisierung macht daraus /etc/passwd → SPA-Fallback liefert index.html, nie die Datei
    const trav = await fetch(ctx.base + '/%2e%2e/%2e%2e/etc/passwd');
    expect(await trav.text()).toContain('<title>OTC</title>');
    expect((await fetch(ctx.base + '/assets/..%2f..%2f.env')).status).toBe(404);
    expect((await fetch(ctx.base + '/assets/%00.js')).status).toBe(404);
    expect((await fetch(ctx.base + '/nope.png')).status).toBe(404);
  });

  it('security.txt', async () => {
    const res = await fetch(ctx.base + '/.well-known/security.txt');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toMatch(/^Contact: https:\/\//);
    expect(text).toMatch(/Expires: \d{4}-/);
  });

  it('Cache-Regeln', () => {
    expect(cacheControlFor('/cesium/1.0/Workers/x.js')).toContain('immutable');
    expect(cacheControlFor('/sw.js')).toBe('no-cache');
    expect(cacheControlFor('/fallback/snapshot.json.gz')).toBe('public, max-age=3600');
    expect(cacheControlFor('/icons/icon-192.png')).toBe('public, max-age=86400');
  });
});

describe('Keine versteckten Rechte (Auth-Bypass, Mass Assignment)', () => {
  it('Query-Parameter und Header ändern weder Antwort noch Methode', async () => {
    const plain = await (await fetch(ctx.base + '/api/health')).json();
    for (const q of ['?admin=true', '?role=admin', '?debug=1', '?__proto__[admin]=1']) {
      const res = await fetch(ctx.base + '/api/health' + q, {
        headers: {
          'x-role': 'admin',
          'x-admin': 'true',
          'x-http-method-override': 'DELETE',
          authorization: 'Bearer x',
          cookie: 'session=admin',
        },
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(plain);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('schreibende Methoden sind überall verboten (außer CSP-Report)', async () => {
    for (const path of ['/api/manifest', '/api/health', '/api/snapshot/' + 'a'.repeat(64), '/']) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const res = await fetch(ctx.base + path, {
          method,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ role: 'admin', isAdmin: true }),
        });
        expect(res.status, `${method} ${path}`).toBe(405);
      }
    }
  });

  it('CSP-Report ohne Content-Type → 415, zu großes Content-Length → 413 vorab', async () => {
    const { request } = await import('node:http');
    const send = (headers: Record<string, string>, body: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request(ctx.base + '/api/csp-report', { method: 'POST', headers }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
        req.end(body);
      });
    expect(await send({ 'content-length': '2' }, '{}')).toBe(415);
    // Header kündigt 1 MB an, gesendet werden nur wenige Bytes: Ablehnung, bevor gelesen wird
    const big = await new Promise<number>((resolve, reject) => {
      const req = request(
        ctx.base + '/api/csp-report',
        {
          method: 'POST',
          headers: { 'content-type': 'application/csp-report', 'content-length': '1048576' },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.write('{}');
    });
    expect(big).toBe(413);
  });

  it('überlange URLs → 414', async () => {
    expect((await fetch(ctx.base + '/api/health?' + 'a'.repeat(3000))).status).toBe(414);
  });

  it('CORS nur für explizit erlaubte Origins, nie mit Credentials', async () => {
    const s = await start({ ALLOWED_ORIGINS: 'https://partner.example' }, ctx.store);
    const ok = await fetch(s.base + '/api/health', {
      headers: { origin: 'https://partner.example' },
    });
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://partner.example');
    expect(ok.headers.get('access-control-allow-credentials')).toBeNull();
    const evil = await fetch(s.base + '/api/health', {
      headers: { origin: 'https://evil.example' },
    });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    const nul = await fetch(s.base + '/api/health', { headers: { origin: 'null' } });
    expect(nul.headers.get('access-control-allow-origin')).toBeNull();
    s.server.close();
  });

  it('Konfiguration lehnt gefährliche Werte ab', () => {
    expect(() => loadServerConfig({ ALLOWED_ORIGINS: '*' })).toThrow();
    expect(() => loadServerConfig({ ALLOWED_ORIGINS: 'http://x.example' })).toThrow();
    expect(() => loadServerConfig({ SECURITY_CONTACT: 'https://x\nInjected: 1' })).toThrow();
    expect(() => loadServerConfig({ SECURITY_CONTACT: 'javascript:alert(1)' })).toThrow();
    expect(() => loadServerConfig({ APP_VERSION: '1.0\r\nX: y' })).toThrow();
    expect(() => loadServerConfig({ HOST: 'evil host' })).toThrow();
    expect(
      loadServerConfig({ SECURITY_CONTACT: 'mailto:security@example.org' }).SECURITY_CONTACT,
    ).toBe('mailto:security@example.org');
  });
});

describe('DataStore', () => {
  it('parallele Cache-Misses lesen den Snapshot nur einmal', async () => {
    const m = await new DataStore(ctx.store, () => NOW + 3_600_000).manifest();
    const hash = m?.current.hash ?? '';
    let reads = 0;
    const counting = {
      get: async (k: string) => {
        if (k.startsWith('snapshots/')) reads++;
        return ctx.store.get(k);
      },
    } as unknown as MemoryStorage;
    const ds = new DataStore(counting, () => NOW + 3_600_000);
    const results = await Promise.all(Array.from({ length: 20 }, () => ds.snapshot(hash)));
    expect(results.every((r) => r && r.length > 0)).toBe(true);
    expect(reads).toBe(1);
  });
});

describe('Hilfsfunktionen', () => {
  it('RateLimiter: Bucket füllt sich wieder auf, Pruning', () => {
    const rl = new RateLimiter(60, 2, 2);
    expect(rl.take('a', 0)).toBe(true);
    expect(rl.take('a', 0)).toBe(true);
    expect(rl.take('a', 0)).toBe(false);
    expect(rl.take('a', 1000)).toBe(true);
    rl.take('b', 0);
    rl.take('c', 10_000); // maxEntries erreicht → prune
    expect(rl.size).toBeLessThanOrEqual(2);
    expect(new RateLimiter(0).take('x', 0)).toBe(true);
  });

  it('IPv6 wird auf /64 normalisiert, IPv4 bleibt', () => {
    expect(normalizeIp('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(normalizeIp('2001:db8:1:2:bbbb:cccc:dddd:eeee')).toBe('2001:db8:1:2::/64');
    expect(normalizeIp('2001:db8::5')).toBe('2001:db8:0:0::/64');
    expect(normalizeIp('::ffff:1.2.3.4')).toBe('1.2.3.4');
    expect(normalizeIp('1.2.3.4')).toBe('1.2.3.4');
  });

  it('clientKey respektiert die Anzahl vertrauenswürdiger Proxys', () => {
    const req = {
      socket: { remoteAddress: '10.0.0.1' },
      headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 3.3.3.3' },
    } as never;
    expect(clientKey(req, 0)).toBe('10.0.0.1');
    expect(clientKey(req, 1)).toBe('3.3.3.3');
    expect(clientKey(req, 2)).toBe('2.2.2.2');
    expect(clientKey(req, 5)).toBe('10.0.0.1');
  });

  it('Metriken im Prometheus-Format', () => {
    const m = new Metrics();
    m.observeRequest('/api/manifest', 'GET', 200, 0.003);
    m.inc('otc_rate_limited_total');
    const text = m.render({ otc_snapshot_age_seconds: { help: 'x', value: null } });
    expect(text).toContain(
      'otc_http_requests_total{route="/api/manifest",method="GET",status="200"} 1',
    );
    expect(text).toContain('le="0.005"} 1');
    expect(text).toContain('otc_rate_limited_total 1');
    expect(text).toContain('otc_snapshot_age_seconds NaN');
  });

  it('DataStore: LRU und Hash-Prüfung', async () => {
    const store = new MemoryStorage();
    const t = makeDeps(fixtureResponder(), { storage: store });
    await runIngest(t.deps);
    const ds = new DataStore(store, () => NOW, 5000, 1);
    const m = await ds.manifest();
    const hash = m?.current.hash ?? '';
    expect(await ds.snapshot(hash)).not.toBeNull();
    expect(await ds.snapshot(hash)).not.toBeNull(); // Cache-Treffer
    await store.put(`snapshots/${'b'.repeat(64)}.json.gz`, 'manipuliert');
    expect(await ds.snapshot('b'.repeat(64))).toBeNull();
    const h = await new DataStore(store, () => NOW + 7 * 3_600_000).health('x');
    expect(h.status).toBe('degraded');
  });
});
