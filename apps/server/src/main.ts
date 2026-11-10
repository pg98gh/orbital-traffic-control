import { createServer } from 'node:http';
import { FsStorage } from '@otc/ingest';
import { createApp } from './app.js';
import { loadServerConfig } from './config.js';
import { DataStore } from './data.js';
import { Metrics } from './metrics.js';
import { StaticFiles } from './static.js';

function log(
  level: 'info' | 'warn' | 'error',
  event: string,
  fields: Record<string, unknown> = {},
) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields });
  (level === 'info' ? process.stdout : process.stderr).write(`${line}\n`);
}

const config = loadServerConfig(process.env);
const data = new DataStore(new FsStorage(config.DATA_DIR));
const metrics = new Metrics();
const files = new StaticFiles(config.WEB_ROOT);
const app = createApp({ config, data, files, metrics, log });

const server = createServer((req, res) => void app(req, res));
server.requestTimeout = 30_000;
server.headersTimeout = 10_000;
server.keepAliveTimeout = 5_000;
server.maxHeadersCount = 50;

let shuttingDown = false;

/** Interner Port: Probes und Metriken, nicht über den Ingress erreichbar. */
const internal = createServer((req, res) => {
  void (async () => {
    const path = (req.url ?? '/').split('?')[0];
    res.setHeader('Cache-Control', 'no-store');
    if (path === '/healthz') {
      res.statusCode = 200;
      res.end('ok');
    } else if (path === '/readyz') {
      try {
        await data.manifest();
        res.statusCode = shuttingDown ? 503 : 200;
        res.end(shuttingDown ? 'shutting down' : 'ready');
      } catch {
        res.statusCode = 503;
        res.end('storage unreadable');
      }
    } else if (path === '/metrics') {
      const [m, s] = await Promise.all([
        data.manifest().catch(() => null),
        data.state().catch(() => null),
      ]);
      const ageSec = m ? (Date.now() - Date.parse(m.current.createdAt)) / 1000 : null;
      res.setHeader('Content-Type', 'text/plain; version=0.0.4');
      res.end(
        metrics.render({
          otc_snapshot_age_seconds: { help: 'Alter des aktuellen Snapshots', value: ageSec },
          otc_snapshot_objects: {
            help: 'Objekte im aktuellen Snapshot',
            value: m?.current.objectCount ?? null,
          },
          otc_last_ingest_ok: {
            help: '1 wenn der letzte Ingest-Lauf erfolgreich war',
            value: s?.lastIngest ? (s.lastIngest.result === 'failed' ? 0 : 1) : null,
          },
          otc_last_ingest_timestamp_seconds: {
            help: 'Zeitpunkt des letzten Ingest-Laufs',
            value: s?.lastIngest ? Date.parse(s.lastIngest.at) / 1000 : null,
          },
          otc_ingest_halted: {
            help: '1 wenn der Ingest angehalten ist (RB-1)',
            value: s?.haltedReason ? 1 : 0,
          },
          otc_build_info: { help: `Version ${config.APP_VERSION}`, value: 1 },
        }),
      );
    } else {
      res.statusCode = 404;
      res.end();
    }
  })();
});

server.listen(config.PORT, config.HOST, () =>
  log('info', 'server.started', { port: config.PORT, version: config.APP_VERSION }),
);
internal.listen(config.METRICS_PORT, config.HOST);

function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('info', 'server.shutdown', { signal });
  // Kurz warten, damit der Endpunkt aus dem Service entfernt wird, dann sauber schließen
  setTimeout(() => {
    server.close(() => {
      internal.close();
      process.exit(0);
    });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 10_000).unref();
  }, 3_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
