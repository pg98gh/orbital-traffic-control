import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { HASH_PATTERN } from '@otc/schema';
import type { ServerConfig } from './config.js';
import type { DataStore } from './data.js';
import { negotiateEncoding } from './encoding.js';
import { CACHE, applyHeaders, securityHeaders } from './headers.js';
import type { Metrics } from './metrics.js';
import { RateLimiter, clientKey } from './ratelimit.js';
import type { StaticFiles } from './static.js';

export interface AppDeps {
  config: ServerConfig;
  data: DataStore;
  files: StaticFiles;
  metrics: Metrics;
  log: (level: 'info' | 'warn' | 'error', event: string, fields?: Record<string, unknown>) => void;
  now?: () => number;
}

const MAX_CSP_REPORT_BYTES = 16 * 1024;
/** Längere URLs gibt es in der App nicht; schützt Router, Logs und Metriken. */
export const MAX_URL_LENGTH = 2048;
/**
 * Content-Types, die Browser für CSP-Reports verwenden. „Einfache“ Typen (text/plain, Formulare)
 * werden abgelehnt, damit fremde Seiten den Endpunkt nicht per CSRF-Formular befüllen können.
 */
const CSP_REPORT_TYPES = new Set([
  'application/csp-report',
  'application/reports+json',
  'application/json',
]);
const SNAPSHOT_ROUTE = /^\/api\/snapshot\/([^/]+)$/;
/** Feste Liste, damit Angreifer keine beliebigen Metrik-Labels erzeugen können */
const CSP_DIRECTIVES = new Set([
  'default-src',
  'script-src',
  'script-src-elem',
  'require-trusted-types-for',
  'trusted-types',
  'script-src-attr',
  'style-src',
  'style-src-elem',
  'style-src-attr',
  'img-src',
  'font-src',
  'connect-src',
  'worker-src',
  'object-src',
  'base-uri',
  'frame-ancestors',
  'form-action',
  'frame-src',
  'child-src',
  'media-src',
  'manifest-src',
]);

type Handled = { status: number; route: string };

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  cacheControl: string,
  head: boolean,
): void {
  const payload = Buffer.from(JSON.stringify(body));
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Content-Length', payload.length);
  res.end(head ? undefined : payload);
}

