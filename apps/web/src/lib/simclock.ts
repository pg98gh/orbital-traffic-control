/**
 * Simulationsuhr: Simulationszeit = Basis + (Echtzeit − Echtzeitbasis) × Rate.
 * Zeitschieber begrenzt auf ±24 h um die echte aktuelle Zeit. Alles in UTC-ms.
 */
export const RATES = [1, 10, 100, 1000] as const;
export type Rate = (typeof RATES)[number];
export const MAX_OFFSET_MS = 24 * 3_600_000;

export class SimClock {
  private baseSim: number;
  private baseReal: number;
  private _rate: Rate = 1;
  private _paused = false;

  constructor(realNow: number) {
    this.baseSim = realNow;
    this.baseReal = realNow;
  }

  get rate(): Rate {
    return this._rate;
  }
  get paused(): boolean {
    return this._paused;
  }

  now(realNow: number): number {
    const sim = this._paused ? this.baseSim : this.baseSim + (realNow - this.baseReal) * this._rate;
    return this.clamp(sim, realNow);
  }

  private clamp(sim: number, realNow: number): number {
    return Math.min(realNow + MAX_OFFSET_MS, Math.max(realNow - MAX_OFFSET_MS, sim));
  }

  private rebase(realNow: number): void {
    this.baseSim = this.now(realNow);
    this.baseReal = realNow;
  }

  setRate(rate: Rate, realNow: number): void {
    this.rebase(realNow);
    this._rate = rate;
  }

  pause(realNow: number): void {
    this.rebase(realNow);
    this._paused = true;
  }

  play(realNow: number): void {
    this.rebase(realNow);
    this._paused = false;
  }

  /** Versatz zur Echtzeit setzen (Zeitschieber). */
  setOffset(offsetMs: number, realNow: number): void {
    this.baseSim = this.clamp(realNow + offsetMs, realNow);
    this.baseReal = realNow;
  }

  offset(realNow: number): number {
    return this.now(realNow) - realNow;
  }

  /** „Jetzt“: Echtzeit, Rate 1, läuft. */
  reset(realNow: number): void {
    this.baseSim = realNow;
    this.baseReal = realNow;
    this._rate = 1;
    this._paused = false;
  }

  /** Läuft die Simulation (für requestRenderMode / Akku). */
  get animating(): boolean {
    return !this._paused;
  }
}
