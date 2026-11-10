import type { OmmRecord, SnapshotObject } from '@otc/schema';
import type { OrbitState, Pass, Observer } from '@otc/orbit-core';

export type PropagationRequest =
  | { type: 'init'; objects: SnapshotObject[] }
  | { type: 'tick'; timeMs: number; buffer: Float64Array }
  | { type: 'state'; id: number; index: number; timeMs: number }
  | { type: 'track'; id: number; index: number; timeMs: number; periodMinutes: number };

export type PropagationResponse =
  | { type: 'ready'; count: number; invalid: Uint8Array }
  | { type: 'positions'; timeMs: number; buffer: Float64Array; valid: number }
  | { type: 'state'; id: number; state: OrbitState | null }
  | { type: 'track'; id: number; points: Float64Array }
  | { type: 'error'; message: string };

export type PassesRequest = {
  type: 'passes';
  id: number;
  omm: OmmRecord;
  observer: Observer;
  startMs: number;
  endMs: number;
  minMaxElevationDeg: number;
};

export type PassesResponse =
  { type: 'passes'; id: number; passes: Pass[] } | { type: 'error'; id: number; message: string };
