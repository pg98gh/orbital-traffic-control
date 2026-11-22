/** Qualitätsstufen laut FRONTEND.md */
export type QualityTier = 'high' | 'medium' | 'low' | '2d';
export type QualitySetting = QualityTier | 'auto';

export interface DeviceInfo {
  webgl: boolean;
  deviceMemoryGb: number | undefined;
  coarsePointer: boolean;
  devicePixelRatio: number;
  hardwareConcurrency: number | undefined;
  /** WebGL läuft ohne GPU (llvmpipe, SwiftShader, „Software“) – z. B. VMs, Remote-Desktops, CI */
  softwareRenderer?: boolean;
}

export interface TierSettings {
  resolutionScale: number;
  showDebris: boolean;
  atmosphere: boolean;
  lighting: boolean;
  orbitLines: boolean;
  updateHz: number;
}

export function initialTier(d: DeviceInfo): QualityTier {
  if (!d.webgl) return '2d';
  if (d.softwareRenderer) return 'low';
  if (d.deviceMemoryGb !== undefined && d.deviceMemoryGb <= 2) return 'low';
  if (d.coarsePointer) return 'medium';
  if (d.hardwareConcurrency !== undefined && d.hardwareConcurrency <= 2) return 'medium';
  return 'high';
}

export function tierSettings(
  tier: QualityTier,
  dpr: number,
  userShowsDebris: boolean,
): TierSettings {
  const capped = Math.min(Math.max(dpr, 1), 2);
  switch (tier) {
    case 'high':
      return {
        resolutionScale: capped,
        showDebris: true,
        atmosphere: true,
        lighting: true,
        orbitLines: true,
        updateHz: 1,
      };
    case 'medium':
      return {
        resolutionScale: Math.max(1, capped * 0.75),
        showDebris: true,
        atmosphere: false,
        lighting: false,
        orbitLines: true,
        updateHz: 1,
      };
    case 'low':
      return {
        resolutionScale: 1,
        showDebris: userShowsDebris,
        atmosphere: false,
        lighting: false,
        orbitLines: true,
        updateHz: 0.5,
      };
    case '2d':
      return {
        resolutionScale: 1,
        showDebris: true,
        atmosphere: false,
        lighting: false,
        orbitLines: true,
        updateHz: 1,
      };
  }
}

/**
 * Lastgesteuerte Anpassung über die DAUER der Renderdurchgänge (nicht deren Häufigkeit: Cesium
 * rendert im requestRenderMode nur bei Änderungen, die Bildrate sagt dort nichts über die Leistung).
 * Liegt der Mittelwert der letzten `sampleSize` Frames über dem Budget für 30 fps, wird eine Stufe
 * herabgesetzt (high→medium→low). Nie automatisch nach oben (kein Flattern), nie automatisch nach 2D.
 */
export const FRAME_BUDGET_MS = 1000 / 30;

export class FpsGovernor {
  private durations: number[] = [];
  private lastChange = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly sampleSize = 8,
    private readonly cooldownMs = 5000,
  ) {}

  frame(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    this.durations.push(durationMs);
    if (this.durations.length > this.sampleSize) this.durations.shift();
  }

  /** Mittlere Renderdauer [ms] oder null, solange zu wenige Messwerte vorliegen. */
  averageMs(): number | null {
    if (this.durations.length < this.sampleSize) return null;
    return this.durations.reduce((a, b) => a + b, 0) / this.durations.length;
  }

  suggest(current: QualityTier, t: number): QualityTier {
    const avg = this.averageMs();
    if (avg === null || t - this.lastChange < this.cooldownMs || avg <= FRAME_BUDGET_MS)
      return current;
    const next: QualityTier =
      current === 'high' ? 'medium' : current === 'medium' ? 'low' : current;
    if (next !== current) {
      this.lastChange = t;
      this.durations = [];
    }
    return next;
  }

  reset(): void {
    this.durations = [];
  }
}
