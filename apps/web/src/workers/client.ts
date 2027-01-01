import type { OmmRecord, SnapshotObject } from '@otc/schema';
import type { Observer, OrbitState, Pass } from '@otc/orbit-core';
import type {
  PassesRequest,
  PassesResponse,
  PropagationRequest,
  PropagationResponse,
} from './protocol.js';

/** Minimal-Schnittstelle eines Workers (echter `Worker` oder Test-Double). */
export interface WorkerLike {
  onmessage: ((ev: MessageEvent<PropagationResponse>) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
  postMessage(msg: PropagationRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

/** Ab so vielen Objekten je Worker lohnt sich ein weiterer Worker (Start- und Speicher-Overhead). */
const MIN_OBJECTS_PER_WORKER = 2000;
const MAX_WORKERS = 4;

/**
 * Anzahl Propagations-Worker: Kerne minus einer (Haupt-Thread/Rendering), höchstens 4,
 * und nur so viele, dass jeder Worker mindestens MIN_OBJECTS_PER_WORKER Objekte bekommt.
 */
export function poolSize(objectCount: number, cores: number | undefined): number {
  const byCores = Math.max(1, Math.min(MAX_WORKERS, (cores ?? 1) - 1));
  const byWork = Math.max(1, Math.floor(objectCount / MIN_OBJECTS_PER_WORKER));
  return Math.min(byCores, byWork);
}

function defaultWorker(): WorkerLike {
  return new Worker(new URL('./propagation.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

interface Shard {
  worker: WorkerLike;
  start: number;
  length: number;
  /** Puffer dieses Blocks, solange er nicht beim Worker ist. */
  spare: Float64Array | null;
}

export interface PropagationClientOptions {
  /** Feste Worker-Zahl (Tests); sonst poolSize(). */
  workers?: number;
  createWorker?: () => WorkerLike;
}

/**
 * Haupt-Thread-Seite der Propagation. Verteilt den Katalog in zusammenhängenden Blöcken auf mehrere
 * Worker (je Kern einer, siehe poolSize) und setzt die Positionen in Originalreihenfolge zusammen.
 * Puffer werden per Transfer hin- und hergereicht (keine Kopie über die Thread-Grenze, keine
 * Neuallokation je Tick). Kein SharedArrayBuffer: das bräuchte COOP/COEP und damit neue Header-Regeln.
 */
export class PropagationClient {
  private readonly opts: PropagationClientOptions;
  private shards: Shard[] = [];
  private nextId = 1;
  /** Offene state/track-Anfragen; `fallback` beantwortet sie, falls der Worker abstürzt/beendet wird. */
  private readonly pending = new Map<
    number,
    { shard: Shard; resolve: (v: unknown) => void; fallback: () => unknown }
  >();
  /** Zusammengesetzter Gesamtpuffer, den der Haupt-Thread nach Verwendung zurückgibt. */
  private spare: Float64Array | null = null;
  private count = 0;
  /** Laufender Tick: wie viele Blöcke fehlen noch, Summe gültiger Objekte, Fehlerstatus. */
  private tickState: { timeMs: number; remaining: number; valid: number; failed: boolean } | null =
    null;
  onPositions: ((timeMs: number, ecefKm: Float64Array, valid: number) => void) | null = null;
  onError: ((message: string) => void) | null = null;

  constructor(opts: PropagationClientOptions = {}) {
    this.opts = opts;
  }

  init(objects: SnapshotObject[]): Promise<{ count: number; invalid: Uint8Array }> {
    this.terminate();
    this.count = objects.length;
    this.spare = new Float64Array(objects.length * 3);
    const n = Math.max(
      1,
      Math.min(
        this.opts.workers ?? poolSize(objects.length, globalThis.navigator?.hardwareConcurrency),
        Math.max(1, objects.length),
      ),
    );
    const create = this.opts.createWorker ?? defaultWorker;
    const base = Math.floor(objects.length / n);
    const extra = objects.length % n;
    const invalid = new Uint8Array(objects.length);
    let start = 0;
    const ready: Promise<void>[] = [];
    this.shards = [];
    for (let i = 0; i < n; i++) {
      const length = base + (i < extra ? 1 : 0);
      const shard: Shard = {
        worker: create(),
        start,
        length,
        spare: new Float64Array(length * 3),
      };
      this.shards.push(shard);
      ready.push(
        new Promise<void>((resolve, reject) => {
          let started = false;
          shard.worker.onmessage = (ev) => {
            if (!started && ev.data.type === 'error') return reject(new Error(ev.data.message));
            this.handle(shard, ev.data, () => ((started = true), resolve()), invalid);
          };
          shard.worker.onerror = (ev) => {
            const message = ev.message || 'Worker-Fehler';
            // Absturz vor „ready“: init schlägt fehl (Aufrufer zeigt einen Hinweis) statt ewig zu warten
            if (!started) reject(new Error(message));
            this.settlePending(shard);
            this.failTick(message);
          };
        }),
      );
      shard.worker.postMessage({ type: 'init', objects: objects.slice(start, start + length) });
      start += length;
    }
    return Promise.all(ready).then(() => ({ count: this.count, invalid }));
  }

  /** Fordert Positionen an; überspringt, solange ein Block noch rechnet (kein Rückstau). */
  tick(timeMs: number): void {
    if (this.tickState || this.count === 0 || this.shards.length === 0) return;
    this.tickState = { timeMs, remaining: this.shards.length, valid: 0, failed: false };
    for (const shard of this.shards) {
      const buf = shard.spare ?? new Float64Array(shard.length * 3);
      shard.spare = null;
      shard.worker.postMessage({ type: 'tick', timeMs, buffer: buf }, [buf.buffer]);
    }
  }

  /** Puffer nach Verwendung zurückgeben (Ping-Pong). */
  release(buf: Float64Array): void {
    if (buf.length === this.count * 3) this.spare = buf;
  }

  state(index: number, timeMs: number): Promise<OrbitState | null> {
    const shard = this.shardOf(index);
    if (!shard) return Promise.resolve(null);
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, {
        shard,
        resolve: resolve as (v: unknown) => void,
        fallback: () => null,
      });
      shard.worker.postMessage({ type: 'state', id, index: index - shard.start, timeMs });
    });
  }

  track(index: number, timeMs: number, periodMinutes: number): Promise<Float64Array> {
    const shard = this.shardOf(index);
    if (!shard) return Promise.resolve(new Float64Array(0));
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, {
        shard,
        resolve: resolve as (v: unknown) => void,
        fallback: () => new Float64Array(0),
      });
      shard.worker.postMessage({
        type: 'track',
        id,
        index: index - shard.start,
        timeMs,
        periodMinutes,
      });
    });
  }

