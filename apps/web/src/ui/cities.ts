import { z } from 'zod';

/** Name ohne Steuer-/Formatzeichen (C0, C1, Bidi, Nullbreite), 1–80 Zeichen (wird nur als Text/`<option value>` verwendet). */
const CityName = z
  .string()
  .min(1)
  .max(80)
  .refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s), 'Steuer- oder Formatzeichen');

const CitySchema = z.strictObject({
  de: CityName,
  en: CityName,
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});

export type City = z.infer<typeof CitySchema>;

/** Validiert `cities.json` (auch eigene Dateien werden geprüft, SECURITY.md „Eingabevalidierung“). */
export function parseCities(data: unknown): City[] {
  return z.array(CitySchema).max(5000).parse(data);
}

/** Lädt die Städteliste einmal (parallel aufgerufen: ein Request) und sucht nach Namen. */
export class CityLoader {
  private cities: City[] | null = null;
  private loading: Promise<City[]> | null = null;

  constructor(private readonly fetchImpl: (url: string) => Promise<Response>) {}

  load(): Promise<City[]> {
    if (this.cities) return Promise.resolve(this.cities);
    this.loading ??= (async () => {
      try {
        const res = await this.fetchImpl('/data/cities.json');
        if (!res.ok) throw new Error(`cities.json: HTTP ${res.status}`);
        this.cities = parseCities(await res.json());
        return this.cities;
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  /** Stadt per deutschem oder englischem Namen (ohne Groß-/Kleinschreibung); nur nach load(). */
  find(name: string): City | undefined {
    const v = name.trim().toLowerCase();
    return this.cities?.find((c) => c.de.toLowerCase() === v || c.en.toLowerCase() === v);
  }
}
