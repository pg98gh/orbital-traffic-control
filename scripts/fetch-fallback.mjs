#!/usr/bin/env node
/**
 * Lädt den aktuellen Production-Snapshot als Fallback für den Build (ARCHITECTURE.md, Stufe 4).
 * Prüft Hash und Schema-Version. Nur echte Daten – niemals Fixtures als Fallback ausliefern.
 *   node scripts/fetch-fallback.mjs https://otc.example.org fallback/snapshot.json.gz
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { get } from 'node:https';
import { gunzipSync } from 'node:zlib';

const [base, out] = process.argv.slice(2);
if (!base?.startsWith('https://') || !out) {
  console.error('Verwendung: fetch-fallback.mjs <https://host> <ziel.json.gz>');
  process.exit(2);
}
const raw = (url) =>
  new Promise((resolve, reject) => {
    get(url, { headers: { 'accept-encoding': 'gzip' }, timeout: 60_000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () =>
        res.statusCode === 200
          ? resolve(Buffer.concat(chunks))
          : reject(new Error(`${url}: ${res.statusCode}`)),
      );
    }).on('error', reject);
  });
const manifest = JSON.parse((await raw(`${base}/api/manifest`)).toString('utf8'));
const hash = manifest?.current?.hash;
if (!/^[a-f0-9]{64}$/.test(hash ?? '')) throw new Error('Ungültiges Manifest');
const body = await raw(`${base}/api/snapshot/${hash}`);
const digest = createHash('sha256').update(body).digest();
if (!timingSafeEqual(digest, Buffer.from(hash, 'hex'))) throw new Error('Hash stimmt nicht');
const snap = JSON.parse(gunzipSync(body).toString('utf8'));
if (snap.schemaVersion !== 1 || !Array.isArray(snap.objects))
  throw new Error('Unerwartetes Snapshot-Format');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, body);
console.log(
  `Fallback-Snapshot ${hash.slice(0, 12)}… (${snap.objects.length} Objekte, ${snap.createdAt}) → ${out}`,
);
