import type { SnapshotObject } from '@otc/schema';
import { describe, expect, it } from 'vitest';
import type { PropagationRequest, PropagationResponse } from '../src/workers/protocol.js';
import { PropagationClient, poolSize, type WorkerLike } from '../src/workers/client.js';

/**
 * Fake-Worker: verhält sich wie propagation.worker.ts, rechnet aber nicht, sondern schreibt die
 * globale Objekt-ID in den Puffer. So lässt sich prüfen, dass Blöcke korrekt zusammengesetzt werden.
 */
class FakeWorker implements WorkerLike {
  onmessage: ((ev: MessageEvent<PropagationResponse>) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  ids: number[] = [];
  terminated = false;
  fail = false;
  hold = false;
  private held: (() => void) | null = null;

  postMessage(msg: PropagationRequest): void {
    const reply = (r: PropagationResponse) =>
      queueMicrotask(() => this.onmessage?.({ data: r } as never));
    switch (msg.type) {
      case 'init': {
        this.ids = msg.objects.map((o) => (o as unknown as { id: number }).id);
        const invalid = new Uint8Array(this.ids.length);
        this.ids.forEach((id, i) => (invalid[i] = id % 7 === 0 ? 1 : 0));
        reply({ type: 'ready', count: this.ids.length, invalid });
        break;
      }
      case 'tick': {
        if (this.fail) return reply({ type: 'error', message: 'kaputt' });
        const buf = msg.buffer;
        expect(buf.length).toBe(this.ids.length * 3);
        this.ids.forEach((id, i) => buf.set([id, msg.timeMs, -id], i * 3));
        const done = () =>
          reply({ type: 'positions', timeMs: msg.timeMs, buffer: buf, valid: this.ids.length });
        if (this.hold) this.held = done;
        else done();
        break;
      }
      case 'state':
        reply({
          type: 'state',
          id: msg.id,
          state: { localIndex: msg.index, worker: this.ids[0] } as never,
        });
        break;
      case 'track':
        reply({ type: 'track', id: msg.id, points: new Float64Array([this.ids[msg.index]!]) });
        break;
    }
  }

  release(): void {
    this.held?.();
    this.held = null;
  }

  terminate(): void {
    this.terminated = true;
  }
}

const objects = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: i }) as unknown as SnapshotObject);

function setup(n: number, workers: number) {
  const fakes: FakeWorker[] = [];
  const client = new PropagationClient({
    workers,
    createWorker: () => {
      const w = new FakeWorker();
      fakes.push(w);
      return w;
    },
  });
  return { client, fakes, init: client.init(objects(n)) };
}

const nextPositions = (client: PropagationClient) =>
  new Promise<{ timeMs: number; buf: Float64Array; valid: number }>((resolve) => {
    client.onPositions = (timeMs, buf, valid) => resolve({ timeMs, buf, valid });
  });

describe('Worker-Pool für die Propagation', () => {
  it('poolSize: nutzt Kerne minus eins, höchstens 4, und nie mehr Worker als sinnvoll', () => {
    expect(poolSize(30_000, 8)).toBe(4);
    expect(poolSize(30_000, 4)).toBe(3);
    expect(poolSize(30_000, 1)).toBe(1);
    expect(poolSize(30_000, undefined)).toBe(1);
    expect(poolSize(1500, 16)).toBe(1); // kleine Kataloge: Overhead lohnt nicht
    expect(poolSize(5000, 16)).toBe(2);
    expect(poolSize(0, 8)).toBe(1);
  });

  it('verteilt zusammenhängende Blöcke und setzt invalid-Flags in Originalreihenfolge zusammen', async () => {
    const { fakes, init } = setup(10, 3);
    const ready = await init;
    expect(fakes.map((f) => f.ids)).toEqual([
      [0, 1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
    ]);
    expect(ready.count).toBe(10);
    expect([...ready.invalid]).toEqual([1, 0, 0, 0, 0, 0, 0, 1, 0, 0]);
  });

  it('liefert Positionen aller Blöcke in globaler Reihenfolge, Puffer werden wiederverwendet', async () => {
    const { client, init } = setup(10, 3);
    await init;
    let p = nextPositions(client);
    client.tick(1000);
    const first = await p;
    expect(first.valid).toBe(10);
    for (let i = 0; i < 10; i++)
      expect([...first.buf.subarray(i * 3, i * 3 + 3)]).toEqual([i, 1000, -i]);
    client.release(first.buf);
    p = nextPositions(client);
    client.tick(2000);
    const second = await p;
    expect(second.buf).toBe(first.buf); // Ping-Pong statt Neuallokation
    expect(second.buf[1]).toBe(2000);
  });

  it('überspringt Ticks, solange ein Block noch rechnet (kein Rückstau)', async () => {
    const { client, fakes, init } = setup(10, 2);
    await init;
    fakes[1]!.hold = true;
    let calls = 0;
    client.onPositions = () => calls++;
    client.tick(1);
    client.tick(2); // wird verworfen
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toBe(0);
    fakes[1]!.release();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);
  });

  it('meldet Fehler eines Blocks und verwirft den unvollständigen Tick', async () => {
    const { client, fakes, init } = setup(10, 2);
    await init;
    const errors: string[] = [];
    client.onError = (m) => errors.push(m);
    let calls = 0;
    client.onPositions = () => calls++;
    fakes[0]!.fail = true;
    client.tick(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(errors).toEqual(['kaputt']);
    expect(calls).toBe(0);
    fakes[0]!.fail = false;
    client.tick(2); // danach geht es normal weiter
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);
  });

  it('leitet state/track an den zuständigen Worker mit lokalem Index', async () => {
    const { client, init } = setup(10, 3);
    await init;
    expect(await client.state(5, 0)).toEqual({ localIndex: 1, worker: 4 });
    expect([...(await client.track(9, 0, 90))]).toEqual([9]);
    expect(await client.state(99, 0)).toBeNull(); // ungültiger Index: kein Absturz
  });

  it('terminate beendet alle Worker und beantwortet offene Anfragen (kein ewiges Warten)', async () => {
    const { client, fakes, init } = setup(10, 3);
    await init;
    for (const f of fakes) f.postMessage = () => undefined; // Worker antwortet nie
    const st = client.state(1, 0);
    const tr = client.track(5, 0, 90);
    client.terminate();
    expect(fakes.every((f) => f.terminated)).toBe(true);
    expect(await st).toBeNull();
    expect((await tr).length).toBe(0);
  });

  it('Absturz eines Workers beim Start lässt init scheitern statt hängen', async () => {
    const fakes: FakeWorker[] = [];
    const client = new PropagationClient({
      workers: 2,
      createWorker: () => {
        const w = new FakeWorker();
        if (fakes.length === 1)
          w.postMessage = () =>
            queueMicrotask(() => w.onerror?.({ message: 'Skript fehlt' } as ErrorEvent));
        fakes.push(w);
        return w;
      },
    });
    await expect(client.init(objects(10))).rejects.toThrow(/Skript fehlt/);
  });

  it('Absturz eines Workers beantwortet dessen offene Anfragen', async () => {
    const { client, fakes, init } = setup(10, 2);
    await init;
    fakes[1]!.postMessage = () => undefined;
    const st = client.state(7, 0);
    fakes[1]!.onerror?.({ message: 'weg' } as ErrorEvent);
    expect(await st).toBeNull();
  });
});
