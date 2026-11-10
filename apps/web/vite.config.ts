import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const cesiumVersion = (
  JSON.parse(
    readFileSync(new URL('./node_modules/@cesium/engine/package.json', import.meta.url), 'utf8'),
  ) as { version: string }
).version;
const appVersion = process.env.APP_VERSION ?? 'dev';

export default defineConfig({
  define: {
    __CESIUM_VERSION__: JSON.stringify(cesiumVersion),
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    manifest: true,
    sourcemap: true,
    assetsInlineLimit: 0, // keine data:-URLs für Skripte/Styles (CSP)
    modulePreload: { polyfill: false }, // kein Inline-Polyfill (CSP)
    chunkSizeWarningLimit: 6000,
  },
  worker: { format: 'es' },
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://localhost:8080' },
  },
  preview: { port: 4173, proxy: { '/api': 'http://localhost:8080' } },
});
