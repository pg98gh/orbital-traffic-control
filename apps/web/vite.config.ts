import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const cesiumVersion = (
  JSON.parse(
    readFileSync(new URL('./node_modules/@cesium/engine/package.json', import.meta.url), 'utf8'),
  ) as { version: string }
).version;
const appVersion = process.env.APP_VERSION ?? 'dev';

/** Vites Standardliste plus projektspezifische Geheimnis-Dateien (Reihenfolge egal, Globs relativ). */
const FS_DENY = [
  '.env',
  '.env.*',
  '*.{crt,pem,key,p12}',
  '**/.git/**',
  '**/.dev.vars',
  '**/.npmrc',
  '**/.claude/settings.local.json',
  '**/*kubeconfig*',
  '**/*.tfvars',
  '**/terraform.tfstate*',
  '**/id_rsa*',
  '**/id_ed25519*',
];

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
  // Dev-/Preview-Server nur lokal (ADR-015): kein Bind an alle Interfaces, Host-Prüfung gegen
  // DNS-Rebinding (Vite-Standard), CORS nur localhost, Geheimnis-Dateien nie auslieferbar
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    cors: false,
    proxy: { '/api': 'http://localhost:8080' },
    fs: {
      strict: true,
      deny: FS_DENY,
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    cors: false,
    proxy: { '/api': 'http://localhost:8080' },
  },
});
