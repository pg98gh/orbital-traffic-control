import { z } from 'zod';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');
const csv = z.string().transform((s) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean),
);

function isHttpsOrigin(o: string): boolean {
  try {
    const u = new URL(o);
    return u.protocol === 'https:' && u.origin === o && !o.includes('*');
  } catch {
    return false;
  }
}

const originToken = z
  .string()
  .regex(/^[A-Za-z0-9_-]{32,256}$/, 'Origin-Token: 32–256 Zeichen aus A–Z, a–z, 0–9, _ und -');

const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9090),
  HOST: z.union([z.ipv4(), z.ipv6(), z.literal('localhost')]).default('0.0.0.0'),
  DATA_DIR: z.string().min(1).default('/data'),
  WEB_ROOT: z.string().min(1).default('/app/web'),
  APP_VERSION: z
    .string()
    .max(64)
    .regex(/^[\w.+-]+$/, 'APP_VERSION: nur Buchstaben, Ziffern, . + - _')
    .default('dev'),
  ENVIRONMENT: z
    .string()
    .max(32)
    .regex(/^[a-z0-9-]+$/)
    .default('production'),
  /** Fremde Origins, die /api/* lesen dürfen (keine Wildcard). Standard: nur eigene Origin. */
  ALLOWED_ORIGINS: csv
    .refine((l) => l.every(isHttpsOrigin), {
      message: 'ALLOWED_ORIGINS: nur https-Origins ohne Pfad, keine Wildcard',
    })
    .default([]),
  /** Anzahl vertrauenswürdiger Proxys vor dem Server (Ingress), für die Client-IP im Rate-Limiter. */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(0).default(600),
  /**
   * Nur hinter einem CDN: geheimer Wert, den das CDN als Header `X-Origin-Verify` mitschickt.
   * Ist er gesetzt, beantwortet der Server nur Anfragen mit diesem Header (403 sonst), damit niemand
   * das CDN umgehen und `X-Forwarded-For` fälschen kann. Kommt aus einem Kubernetes-Secret.
   */
  ORIGIN_VERIFY_TOKEN: originToken.optional(),
  /** Nur während einer Rotation: zweites gültiges Token (deploy/aws/README.md, Abschnitt 9). */
  ORIGIN_VERIFY_TOKEN_NEXT: originToken.optional(),
  CSP_REPORT_ONLY: bool.default(false),
  HSTS_PRELOAD: bool.default(false),
  /**
   * Nur für lokale Tests über http://127.0.0.1 abschalten: WebKit wertet die Direktive auch für
   * Loopback aus und lädt Skripte dann per https (scheitert). In jeder echten Umgebung (HTTPS) an lassen.
   */
  CSP_UPGRADE_INSECURE_REQUESTS: bool.default(true),
  NOINDEX: bool.default(false),
  ACCESS_LOG: bool.default(false),
  /** Kontaktweg für /.well-known/security.txt (z. B. https://github.com/<org>/<repo>/security/advisories/new). */
  SECURITY_CONTACT: z
    .string()
    .max(300)
    .refine(
      (v) => /^(https:\/\/|mailto:)[^\s<>"]+$/.test(v),
      'SECURITY_CONTACT: nur https:// oder mailto:, ohne Leer-/Steuerzeichen',
    )
    .default('https://github.com/pg98gh/orbital-traffic-control/security/advisories/new'),
});

export type ServerConfig = z.infer<typeof EnvSchema>;

export function loadServerConfig(env: Record<string, string | undefined>): ServerConfig {
  return EnvSchema.refine((c) => !c.ORIGIN_VERIFY_TOKEN_NEXT || c.ORIGIN_VERIFY_TOKEN, {
    message: 'ORIGIN_VERIFY_TOKEN_NEXT nur zusammen mit ORIGIN_VERIFY_TOKEN',
  }).parse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== '')));
}