  private shardOf(index: number): Shard | undefined {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) return undefined;
    return this.shards.find((s) => index >= s.start && index < s.start + s.length);
  }

  private handle(
    shard: Shard,
    msg: PropagationResponse,
    ready: () => void,
    invalid: Uint8Array,
  ): void {
    switch (msg.type) {
      case 'ready':
        invalid.set(msg.invalid.subarray(0, shard.length), shard.start);
        ready();
        break;
      case 'positions': {
        shard.spare = msg.buffer;
        const t = this.tickState;
        if (!t) break;
        if (!t.failed) {
          const out = this.spare ?? new Float64Array(this.count * 3);
          this.spare = out;
          out.set(msg.buffer.subarray(0, shard.length * 3), shard.start * 3);
          t.valid += msg.valid;
        }
        this.finishOne();
        break;
      }
      case 'state':
        this.pending.get(msg.id)?.resolve(msg.state);
        this.pending.delete(msg.id);
        break;
      case 'track':
        this.pending.get(msg.id)?.resolve(msg.points);
        this.pending.delete(msg.id);
        break;
      case 'error':
        this.failTick(msg.message);
        break;
    }
  }

  private failTick(message: string): void {
    if (this.tickState && !this.tickState.failed) {
      this.tickState.failed = true;
      this.onError?.(message);
      this.finishOne();
    } else if (!this.tickState) {
      this.onError?.(message);
    } else {
      this.finishOne();
    }
  }

  /** Ein Block ist fertig (oder gescheitert); nach dem letzten wird der Tick abgeschlossen. */
  private finishOne(): void {
    const t = this.tickState;
    if (!t) return;
    t.remaining--;
    if (t.remaining > 0) return;
    this.tickState = null;
    if (t.failed) return; // unvollständige Positionen nie anzeigen
    const out = this.spare!;
    this.spare = null;
    if (this.onPositions) this.onPositions(t.timeMs, out, t.valid);
    else this.spare = out;
  }

  /** Offene Anfragen eines (oder aller) Worker mit dem Ersatzwert beantworten. */
  private settlePending(shard?: Shard): void {
    for (const [id, p] of this.pending) {
      if (shard && p.shard !== shard) continue;
      this.pending.delete(id);
      p.resolve(p.fallback());
    }
  }

  terminate(): void {
    for (const s of this.shards) s.worker.terminate();
    this.settlePending();
    this.shards = [];
    this.tickState = null;
  }
}

export class PassesClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (p: Pass[]) => void; reject: (e: Error) => void }
  >();

  private ensure(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./passes.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev: MessageEvent<PassesResponse>) => {
        const p = this.pending.get(ev.data.id);
        if (!p) return;
        this.pending.delete(ev.data.id);
        if (ev.data.type === 'passes') p.resolve(ev.data.passes);
        else p.reject(new Error(ev.data.message));
      };
    }
    return this.worker;
  }

  compute(
    omm: OmmRecord,
    observer: Observer,
    startMs: number,
    hours: number,
    minMaxElevationDeg = 10,
  ): Promise<Pass[]> {
    const id = this.nextId++;
    const msg: PassesRequest = {
      type: 'passes',
      id,
      omm,
      observer,
      startMs,
      endMs: startMs + hours * 3_600_000,
      minMaxElevationDeg,
    };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ensure().postMessage(msg);
    });
  }
}
