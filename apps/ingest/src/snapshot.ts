import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { SNAPSHOT_SCHEMA_VERSION, type Snapshot, type SnapshotObject } from '@otc/schema';

export interface BuiltSnapshot {
  hash: string;
  gzipped: Uint8Array;
  objectCount: number;
  bytes: number;
  createdAt: string;
}

export function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Serialisiert und komprimiert deterministisch (gleiche Objekte + Zeit → gleicher Hash).
 * Der Hash wird über die komprimierten Bytes gebildet, die genau so ausgeliefert werden.
 */
export function buildSnapshot(objects: SnapshotObject[], createdAt: string): BuiltSnapshot {
  const snapshot: Snapshot = { schemaVersion: SNAPSHOT_SCHEMA_VERSION, createdAt, objects };
  const gzipped = new Uint8Array(gzipSync(JSON.stringify(snapshot), { level: 9 }));
  return {
    hash: sha256Hex(gzipped),
    gzipped,
    objectCount: objects.length,
    bytes: gzipped.byteLength,
    createdAt,
  };
}

export function decodeSnapshot(gz: Uint8Array): unknown {
  return JSON.parse(gunzipSync(gz).toString('utf8'));
}
