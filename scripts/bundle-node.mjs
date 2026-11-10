#!/usr/bin/env node
/** Bündelt einen Node-Einstiegspunkt inkl. aller Abhängigkeiten in eine einzelne ESM-Datei. */
import { build } from 'esbuild';

const [entry, outfile] = process.argv.slice(2);
if (!entry || !outfile) {
  console.error('Verwendung: bundle-node.mjs <entry.ts> <out.js>');
  process.exit(2);
}
await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: 'linked',
  legalComments: 'linked',
  minify: true,
  keepNames: true,
  logLevel: 'warning',
  // satellite.js lädt sein optionales WASM-Modul nur bei expliziter Nutzung
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
});
