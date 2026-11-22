import type { Category } from '@otc/schema';
import type { TierSettings } from '../lib/quality.js';

export interface CameraView {
  lonDeg: number;
  latDeg: number;
  heightKm: number;
}

export interface RendererInit {
  container: HTMLElement;
  categories: readonly Category[];
  /** Kategorie-Index je Objekt (Index in `categories`) */
  categoryIndex: Uint8Array;
  /** Namen nur für Labels (ausgewähltes Objekt + Raumstationen); immer als Text gerendert */
  names: readonly string[];
  colors: readonly string[];
  settings: TierSettings;
  reducedMotion: boolean;
  camera?: CameraView | undefined;
  onPick: (index: number | null) => void;
  onContextLost: () => void;
}

export interface Renderer {
  readonly kind: '3d' | '2d';
  /** ECEF-Positionen in km, NaN = ungültig */
  updatePositions(ecefKm: Float64Array): void;
  setVisibility(mask: Uint8Array): void;
  setSelected(index: number | null, trackEcefKm: Float64Array | null, flyTo: boolean): void;
  setObserver(latDeg: number | null, lonDeg: number | null): void;
  applySettings(settings: TierSettings): void;
  getCamera(): CameraView | null;
  /** Anfrage, bei der nächsten Gelegenheit zu rendern */
  requestRender(): void;
  /** Callback nach jedem Renderdurchgang mit dessen Dauer in ms */
  onFrame(cb: (t: number, durationMs: number) => void): void;
  destroy(): void;
}
