/// <reference lib="webworker" />
import { ommToSatrec, predictPasses } from '@otc/orbit-core';
import type { PassesRequest, PassesResponse } from './protocol.js';

declare const self: DedicatedWorkerGlobalScope;

/** Rechenintensive Überflug-Berechnung getrennt vom Rendering. Standort verlässt den Browser nie. */
self.onmessage = (ev: MessageEvent<PassesRequest>) => {
  const msg = ev.data;
  let res: PassesResponse;
  try {
    const s = ommToSatrec(msg.omm);
    const passes = s.ok
      ? predictPasses(s.satrec, msg.observer, msg.startMs, msg.endMs, {
          minMaxElevationDeg: msg.minMaxElevationDeg,
          pathPoints: 31,
        })
      : [];
    res = { type: 'passes', id: msg.id, passes };
  } catch (err) {
    res = { type: 'error', id: msg.id, message: (err as Error).message };
  }
  self.postMessage(res);
};
