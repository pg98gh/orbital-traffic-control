#!/usr/bin/env node
/**
 * Bundle-Budgets (FRONTEND.md):
 * - Initiales JS ohne Cesium (Einstiegs-Chunk + statische Imports) ≤ 150 KB gzip
 * - Cesium-Chunk: Regression > 5 % gegenüber size-baseline.json blockiert
 * - Snapshot-Budget ≤ 5 MB wird im Ingest-Log/Manifest überwacht (bytes)
 * `--update` schreibt die aktuelle Cesium-Größe als neue Baseline.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const dist = 'apps/web/dist';
const baselineFile = 'apps/web/size-baseline.json';
const manifest = JSON.parse(readFileSync(join(dist, '.vite', 'manifest.json'), 'utf8'));
const gz = (file) => gzipSync(readFileSync(join(dist, file)), { level: 9 }).length;

const initial = new Set();
const visit = (key) => {
  const c = manifest[key];
  if (!c || initial.has(c.file)) return;
  initial.add(c.file);
  for (const css of c.css ?? []) initial.add(css);
  for (const imp of c.imports ?? []) visit(imp);
};
visit('index.html');
const initialBytes = [...initial].reduce((a, f) => a + gz(f), 0);

const cesiumChunk = Object.values(manifest).find((c) => c.src?.includes('render/globe3d.ts'));
if (!cesiumChunk) throw new Error('Cesium-Chunk nicht gefunden');
const cesiumBytes = gz(cesiumChunk.file) + (cesiumChunk.css ?? []).reduce((a, f) => a + gz(f), 0);

const kb = (b) => `${(b / 1024).toFixed(1)} KB`;
let ok = true;
console.log(`Initiales JS/CSS (gzip): ${kb(initialBytes)} / Budget 150 KB`);
if (initialBytes > 150 * 1024) ok = false;

if (process.argv.includes('--update') || !existsSync(baselineFile)) {
  writeFileSync(baselineFile, `${JSON.stringify({ cesiumGzipBytes: cesiumBytes }, null, 2)}\n`);
  console.log(`Cesium-Chunk (gzip): ${kb(cesiumBytes)} → Baseline geschrieben`);
} else {
  const base = JSON.parse(readFileSync(baselineFile, 'utf8')).cesiumGzipBytes;
  const delta = (cesiumBytes - base) / base;
  console.log(
    `Cesium-Chunk (gzip): ${kb(cesiumBytes)} (Baseline ${kb(base)}, ${(delta * 100).toFixed(1)} %)`,
  );
  if (delta > 0.05) ok = false;
}
if (!ok) {
  console.error('Budget überschritten');
  process.exit(1);
}