function sendError(res: ServerResponse, status: number, message: string, head = false): void {
  sendJson(res, status, { error: message }, CACHE.noStore, head);
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * HTTP-Handler für Web-App und Daten-API. Nur GET/HEAD (Ausnahme: CSP-Report-Endpunkt, POST).
 * Fehlerantworten enthalten keine Stacktraces oder internen Pfade.
 */
export function createApp(deps: AppDeps) {
  const { config, data, files, metrics } = deps;
  const now = deps.now ?? Date.now;
  const limiter = new RateLimiter(config.RATE_LIMIT_PER_MINUTE);
  const baseHeaders = securityHeaders(config);
  const allowedOrigins = new Set(config.ALLOWED_ORIGINS);
  let cspLogBudget = { windowStart: 0, count: 0 };
  // Vergleich über SHA-256 in konstanter Zeit (gleiche Länge, kein Timing-Leck über die Tokenlänge)
  const digest = (v: string) => createHash('sha256').update(v).digest();
  const originTokens = [config.ORIGIN_VERIFY_TOKEN, config.ORIGIN_VERIFY_TOKEN_NEXT]
    .filter((t): t is string => !!t)
    .map(digest);
  const originOk = (req: IncomingMessage): boolean => {
    if (originTokens.length === 0) return true;
    const got = req.headers['x-origin-verify'];
    if (typeof got !== 'string') return false;
    const d = digest(got);
    // beide Vergleiche immer ausführen (kein Timing-Unterschied, welches Token passt)
    return originTokens.map((t) => timingSafeEqual(d, t)).includes(true);
  };

  async function handleApi(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
  ): Promise<Handled> {
    const method = req.method ?? 'GET';
    const head = method === 'HEAD';
    const origin = req.headers.origin;
    res.setHeader('Vary', 'Origin, Accept-Encoding');
    if (origin && allowedOrigins.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);

    if (!limiter.take(clientKey(req, config.TRUST_PROXY_HOPS), now())) {
      metrics.inc('otc_rate_limited_total');
      res.setHeader('Retry-After', '10');
      sendError(res, 429, 'Zu viele Anfragen', head);
      return { status: 429, route: '/api/*' };
    }

    if (path === '/api/csp-report') {
      if (method !== 'POST') {
        res.setHeader('Allow', 'POST');
        sendError(res, 405, 'Methode nicht erlaubt');
        return { status: 405, route: path };
      }
      const type = String(req.headers['content-type'] ?? '')
        .split(';')[0]
        ?.trim()
        .toLowerCase();
      if (!type || !CSP_REPORT_TYPES.has(type)) {
        req.resume();
        sendError(res, 415, 'Nicht unterstützter Content-Type');
        return { status: 415, route: path };
      }
      const declared = Number(req.headers['content-length'] ?? 0);
      if (declared > MAX_CSP_REPORT_BYTES) {
        req.resume();
        res.setHeader('Connection', 'close');
        sendError(res, 413, 'Zu groß');
        return { status: 413, route: path };
      }
      const body = await readBody(req, MAX_CSP_REPORT_BYTES);
      if (!body) {
        sendError(res, 413, 'Zu groß');
        return { status: 413, route: path };
      }
      let directive = 'unknown';
      try {
        const parsed = JSON.parse(body.toString('utf8')) as unknown;
        const first = Array.isArray(parsed)
          ? (parsed[0] as Record<string, unknown>)?.body
          : (parsed as Record<string, unknown>)['csp-report'];
        const d =
          (first as Record<string, unknown> | undefined)?.['effectiveDirective'] ??
          (first as Record<string, unknown> | undefined)?.['effective-directive'] ??
          (first as Record<string, unknown> | undefined)?.['violated-directive'];
        const name = typeof d === 'string' ? (d.split(' ')[0] ?? '') : '';
        directive = name && CSP_DIRECTIVES.has(name) ? name : 'other';
      } catch {
        /* ungültige Reports nur zählen */
      }
      metrics.inc('otc_csp_reports_total', `directive="${directive}"`);
      // Log-Sampling: max. 20 pro Minute, ohne IP/User-Agent/Dokument-URL
      const t = now();
      if (t - cspLogBudget.windowStart > 60_000) cspLogBudget = { windowStart: t, count: 0 };
      if (cspLogBudget.count++ < 20) deps.log('warn', 'csp.violation', { directive });
      res.statusCode = 204;
      res.setHeader('Cache-Control', CACHE.noStore);
      res.end();
      return { status: 204, route: path };
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendError(res, 405, 'Methode nicht erlaubt');
      return { status: 405, route: '/api/*' };
    }

    if (path === '/api/manifest') {
      const m = await data.manifest();
      if (!m) {
        sendError(res, 503, 'Noch kein Snapshot verfügbar', head);
        return { status: 503, route: path };
      }
      sendJson(res, 200, m, CACHE.manifest, head);
      return { status: 200, route: path };
    }

    if (path === '/api/health') {
      const h = await data.health(config.APP_VERSION);
      sendJson(res, h.status === 'down' ? 503 : 200, h, CACHE.noStore, head);
      return { status: h.status === 'down' ? 503 : 200, route: path };
    }

    const snap = SNAPSHOT_ROUTE.exec(path);
    if (snap) {
      const hash = snap[1] ?? '';
      if (!HASH_PATTERN.test(hash)) {
        sendError(res, 400, 'Ungültiger Hash', head);
        return { status: 400, route: '/api/snapshot/:hash' };
      }
      const etag = `"${hash}"`;
      if (req.headers['if-none-match'] === etag) {
        res.statusCode = 304;
        res.setHeader('ETag', etag);
        res.setHeader('Cache-Control', CACHE.immutable);
        res.end();
        return { status: 304, route: '/api/snapshot/:hash' };
      }
      const bytes = await data.snapshot(hash);
      if (!bytes) {
        sendError(res, 404, 'Snapshot nicht gefunden', head);
        return { status: 404, route: '/api/snapshot/:hash' };
      }
      const br = data.brotliIfReady(hash);
      const encoding = negotiateEncoding(
        req.headers['accept-encoding'],
        br ? ['br', 'gzip'] : ['gzip'],
      );
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', CACHE.immutable);
      res.setHeader('ETag', etag);
      if (encoding === 'identity') {
        // Selten (Clients ohne gzip): gestreamt entpacken statt den ganzen JSON-Text im Speicher zu halten
        if (head) {
          res.end();
        } else {
          await pipeline(Readable.from([bytes]), createGunzip(), res);
        }
        return { status: 200, route: '/api/snapshot/:hash' };
      }
      const body = encoding === 'br' ? br! : bytes;
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Content-Length', body.length);
      res.end(head ? undefined : body);
      return { status: 200, route: '/api/snapshot/:hash' };
    }

    sendError(res, 404, 'Nicht gefunden', head);
    return { status: 404, route: '/api/*' };
  }

  async function handleStatic(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
  ): Promise<Handled> {
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendError(res, 405, 'Methode nicht erlaubt');
      return { status: 405, route: 'static' };
    }
    const head = method === 'HEAD';
    if (path === '/.well-known/security.txt') {
      const expires = new Date(now() + 180 * 86_400_000).toISOString();
      const body = `Contact: ${config.SECURITY_CONTACT}\nExpires: ${expires}\nPreferred-Languages: de, en\n`;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', CACHE.day);
      res.end(head ? undefined : body);
      return { status: 200, route: 'security.txt' };
    }
    const accept = String(req.headers['accept-encoding'] ?? '');
    let target = path === '/' ? '/index.html' : path;
    let file = await files.get(target, accept);
    // SPA: Navigationsanfragen ohne Dateiendung → index.html
    if (!file && !/\.[a-z0-9]+$/i.test(target)) {
      target = '/index.html';
      file = await files.get(target, accept);
    }
    if (!file) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', CACHE.noStore);
      res.end(head ? undefined : 'Nicht gefunden');
      return { status: 404, route: 'static' };
    }
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('ETag', file.etag);
    res.setHeader('Cache-Control', target === '/index.html' ? CACHE.html : file.cacheControl);
    if (req.headers['if-none-match'] === file.etag) {
      res.statusCode = 304;
      res.end();
      return { status: 304, route: 'static' };
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', file.type);
    if (file.encoding) res.setHeader('Content-Encoding', file.encoding);
    res.setHeader('Content-Length', file.body.length);
    res.end(head ? undefined : file.body);
    return { status: 200, route: 'static' };
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const start = process.hrtime.bigint();
    applyHeaders(res, baseHeaders);
    let path: string;
    if ((req.url ?? '').length > MAX_URL_LENGTH) {
      sendError(res, 414, 'URL zu lang');
      metrics.observeRequest('invalid', req.method ?? 'GET', 414, 0);
      return;
    }
    if (!originOk(req)) {
      req.resume();
      sendError(res, 403, 'Verboten');
      metrics.observeRequest('origin', req.method ?? 'GET', 403, 0);
      return;
    }
    try {
      // Query-Strings werden nirgends ausgewertet: kein ?admin=true, ?debug=1 o. Ä. (SECURITY.md)
      path = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      sendError(res, 400, 'Ungültige Anfrage');
      return;
    }
    let result: Handled;
    try {
      result = path.startsWith('/api/')
        ? await handleApi(req, res, path)
        : await handleStatic(req, res, path);
    } catch (err) {
      deps.log('error', 'http.unhandled', { error: (err as Error).message });
      if (!res.headersSent) sendError(res, 500, 'Interner Fehler');
      else res.destroy();
      result = { status: 500, route: path.startsWith('/api/') ? '/api/*' : 'static' };
    }
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    metrics.observeRequest(result.route, req.method ?? 'GET', result.status, seconds);
    if (config.ACCESS_LOG || result.status >= 500) {
      // Nur Route-Vorlage, nie Query-String, IP oder User-Agent
      deps.log(result.status >= 500 ? 'error' : 'info', 'http.request', {
        route: result.route,
        method: req.method,
        status: result.status,
        durationMs: Math.round(seconds * 1000),
      });
    }
  };
}
