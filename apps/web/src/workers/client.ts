import type { OmmRecord, SnapshotObject } from '@otc/schema';
import type { Observer, OrbitState, Pass } from '@otc/orbit-core';
import type {
  PassesRequest,
  PassesResponse,
  PropagationRequest,
  PropagationResponse,
} from './protocol.js';

/** Haupt-Thread-Seite des Propagations-Workers. */
export class PropagationClient {
  private readonly worker: Worker;
  private nextId = 1;
  private readonly pending = new Map<number, (v: unknown) => void>();
  private spare: Float64Array | null = null;
  private inFlight = false;
  onPositions: ((timeMs: number, ecefKm: Float64Array, valid: number) => void) | null = null;
  onError: ((message: string) => void) | null = null;

  constructor() {
    this.worker = new Worker(new URL('./propagation.worker.ts', import.meta.url), {
      type: 'module',
    });
    this.worker.onmessage = (ev: MessageEvent<PropagationResponse>) => this.handle(ev.data);
    this.worker.onerror = (ev) => this.onError?.(ev.message || 'Worker-Fehler');
  }

  private readyResolve: ((r: { count: number; invalid: Uint8Array }) => void) | null = null;

  private count = 0;

  init(objects: SnapshotObject[]): Promise<{ count: number; invalid: Uint8Array }> {
    this.count = objects.length;
    this.spare = new Float64Array(objects.length * 3);
    return new Promise((resolve) => {
      this.readyResolve = resolve;
      this.post({ type: 'init', objects });
    });
  }

  /** Fordert Positionen an; überspringt, solange eine Anfrage läuft (kein Rückstau). */
  tick(timeMs: number): void {
    if (this.inFlight || this.count === 0) return;
    this.inFlight = true;
    const buf = this.spare ?? new Float64Array(this.count * 3);
    this.spare = null;
    this.post({ type: 'tick', timeMs, buffer: buf }, [buf.buffer]);
  }

  /** Puffer nach Verwendung zurückgeben (Ping-Pong). */
  release(buf: Float64Array): void {
    if (buf.length === this.count * 3) this.spare = buf;
  }

  state(index: number, timeMs: number): Promise<OrbitState | null> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve as (v: unknown) => void);
      this.post({ type: 'state', id, index, timeMs });
    });
  }

  track(index: number, timeMs: number, periodMinutes: number): Promise<Float64Array> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve as (v: unknown) => void);
      this.post({ type: 'track', id, index, timeMs, periodMinutes });
    });
  }

  private post(msg: PropagationRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }

  private handle(msg: PropagationResponse): void {
    switch (msg.type) {
      case 'ready':
        this.readyResolve?.({ count: msg.count, invalid: msg.invalid });
        this.readyResolve = null;
        break;
      case 'positions':
        this.inFlight = false;
        if (this.onPositions) this.onPositions(msg.timeMs, msg.buffer, msg.valid);
        else this.spare = msg.buffer;
        break;
      case 'state':
        this.pending.get(msg.id)?.(msg.state);
        this.pending.delete(msg.id);
        break;
      case 'track':
        this.pending.get(msg.id)?.(msg.points);
        this.pending.delete(msg.id);
        break;
      case 'error':
        this.inFlight = false;
        this.onError?.(msg.message);
        break;
    }
  }

  terminate(): void {
    this.worker.terminate();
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
