import type { ServerResponse } from 'node:http';
import type { ServerConfig } from './config.js';

/**
 * Content Security Policy laut docs/SECURITY.md. Abweichungen nur mit Eintrag unter „Ausnahmen“.
 * `report-uri` ergänzt `report-to` für Browser ohne Reporting-API (Firefox); siehe Ausnahme A-2.
 */
export function contentSecurityPolicy(upgradeInsecureRequests = true): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
    // DOM-XSS-Sinks nur mit Trusted Types (Default-Policy in apps/web/src/trusted-types.ts, ADR-015)
    "require-trusted-types-for 'script'",
    'trusted-types default dompurify',
    ...(upgradeInsecureRequests ? ['upgrade-insecure-requests'] : []),
    'report-uri /api/csp-report',
    'report-to csp-endpoint',
  ].join('; ');
}

export function securityHeaders(config: ServerConfig): Record<string, string> {
  const h: Record<string, string> = {
    [config.CSP_REPORT_ONLY ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy']:
      contentSecurityPolicy(config.CSP_UPGRADE_INSECURE_REQUESTS),
    'Reporting-Endpoints': 'csp-endpoint="/api/csp-report"',
    'Strict-Transport-Security': `max-age=63072000; includeSubDomains${config.HSTS_PRELOAD ? '; preload' : ''}`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    // Standort nur auf Knopfdruck für die eigene Origin; alle von der App ungenutzten Gerätefunktionen gesperrt
    'Permissions-Policy': [
      'geolocation=(self)',
      ...[
        'camera',
        'microphone',
        'payment',
        'usb',
        'accelerometer',
        'gyroscope',
        'magnetometer',
        'bluetooth',
        'serial',
        'hid',
        'midi',
        'display-capture',
        'xr-spatial-tracking',
        'publickey-credentials-get',
        'browsing-topics',
        'fullscreen',
        'screen-wake-lock',
        'idle-detection',
        'local-fonts',
        'window-management',
        'otp-credentials',
        'publickey-credentials-create',
        'identity-credentials-get',
        'storage-access',
        'compute-pressure',
        'encrypted-media',
        'autoplay',
        'picture-in-picture',
        'attribution-reporting',
      ].map((f) => `${f}=()`),
    ].join(', '),
    // Eigener Agent-Cluster (Prozess-Isolation, kein document.domain)
    'Origin-Agent-Cluster': '?1',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
  };
  if (config.NOINDEX) h['X-Robots-Tag'] = 'noindex, nofollow';
  return h;
}

export function applyHeaders(res: ServerResponse, headers: Record<string, string>): void {
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
}

export const CACHE = {
  immutable: 'public, max-age=31536000, immutable',
  manifest: 'public, max-age=60, stale-while-revalidate=600, stale-if-error=86400',
  // HTML: immer revalidieren; nur wenn der Ursprung ausfällt, darf ein Cache (CDN) bis 1 Tag die alte Version liefern
  html: 'no-cache, stale-if-error=86400',
  // Service Worker: nie veraltet aus einem Cache, damit ein Sicherheitsfix/Notabschaltung sofort greift
  noCache: 'no-cache',
  noStore: 'no-store',
  short: 'public, max-age=3600',
  day: 'public, max-age=86400',
} as const;
