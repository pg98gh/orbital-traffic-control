/// <reference lib="webworker" />
import {
  ommToSatrec,
  orbitTrackEcef,
  propagate,
  propagateBatchEcef,
  type SatRec,
} from '@otc/orbit-core';
import type { PropagationRequest, PropagationResponse } from './protocol.js';

declare const self: DedicatedWorkerGlobalScope;

let satrecs: (SatRec | null)[] = [];

function post(msg: PropagationResponse, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
}

self.onmessage = (ev: MessageEvent<PropagationRequest>) => {
  const msg = ev.data;
  try {
    switch (msg.type) {
      case 'init': {
        const invalid = new Uint8Array(msg.objects.length);
        satrecs = msg.objects.map((o, i) => {
          const r = ommToSatrec(o);
          if (!r.ok) invalid[i] = 1;
          return r.ok ? r.satrec : null;
        });
        post({ type: 'ready', count: satrecs.length, invalid }, [invalid.buffer]);
        break;
      }
      case 'tick': {
        // Puffer wird zwischen Haupt-Thread und Worker hin- und hergereicht (keine Neuallokation)
        let buf = msg.buffer;
        if (buf.length < satrecs.length * 3) buf = new Float64Array(satrecs.length * 3);
        const valid = propagateBatchEcef(satrecs, msg.timeMs, buf);
        post({ type: 'positions', timeMs: msg.timeMs, buffer: buf, valid }, [buf.buffer]);
        break;
      }
      case 'state': {
        const s = satrecs[msg.index];
        post({ type: 'state', id: msg.id, state: s ? propagate(s, msg.timeMs) : null });
        break;
      }
      case 'track': {
        const s = satrecs[msg.index];
        const pts = s ? orbitTrackEcef(s, msg.timeMs, msg.periodMinutes, 180) : [];
        const arr = new Float64Array(pts.length * 3);
        pts.forEach((p, i) => {
          arr[i * 3] = p.x;
          arr[i * 3 + 1] = p.y;
          arr[i * 3 + 2] = p.z;
        });
        post({ type: 'track', id: msg.id, points: arr }, [arr.buffer]);
        break;
      }
    }
  } catch (err) {
    post({ type: 'error', message: (err as Error).message });
  }
};
