import type { Category, OmmRecord, SnapshotObject } from '@otc/schema';
import type { GroupConfig } from './config.js';

/** Allgemeine Gruppen (z. B. „active“) werden per Namensmuster verfeinert. */
export function refineCategory(base: Category, name: string): Category {
  if (base !== 'other') return base;
  const upper = name.toUpperCase();
  if (/\bR\/B\b/.test(upper)) return 'rocket-body';
  if (/\bDEB\b/.test(upper)) return 'debris';
  return base;
}

/**
 * Führt Gruppen per NORAD-ID zusammen. Die zuerst konfigurierte Gruppe gilt als spezifischste
 * und bestimmt die Kategorie; bei mehrfachen Datensätzen gewinnt die jüngste Epoche.
 */
export function mergeGroups(
  perGroup: { config: GroupConfig; records: OmmRecord[] }[],
): SnapshotObject[] {
  const byId = new Map<number, SnapshotObject>();
  for (const { config, records } of perGroup) {
    for (const r of records) {
      const existing = byId.get(r.NORAD_CAT_ID);
      const category = existing?.CATEGORY ?? refineCategory(config.category, r.OBJECT_NAME);
      if (!existing || Date.parse(`${r.EPOCH}Z`) > Date.parse(`${existing.EPOCH}Z`)) {
        byId.set(r.NORAD_CAT_ID, { ...r, CATEGORY: category });
      }
    }
  }
  return [...byId.values()].sort((a, b) => a.NORAD_CAT_ID - b.NORAD_CAT_ID);
}
