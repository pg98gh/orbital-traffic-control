import { MESSAGES, type Lang, type MessageKey } from './messages.js';

export type { Lang, MessageKey };
export const LANGS: readonly Lang[] = ['de', 'en'];

export function detectLang(languages: readonly string[]): Lang {
  for (const l of languages) {
    const base = l.toLowerCase().split('-')[0];
    if (base === 'de' || base === 'en') return base;
  }
  return 'en';
}

export type Params = Record<string, string | number>;

/** Übersetzung mit Platzhaltern; keine Stringverkettung in Aufrufern. */
export function translate(lang: Lang, key: MessageKey, params: Params = {}): string {
  const template: string = MESSAGES[lang][key] ?? MESSAGES.en[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    name in params ? String(params[name]) : `{${name}}`,
  );
}

export type Units = 'metric' | 'imperial';
const KM_PER_MI = 1.609344;

export class Formatter {
  constructor(
    readonly lang: Lang,
    readonly units: Units = 'metric',
    readonly timeZone?: string,
  ) {}

  t(key: MessageKey, params?: Params): string {
    return translate(this.lang, key, params);
  }

  number(value: number, maxFractionDigits = 0): string {
    return new Intl.NumberFormat(this.lang, { maximumFractionDigits: maxFractionDigits }).format(
      value,
    );
  }

  distance(km: number): string {
    return this.units === 'imperial'
      ? this.t('unit.mi', { value: this.number(km / KM_PER_MI) })
      : this.t('unit.km', { value: this.number(km) });
  }

  speed(kmS: number): string {
    return this.units === 'imperial'
      ? this.t('unit.mis', { value: this.number(kmS / KM_PER_MI, 2) })
      : this.t('unit.kms', { value: this.number(kmS, 2) });
  }

  degrees(value: number, digits = 1): string {
    return this.t('unit.deg', { value: this.number(value, digits) });
  }

  /** Anzeige in lokaler Zeitzone des Geräts (intern immer UTC-ms). */
  dateTime(ms: number): string {
    return new Intl.DateTimeFormat(this.lang, {
      dateStyle: 'medium',
      timeStyle: 'medium',
      ...(this.timeZone ? { timeZone: this.timeZone } : {}),
    }).format(ms);
  }

  time(ms: number): string {
    return new Intl.DateTimeFormat(this.lang, {
      hour: '2-digit',
      minute: '2-digit',
      ...(this.timeZone ? { timeZone: this.timeZone } : {}),
    }).format(ms);
  }

  weekdayTime(ms: number): string {
    return new Intl.DateTimeFormat(this.lang, {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      ...(this.timeZone ? { timeZone: this.timeZone } : {}),
    }).format(ms);
  }

  /** „vor 3 Stunden“ / „3 hours ago“ */
  relative(thenMs: number, nowMs: number): string {
    const rtf = new Intl.RelativeTimeFormat(this.lang, { numeric: 'auto' });
    const diffSec = (thenMs - nowMs) / 1000;
    const abs = Math.abs(diffSec);
    if (abs < 60) return rtf.format(Math.round(diffSec), 'second');
    if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute');
    if (abs < 86_400) return rtf.format(Math.round(diffSec / 3600), 'hour');
    return rtf.format(Math.round(diffSec / 86_400), 'day');
  }

  /** Dauer als h:mm:ss bzw. m:ss */
  duration(ms: number): string {
    const total = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  /** Vorzeichenbehafteter Versatz, z. B. „+2:30:00“ */
  signedDuration(ms: number): string {
    return `${ms < 0 ? '−' : '+'}${this.duration(Math.abs(ms))}`;
  }
}
