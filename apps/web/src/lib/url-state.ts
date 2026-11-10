/**
 * Teilbarer Link: nur ausgewähltes Objekt und Kamera. NIEMALS Standortkoordinaten des Nutzers
 * (SECURITY.md). Die Kamera beschreibt den Blickpunkt auf den Globus, nicht den Nutzerstandort.
 */
export interface UrlState {
  norad?: number;
  camera?: { lonDeg: number; latDeg: number; heightKm: number };
}

export function parseUrlState(search: string): UrlState {
  const p = new URLSearchParams(search);
  const out: UrlState = {};
  const sat = p.get('sat');
  if (sat && /^\d{1,9}$/.test(sat)) out.norad = Number(sat);
  const cam = p.get('cam');
  if (cam) {
    const parts = cam.split(',').map(Number);
    const [lon, lat, h] = parts;
    if (
      parts.length === 3 &&
      lon !== undefined &&
      lat !== undefined &&
      h !== undefined &&
      Number.isFinite(lon) &&
      Math.abs(lon) <= 180 &&
      Number.isFinite(lat) &&
      Math.abs(lat) <= 90 &&
      Number.isFinite(h) &&
      h > 0 &&
      h < 1_000_000
    ) {
      out.camera = { lonDeg: lon, latDeg: lat, heightKm: h };
    }
  }
  return out;
}

export function buildUrlState(state: UrlState): string {
  const p = new URLSearchParams();
  if (state.norad !== undefined) p.set('sat', String(state.norad));
  if (state.camera) {
    const c = state.camera;
    p.set('cam', `${c.lonDeg.toFixed(2)},${c.latDeg.toFixed(2)},${Math.round(c.heightKm)}`);
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}
