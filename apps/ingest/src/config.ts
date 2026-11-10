import { z } from 'zod';
import { CategorySchema, type Category } from '@otc/schema';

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

const EnvSchema = z.object({
  DATA_DIR: z.string().min(1).default('/data'),
  SOURCE_URL_TEMPLATE: z
    .string()
    .url()
    .refine((u) => u.startsWith('https://') && u.includes('{group}'), {
      message: 'SOURCE_URL_TEMPLATE muss https:// sein und {group} enthalten',
    })
    .default(DEFAULT_SOURCE_URL),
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
  ENVIRONMENT: z.string().max(32).default('production'),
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
