#!/usr/bin/env node
/**
 * Nach dem Vite-Build:
 * 1. Service Worker (src/sw/sw.ts) mit Precache-Liste bündeln → dist/sw.js
 * 2. Lizenztexte der Laufzeit-Abhängigkeiten → dist/licenses.txt
 * 3. Textdateien vorkomprimieren (.br, .gz) für den Server
 */
import { build } from 'esbuild';
import {
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const dist = join(root, 'dist');
const manifest = JSON.parse(readFileSync(join(dist, '.vite', 'manifest.json'), 'utf8'));

// 1) Precache: App-Shell = index.html + Einstiegs-Chunk mit statischen Imports + CSS (ohne Cesium)
const precache = new Set([
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
]);
const visit = (key) => {
  const c = manifest[key];
  if (!c) return;
  precache.add(`/${c.file}`);
  for (const css of c.css ?? []) precache.add(`/${css}`);
  for (const imp of c.imports ?? []) visit(imp);
};
visit('index.html');
const version = process.env.APP_VERSION ?? String(Date.now());
await build({
  entryPoints: [join(root, 'src', 'sw', 'sw.ts')],
  outfile: join(dist, 'sw.js'),
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: true,
  define: { __PRECACHE__: JSON.stringify([...precache]), __VERSION__: JSON.stringify(version) },
});

// 2) Lizenzen der gebündelten Laufzeit-Abhängigkeiten
const nm = join(root, 'node_modules');
const seen = new Set();
const out = [];
const collect = (linkDir) => {
  const pkgDir = realpathSync(linkDir);
  const pj = join(pkgDir, 'package.json');
  if (!existsSync(pj)) return;
  const pkg = JSON.parse(readFileSync(pj, 'utf8'));
  const id = `${pkg.name}@${pkg.version}`;
  if (seen.has(id)) return;
  seen.add(id);
  const lic = readdirSync(pkgDir).find((f) => /^(licen[cs]e|copying)/i.test(f));
  out.push(
    `== ${id} (${pkg.license ?? 'unbekannt'}) ==\n${lic ? readFileSync(join(pkgDir, lic), 'utf8').trim() : 'Lizenzdatei fehlt im Paket.'}\n`,
  );
  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    const parent = pkgDir.slice(0, pkgDir.lastIndexOf('/node_modules/') + '/node_modules/'.length);
    for (const base of [join(pkgDir, 'node_modules'), parent, nm]) {
      const candidate = join(base, dep);
      if (existsSync(join(candidate, 'package.json'))) {
        collect(candidate);
        break;
      }
    }
  }
};
for (const dep of ['@cesium/engine', 'satellite.js', 'zod']) {
  const p = [
    join(nm, dep),
    join(root, '..', '..', 'packages', 'orbit-core', 'node_modules', dep),
  ].find((x) => existsSync(x));
  if (p) collect(p);
}
writeFileSync(
  join(dist, 'licenses.txt'),
  `Drittanbieter-Lizenzen / Third-party licenses\n\n${out.join('\n')}`,
);

// 3) Vorkomprimieren
const COMPRESSIBLE = /\.(html|js|mjs|css|json|svg|webmanifest|xml|txt|wasm|map)$/;
let count = 0;
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) walk(p);
    else if (COMPRESSIBLE.test(name) && s.size > 1024 && !relative(dist, p).startsWith('.vite')) {
      const data = readFileSync(p);
      writeFileSync(`${p}.gz`, gzipSync(data, { level: 9 }));
      writeFileSync(
        `${p}.br`,
        brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }),
      );
      count++;
    }
  }
};
walk(dist);
console.log(
  `postbuild: sw.js (${precache.size} Precache-Einträge), licenses.txt (${seen.size} Pakete), ${count} Dateien vorkomprimiert`,
);
