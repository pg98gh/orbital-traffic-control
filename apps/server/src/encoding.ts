/**
 * Aushandlung der Content-Encoding nach RFC 9110, Abschnitt 12.5.3: q-Werte, `*`, Groß-/Kleinschreibung.
 * Ein q-Wert 0 (oder ein ungültiger) schließt eine Kodierung aus. Bei Gleichstand gewinnt die
 * Reihenfolge in `offers` (br vor gzip: kleiner). Überlange Header werden ignoriert (identity).
 */
export type Encoding = 'br' | 'gzip';

const MAX_HEADER = 1024;

export function negotiateEncoding(
  header: string | string[] | undefined,
  offers: readonly Encoding[],
): Encoding | 'identity' {
  const value = Array.isArray(header) ? header.join(',') : (header ?? '');
  if (!value || value.length > MAX_HEADER) return 'identity';
  const q = new Map<string, number>();
  for (const part of value.split(',')) {
    const [rawName, ...params] = part.split(';');
    const name = (rawName ?? '').trim().toLowerCase();
    if (!name) continue;
    let weight = 1;
    for (const p of params) {
      const [k, v] = p.split('=').map((x) => x.trim());
      if (k?.toLowerCase() === 'q') weight = parseQ(v ?? '');
    }
    q.set(name, Math.max(weight, q.get(name) ?? 0));
  }
  let best: Encoding | 'identity' = 'identity';
  let bestQ = 0;
  for (const enc of offers) {
    const w = q.get(enc) ?? q.get('*') ?? 0;
    if (w > bestQ) {
      best = enc;
      bestQ = w;
    }
  }
  return best;
}

/** qvalue nach RFC 9110 (`0`, `0.5`, `1.000` …); alles andere zählt als 0 (nicht akzeptabel). */
function parseQ(v: string): number {
  if (v.length === 0 || v.length > 5) return 0;
  if (v[0] !== '0' && v[0] !== '1') return 0;
  if (v.length > 1 && v[1] !== '.') return 0;
  const frac = v.slice(2);
  for (const ch of frac) if (ch < '0' || ch > '9') return 0;
  const n = Number(v);
  return n <= 1 ? n : 0;
}
