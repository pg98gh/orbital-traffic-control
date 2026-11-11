#!/usr/bin/env node
/**
 * Startet eine vollständige lokale Umgebung für E2E-Tests (nur Fixtures, kein echtes Netzwerk):
 * synthetische Fixtures → zwei Ingest-Läufe (damit `previous` existiert) → Server mit apps/web/dist.
 * Voraussetzung: `pnpm build`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const port = process.env.E2E_PORT ?? '4310';
const dir = mkdtempSync(join(tmpdir(), 'otc-e2e-'));
const store = join(dir, 'store');

function ingest(epoch) {
  const fixtures = join(dir, `fixtures-${epoch}`);
  const iso = new Date(Date.now() - epoch * 3_600_000).toISOString().replace('Z', '');
  spawnSync(
    process.execPath,
    [join(root, 'scripts/make-fixtures.mjs'), '--out', fixtures, '--epoch', iso],
    { stdio: 'inherit' },
  );
  const r = spawnSync(process.execPath, [join(root, 'apps/ingest/dist/cli.js')], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env,
      DATA_DIR: store,
      SOURCE_FIXTURE_DIR: fixtures,
      MIN_INTERVAL_MINUTES: '0',
      ENVIRONMENT: 'e2e',
    },
  });
  if (r.status !== 0) throw new Error(`Ingest fehlgeschlagen (${r.status})`);
}
ingest(3);
ingest(1);

const server = spawn(process.execPath, [join(root, 'apps/server/dist/main.js')], {
  stdio: 'inherit',
  env: {
    ...process.env,
    DATA_DIR: store,
    WEB_ROOT: join(root, 'apps/web/dist'),
    PORT: port,
    METRICS_PORT: String(Number(port) + 1),
    HOST: '127.0.0.1',
    APP_VERSION: 'e2e',
    ENVIRONMENT: 'e2e',
    RATE_LIMIT_PER_MINUTE: '0',
    TRUST_PROXY_HOPS: '0',
    // Test läuft über http://127.0.0.1 – WebKit würde sonst alle Subressourcen auf https hochstufen
    CSP_UPGRADE_INSECURE_REQUESTS: 'false',
  },
});
const stop = () => {
  server.kill('SIGTERM');
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
server.on('exit', (code) => process.exit(code ?? 1));
