import type { Lang, Units } from './i18n.js';
import type { QualitySetting } from './quality.js';

export interface SavedLocation {
  name: string;
  latDeg: number;
  lonDeg: number;
  heightKm: number;
}

export interface Prefs {
  lang?: Lang;
  units?: Units;
  quality?: QualitySetting;
  showDebrisLow?: boolean;
  /** Nur bei ausdrücklichem Opt-in gespeichert */
  location?: SavedLocation;
  onlyVisiblePasses?: boolean;
}

const KEY = 'otc.prefs.v1';

/** Minimale Schnittstelle von localStorage, damit Tests ohne DOM laufen. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Jeder Zugriff in try/catch (privater Modus, blockierter Speicher). */
export class PrefsStore {
  constructor(private readonly store: KeyValueStore | null) {}

  load(): Prefs {
    try {
      const raw = this.store?.getItem(KEY);
      if (!raw) return {};
      const p = JSON.parse(raw) as Prefs;
      return typeof p === 'object' && p !== null ? sanitize(p) : {};
    } catch {
      return {};
    }
  }

  save(p: Prefs): boolean {
    try {
      this.store?.setItem(KEY, JSON.stringify(sanitize(p)));
      return this.store !== null;
    } catch {
      return false;
    }
  }

  update(patch: { [K in keyof Prefs]?: Prefs[K] | undefined }): Prefs {
    const next: Record<string, unknown> = { ...this.load(), ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    this.save(next as Prefs);
    return sanitize(next as Prefs);
  }

  /** „Daten löschen“: entfernt alle lokal gespeicherten Daten der App. */
  clear(): void {
    try {
      this.store?.removeItem(KEY);
    } catch {
      /* Speicher nicht verfügbar – nichts zu löschen */
    }
  }
}

function sanitize(p: Prefs): Prefs {
  const out: Prefs = {};
  if (p.lang === 'de' || p.lang === 'en') out.lang = p.lang;
  if (p.units === 'metric' || p.units === 'imperial') out.units = p.units;
  if (p.quality && ['auto', 'high', 'medium', 'low', '2d'].includes(p.quality))
    out.quality = p.quality;
  if (typeof p.showDebrisLow === 'boolean') out.showDebrisLow = p.showDebrisLow;
  if (typeof p.onlyVisiblePasses === 'boolean') out.onlyVisiblePasses = p.onlyVisiblePasses;
  const l = p.location;
  if (
    l &&
    typeof l.name === 'string' &&
    Number.isFinite(l.latDeg) &&
    Math.abs(l.latDeg) <= 90 &&
    Number.isFinite(l.lonDeg) &&
    Math.abs(l.lonDeg) <= 180 &&
    Number.isFinite(l.heightKm)
  ) {
    out.location = {
      name: l.name.slice(0, 100),
      latDeg: l.latDeg,
      lonDeg: l.lonDeg,
      heightKm: l.heightKm,
    };
  }
  return out;
}
