import { z } from 'zod';
import { CategorySchema, type Category } from '@otc/schema';
import { UnsafeUrlError, assertSafeOutboundUrl } from './urlguard.js';

/**
 * Quellgruppe → Kategorie. Die Reihenfolge in GROUPS bestimmt die Spezifität: Kommt ein Objekt
 * in mehreren Gruppen vor, gewinnt die zuerst genannte Gruppe (DATA_SOURCES.md).
 */
export interface GroupConfig {
  group: string;
  category: Category;
}

/**
 * Startvorschlag laut DATA_SOURCES.md. Gruppennamen und URL-Parameter vor Go-Live gegen die
 * aktuelle CelesTrak-Dokumentation („GP Data Formats“) prüfen; beides ist per Umgebung änderbar.
 */
export const DEFAULT_GROUPS =
  'stations:station,starlink:starlink,gnss:gnss,weather:weather,active:other,' +
  'cosmos-1408-debris:debris,fengyun-1c-debris:debris,iridium-33-debris:debris,cosmos-2251-debris:debris';

export const DEFAULT_SOURCE_URL =
  'https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=json';

const GROUP_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

function parseGroups(value: string): GroupConfig[] {
  const groups = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [group = '', category = ''] = entry.split(':');
      if (!GROUP_NAME.test(group)) throw new Error(`Ungültiger Gruppenname: ${group}`);
      return { group, category: CategorySchema.parse(category) };
    });
  if (groups.length === 0) throw new Error('GROUPS ist leer');
  if (new Set(groups.map((g) => g.group)).size !== groups.length) {
    throw new Error('GROUPS enthält Duplikate');
  }
  return groups;
}

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');
const LABEL = /^[a-z0-9-]{1,63}$/;
const isHostName = (h: string) =>
  h.length <= 253 &&
  h.includes('.') &&
  h.split('.').every((l) => LABEL.test(l) && !l.startsWith('-') && !l.endsWith('-'));
const hostList = z.string().transform((s, ctx) => {
  const hosts = s
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  for (const h of hosts) {
    if (!isHostName(h)) ctx.addIssue({ code: 'custom', message: `Ungültiger Hostname: ${h}` });
  }
  return hosts;
});

/** Statische SSRF-Prüfung als zod-Issue (Meldung ohne die URL selbst, sie kann ein Secret sein). */
function checkUrl(ctx: z.RefinementCtx, field: string, url: string, hosts: readonly string[]) {
  try {
    assertSafeOutboundUrl(url, hosts);
  } catch (err) {
    if (!(err instanceof UnsafeUrlError)) throw err;
    ctx.addIssue({ code: 'custom', path: [field], message: `${field}: ${err.message}` });
  }
}

const EnvSchema = z
  .object({
    DATA_DIR: z.string().min(1).default('/data'),
    SOURCE_URL_TEMPLATE: z
      .string()
      .url()
      .refine((u) => u.startsWith('https://') && u.includes('{group}'), {
        message: 'SOURCE_URL_TEMPLATE muss https:// sein und {group} enthalten',
      })
      .default(DEFAULT_SOURCE_URL),
    /** Erlaubte Hosts der Datenquelle (inkl. Subdomains). Schutz gegen SSRF über SOURCE_URL_TEMPLATE. */
    SOURCE_ALLOWED_HOSTS: hostList.default(['celestrak.org']),
    SOURCE_FIXTURE_DIR: z.string().optional(),
    SOURCE_NAME: z.string().max(64).default('CelesTrak'),
    GROUPS: z.string().default(DEFAULT_GROUPS),
    USER_AGENT: z
      .string()
      .min(5)
      .max(200)
      .default('OrbitalTrafficControl/1.0 (+https://github.com/pg98gh/orbital-traffic-control)'),
    FETCH_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(60_000),
    MAX_BYTES_PER_GROUP: z.coerce
      .number()
      .int()
      .min(1024)
      .default(50 * 1024 * 1024),
    /** Kein Lauf, wenn der letzte erfolgreiche Lauf jünger ist (Quelle aktualisiert alle 2 h). */
    MIN_INTERVAL_MINUTES: z.coerce.number().int().min(0).max(10_080).default(110),
    MAX_EPOCH_AGE_DAYS: z.coerce.number().int().min(1).max(365).default(60),
    MIN_COUNT_RATIO: z.coerce.number().min(0).max(1).default(0.8),
    MAX_REJECT_RATIO: z.coerce.number().min(0).max(1).default(0.05),
    SNAPSHOT_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(7),
    LOG_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    /** Kill-Switch (RB-1): false → kein Abruf. */
    INGEST_ENABLED: bool.default(true),
    /** Alarm-Webhook (Secret). Wird nie geloggt. */
    ALERT_WEBHOOK_URL: z
      .string()
      .url()
      .refine((u) => u.startsWith('https://'), { message: 'ALERT_WEBHOOK_URL muss https:// sein' })
      .optional(),
    /** Optional: erlaubte Hosts für den Alarm-Webhook (leer = jeder öffentliche Host). */
    ALERT_WEBHOOK_ALLOWED_HOSTS: hostList.default([]),
    ENVIRONMENT: z.string().max(32).default('production'),
  })
  .superRefine((c, ctx) => {
    checkUrl(
      ctx,
      'SOURCE_URL_TEMPLATE',
      c.SOURCE_URL_TEMPLATE.replace('{group}', 'group'),
      c.SOURCE_ALLOWED_HOSTS,
    );
    // {group} darf nur in Pfad/Query stehen, nie im Host (sonst variiert das Ziel je Gruppe)
    const origin = (g: string) => {
      try {
        return new URL(c.SOURCE_URL_TEMPLATE.replaceAll('{group}', g)).origin;
      } catch {
        return null;
      }
    };
    if (origin('a') === null || origin('a') !== origin('b')) {
      ctx.addIssue({
        code: 'custom',
        path: ['SOURCE_URL_TEMPLATE'],
        message: 'SOURCE_URL_TEMPLATE: {group} darf nur in Pfad oder Query stehen',
      });
    }
    if (c.ALERT_WEBHOOK_URL) {
      checkUrl(ctx, 'ALERT_WEBHOOK_URL', c.ALERT_WEBHOOK_URL, c.ALERT_WEBHOOK_ALLOWED_HOSTS);
    }
  });

export type IngestConfig = Omit<z.infer<typeof EnvSchema>, 'GROUPS'> & { groups: GroupConfig[] };

export function loadConfig(env: Record<string, string | undefined>): IngestConfig {
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v !== ''),
  );
  const parsed = EnvSchema.parse(cleaned);
  const { GROUPS, ...rest } = parsed;
  return { ...rest, groups: parseGroups(GROUPS) };
}
