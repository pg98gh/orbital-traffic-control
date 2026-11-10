/** Qualitätsstufen laut FRONTEND.md */
export type QualityTier = 'high' | 'medium' | 'low' | '2d';
export type QualitySetting = QualityTier | 'auto';

export interface DeviceInfo {
  webgl: boolean;
  deviceMemoryGb: number | undefined;
  coarsePointer: boolean;
  devicePixelRatio: number;
  hardwareConcurrency: number | undefined;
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
 * fps-gesteuerte Anpassung: gleitender Durchschnitt über 5 s. Abstufung bei < 30 fps (high→medium,
 * medium→low), nie automatisch nach oben (vermeidet Flattern), nie automatisch nach 2D.
 */
export class FpsGovernor {
  private frames: number[] = [];
  private lastChange = 0;

  constructor(
    private readonly windowMs = 5000,
    private readonly cooldownMs = 10_000,
  ) {}

  frame(t: number): void {
    this.frames.push(t);
    while (this.frames.length > 0 && t - (this.frames[0] ?? t) > this.windowMs) this.frames.shift();
  }

  fps(): number | null {
    if (this.frames.length < 2) return null;
    const span = (this.frames.at(-1) ?? 0) - (this.frames[0] ?? 0);
    if (span < this.windowMs * 0.8) return null;
    return ((this.frames.length - 1) * 1000) / span;
  }

  suggest(current: QualityTier, t: number): QualityTier {
    const fps = this.fps();
    if (fps === null || t - this.lastChange < this.cooldownMs) return current;
    let next = current;
    if (fps < 30 && current === 'high') next = 'medium';
    else if (fps < 30 && current === 'medium') next = 'low';
    if (next !== current) {
      this.lastChange = t;
      this.frames = [];
    }
    return next;
  }

  reset(): void {
    this.frames = [];
  }
}
