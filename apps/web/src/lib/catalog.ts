import { CATEGORIES, type Category, type SnapshotObject } from '@otc/schema';
import { orbitParameters, type OrbitClass, type OrbitParameters } from '@otc/orbit-core';

export const ORBIT_CLASSES: readonly OrbitClass[] = ['LEO', 'MEO', 'GEO', 'HEO'];

export interface CatalogEntry {
  index: number;
  norad: number;
  name: string;
  cospar: string;
  category: Category;
  epochMs: number;
  params: OrbitParameters;
}

/** Katalog mit Index pro Objekt (gleiche Reihenfolge wie im Propagations-Worker). */
export class Catalog {
  readonly entries: CatalogEntry[];
  readonly categoryIndex: Uint8Array;
  private readonly byNorad = new Map<number, number>();
  private readonly searchKeys: string[];

  constructor(objects: readonly SnapshotObject[]) {
    this.entries = objects.map((o, index) => ({
      index,
      norad: o.NORAD_CAT_ID,
      name: o.OBJECT_NAME,
      cospar: o.OBJECT_ID ?? '',
      category: o.CATEGORY,
      epochMs: Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(o.EPOCH) ? o.EPOCH : `${o.EPOCH}Z`),
      params: orbitParameters(o),
    }));
    this.categoryIndex = new Uint8Array(this.entries.map((e) => CATEGORIES.indexOf(e.category)));
    this.entries.forEach((e) => this.byNorad.set(e.norad, e.index));
    this.searchKeys = this.entries.map((e) => normalize(e.name));
  }

  get size(): number {
    return this.entries.length;
  }

  byId(norad: number): CatalogEntry | undefined {
    const i = this.byNorad.get(norad);
    return i === undefined ? undefined : this.entries[i];
  }

  /** Suche nach Name (Teilstring, ohne Akzente/Groß-Klein) oder NORAD-ID (Präfix). */
  search(query: string, limit = 20): CatalogEntry[] {
    const q = normalize(query.trim());
    if (!q) return [];
    const results: { e: CatalogEntry; score: number }[] = [];
    const isNum = /^\d+$/.test(q);
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (!e) continue;
      const key = this.searchKeys[i] ?? '';
      let score = -1;
      if (isNum && String(e.norad) === q) score = 0;
      else if (isNum && String(e.norad).startsWith(q)) score = 2;
      else if (key === q) score = 1;
      else if (key.startsWith(q)) score = 3;
      else if (key.includes(q)) score = 4;
      if (score >= 0) results.push({ e, score });
    }
    results.sort((a, b) => a.score - b.score || a.e.name.localeCompare(b.e.name));
    return results.slice(0, limit).map((r) => r.e);
  }
}

function normalize(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export interface FilterState {
  categories: Set<Category>;
  orbits: Set<OrbitClass>;
}

export function defaultFilter(): FilterState {
  return { categories: new Set(CATEGORIES), orbits: new Set(ORBIT_CLASSES) };
}

/** Sichtbarkeitsmaske (1 = sichtbar) aus Filtern und Qualitätsstufe. */
export function visibilityMask(
  catalog: Catalog,
  filter: FilterState,
  showDebris: boolean,
  out = new Uint8Array(catalog.size),
): Uint8Array {
  for (const e of catalog.entries) {
    const visible =
      filter.categories.has(e.category) &&
      filter.orbits.has(e.params.orbitClass) &&
      (showDebris || e.category !== 'debris');
    out[e.index] = visible ? 1 : 0;
  }
  return out;
}

/** Farbe und Form pro Kategorie (Farbe nie einziges Merkmal → Form in Legende/2D). */
export const CATEGORY_STYLE: Record<
  Category,
  { color: string; shape: 'circle' | 'square' | 'diamond' | 'triangle' | 'cross' }
> = {
  station: { color: '#ffd166', shape: 'diamond' },
  starlink: { color: '#8ecae6', shape: 'circle' },
  gnss: { color: '#90e39a', shape: 'square' },
  weather: { color: '#c77dff', shape: 'triangle' },
  'rocket-body': { color: '#ff9f68', shape: 'square' },
  debris: { color: '#ef6f6c', shape: 'cross' },
  other: { color: '#e9ecef', shape: 'circle' },
};
