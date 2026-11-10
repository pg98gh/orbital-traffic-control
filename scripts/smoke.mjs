#!/usr/bin/env node
/**
 * Smoke-Test gegen eine Umgebung (DEPLOYMENT.md): /, /api/health, /api/manifest,
 * Snapshot-Hash, Security-Header. Exit 1 bei Fehler.
 *   node scripts/smoke.mjs https://staging.example.org
 */
import { createHash } from 'node:crypto';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { gunzipSync } from 'node:zlib';

function rawGet(url) {
  const get = url.startsWith('https:') ? httpsGet : httpGet;
  return new Promise((resolve, reject) => {
    const req = get(url, { headers: { 'accept-encoding': 'gzip' }, timeout: 30_000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }),
      );
    });
    req.on('timeout', () => req.destroy(new Error('Timeout')));
    req.on('error', reject);
  });
}

const base = (process.argv[2] ?? '').replace(/\/$/, '');
if (!/^https?:\/\//.test(base)) {
  console.error('Verwendung: smoke.mjs <https://host>');
  process.exit(2);
}
const REQUIRED = [
  'content-security-policy',
  'strict-transport-security',
  'x-content-type-options',
  'referrer-policy',
  'permissions-policy',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
];
const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

async function get(path, attempts = 5) {
  for (let i = 1; ; i++) {
    try {
      return await fetch(base + path, { signal: AbortSignal.timeout(20_000) });
    } catch (err) {
      if (i >= attempts) throw err;
      await new Promise((r) => setTimeout(r, 3000 * i));
    }
  }
}

const home = await get('/');
check(home.status === 200, `/ → ${home.status}`);
check((await home.text()).includes('<div id="app">'), '/ liefert keine App-Shell');
for (const h of REQUIRED) check(home.headers.get(h), `/ ohne Header ${h}`);

const health = await get('/api/health');
const hj = await health.json().catch(() => ({}));
check(['ok', 'degraded'].includes(hj.status), `/api/health status=${hj.status}`);
for (const h of REQUIRED) check(health.headers.get(h), `/api/health ohne Header ${h}`);

const man = await get('/api/manifest');
check(man.status === 200, `/api/manifest → ${man.status}`);
const mj = await man.json().catch(() => null);
if (mj?.current?.hash) {
  // Rohbytes (gzip) holen, ohne automatische Dekompression, und Hash prüfen
  const raw = await rawGet(`${base}/api/snapshot/${mj.current.hash}`);
  check(raw.status === 200, `Snapshot → ${raw.status}`);
  check(raw.headers['content-encoding'] === 'gzip', 'Snapshot nicht gzip-kodiert');
  check(
    createHash('sha256').update(raw.body).digest('hex') === mj.current.hash,
    'Snapshot-Hash stimmt nicht',
  );
  const json = JSON.parse(gunzipSync(raw.body).toString('utf8'));
  check(
    json.objects?.length === mj.current.objectCount,
    'Snapshot-Objektanzahl passt nicht zum Manifest',
  );
} else {
  failures.push('Manifest ohne current.hash');
}

if (failures.length) {
  console.error(`Smoke-Test FEHLGESCHLAGEN (${base}):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(
  `Smoke-Test ok (${base}): status=${hj.status}, version=${hj.version}, objects=${mj.current.objectCount}`,
);
