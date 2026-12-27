import type { CameraView, Renderer, RendererInit } from './types.js';
import type { TierSettings } from '../lib/quality.js';

const RAD = 180 / Math.PI;

/** ECEF [km] → (lon, lat) in Grad, geozentrisch genähert (für die Kartendarstellung ausreichend). */
function lonLat(x: number, y: number, z: number): [number, number] {
  return [Math.atan2(y, x) * RAD, Math.atan2(z, Math.hypot(x, y)) * RAD];
}

/**
 * 2D-Fallback: äquirektanguläre Karte auf Canvas (kein WebGL nötig). Erdtextur aus den
 * mitgelieferten Natural-Earth-II-Kacheln (Ebene 1, 4×2 Kacheln à 256 px, TMS geodätisch).
 */
export class Map2D implements Renderer {
  readonly kind = '2d' as const;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly background: HTMLCanvasElement;
  private positions: Float64Array | null = null;
  private screen = new Float32Array(0);
  private mask: Uint8Array | null = null;
  private selected: number | null = null;
  private track: Float64Array | null = null;
  private observer: [number, number] | null = null;
  private scheduled = false;
  private frameCb: ((t: number, durationMs: number) => void) | null = null;
  private readonly resizeObserver: ResizeObserver;
  private readonly abort = new AbortController();

  constructor(
    private readonly init: RendererInit,
    cesiumBaseUrl: string,
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'map2d';
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-hidden', 'true');
    init.container.replaceChildren(this.canvas);
    const ctx = this.canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D nicht verfügbar');
    this.ctx = ctx;
    this.background = document.createElement('canvas');
    this.background.width = 1024;
    this.background.height = 512;
    this.loadTexture(`${cesiumBaseUrl}Assets/Textures/NaturalEarthII/1`);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(init.container);
    this.canvas.addEventListener('click', (e) => this.pick(e.offsetX, e.offsetY, 8), {
      signal: this.abort.signal,
    });
    this.canvas.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerType === 'touch') this.pick(e.offsetX, e.offsetY, 24);
      },
      { signal: this.abort.signal },
    );
    this.resize();
  }

  private loadTexture(base: string): void {
    const bg = this.background.getContext('2d');
    if (!bg) return;
    bg.fillStyle = '#0b2545';
    bg.fillRect(0, 0, 1024, 512);
    for (let x = 0; x < 4; x++) {
      for (let y = 0; y < 2; y++) {
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
          bg.drawImage(img, x * 256, (1 - y) * 256, 256, 256);
          this.requestRender();
        };
        // eslint-disable-next-line no-restricted-syntax -- eigene, gebündelte Kachel-URL (keine Quelldaten)
        img.src = `${base}/${x}/${y}.jpg`;
      }
    }
  }

  private resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.init.container.clientWidth;
    const h = this.init.container.clientHeight;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.requestRender();
  }

  /** Kartenrechteck (2:1), mittig eingepasst */
  private viewport(): { x: number; y: number; w: number; h: number } {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const w = Math.min(cw, ch * 2);
    const h = w / 2;
    return { x: (cw - w) / 2, y: (ch - h) / 2, w, h };
  }

  updatePositions(ecefKm: Float64Array): void {
    this.positions = ecefKm;
    this.requestRender();
  }

  setVisibility(mask: Uint8Array): void {
    this.mask = mask;
    this.requestRender();
  }

  setSelected(index: number | null, track: Float64Array | null): void {
    this.selected = index;
    this.track = track;
    this.requestRender();
  }

  setObserver(lat: number | null, lon: number | null): void {
    this.observer = lat === null || lon === null ? null : [lon, lat];
    this.requestRender();
  }

  applySettings(_settings: TierSettings): void {
    this.requestRender();
  }

  getCamera(): CameraView | null {
    return null;
  }

  onFrame(cb: (t: number, durationMs: number) => void): void {
    this.frameCb = cb;
  }

  requestRender(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame((t) => {
      this.scheduled = false;
      const start = performance.now();
      this.draw();
      this.frameCb?.(t, performance.now() - start);
    });
  }

  private draw(): void {
    const { ctx } = this;
    const vp = this.viewport();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ctx.fillStyle = '#050b18';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.background, vp.x, vp.y, vp.w, vp.h);
    const toX = (lon: number) => vp.x + ((lon + 180) / 360) * vp.w;
    const toY = (lat: number) => vp.y + ((90 - lat) / 180) * vp.h;

    const pos = this.positions;
    if (pos) {
      const n = pos.length / 3;
      if (this.screen.length !== n * 2) this.screen = new Float32Array(n * 2);
      const size = Math.max(2, Math.round(1.5 * dpr));
      // nach Kategorie gruppiert zeichnen (weniger fillStyle-Wechsel)
      for (let c = 0; c < this.init.colors.length; c++) {
        ctx.fillStyle = this.init.colors[c] ?? '#fff';
        for (let i = 0; i < n; i++) {
          if (this.init.categoryIndex[i] !== c) continue;
          const x = pos[i * 3] ?? Number.NaN;
          if (Number.isNaN(x) || (this.mask && this.mask[i] === 0)) {
            this.screen[i * 2] = Number.NaN;
            continue;
          }
          const [lon, lat] = lonLat(x, pos[i * 3 + 1] ?? 0, pos[i * 3 + 2] ?? 0);
          const sx = toX(lon);
          const sy = toY(lat);
          this.screen[i * 2] = sx;
          this.screen[i * 2 + 1] = sy;
          ctx.fillRect(sx - size / 2, sy - size / 2, size, size);
        }
      }
    }

    if (this.track && this.track.length >= 6) {
      ctx.strokeStyle = '#ffd166';
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      let prevLon: number | null = null;
      for (let i = 0; i < this.track.length; i += 3) {
        const [lon, lat] = lonLat(
          this.track[i] ?? 0,
          this.track[i + 1] ?? 0,
          this.track[i + 2] ?? 0,
        );
        // Sprung über die Datumsgrenze nicht verbinden
        if (prevLon === null || Math.abs(lon - prevLon) > 180) ctx.moveTo(toX(lon), toY(lat));
        else ctx.lineTo(toX(lon), toY(lat));
        prevLon = lon;
      }
      ctx.stroke();
    }

    if (this.selected !== null && pos) {
      const sx = this.screen[this.selected * 2] ?? Number.NaN;
      const sy = this.screen[this.selected * 2 + 1] ?? Number.NaN;
      if (!Number.isNaN(sx)) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.arc(sx, sy, 7 * dpr, 0, Math.PI * 2);
        ctx.stroke();
        ctx.font = `${12 * dpr}px system-ui, sans-serif`;
        ctx.fillStyle = '#ffffff';
        // fillText rendert reinen Text (kein HTML)
        ctx.fillText(this.init.names[this.selected] ?? '', sx + 10 * dpr, sy - 10 * dpr);
      }
    }

    if (this.observer) {
      const [lon, lat] = this.observer;
      ctx.strokeStyle = '#00f5d4';
      ctx.lineWidth = 2 * dpr;
      const x = toX(lon);
      const y = toY(lat);
      ctx.beginPath();
      ctx.moveTo(x - 6 * dpr, y);
      ctx.lineTo(x + 6 * dpr, y);
      ctx.moveTo(x, y - 6 * dpr);
      ctx.lineTo(x, y + 6 * dpr);
      ctx.stroke();
    }
  }

  private pick(cssX: number, cssY: number, radiusCss: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const x = cssX * dpr;
    const y = cssY * dpr;
    const r2 = (radiusCss * dpr) ** 2;
    let best = -1;
    let bestD = r2;
    for (let i = 0; i < this.screen.length / 2; i++) {
      const sx = this.screen[i * 2] ?? Number.NaN;
      if (Number.isNaN(sx)) continue;
      const d = (sx - x) ** 2 + ((this.screen[i * 2 + 1] ?? 0) - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    this.init.onPick(best >= 0 ? best : null);
  }

  destroy(): void {
    this.abort.abort();
    this.resizeObserver.disconnect();
    this.canvas.remove();
  }
}
