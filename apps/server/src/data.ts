import {
  IngestStateSchema,
  ManifestSchema,
  healthStatus,
  type Health,
  type IngestState,
  type Manifest,
} from '@otc/schema';
import { MANIFEST_KEY, STATE_KEY, snapshotKey, sha256Hex, type Storage } from '@otc/ingest';

/**
 * Lesender Zugriff auf den vom Ingest geschriebenen Speicher. Manifest/Zustand werden kurz
 * zwischengespeichert; Snapshots sind inhaltsadressiert und werden in einem kleinen LRU gehalten.
 */
export class DataStore {
  private manifestCache: { at: number; value: Manifest | null } | null = null;
  private stateCache: { at: number; value: IngestState | null } | null = null;
  private readonly snapshots = new Map<string, Uint8Array>();

  constructor(
    private readonly storage: Storage,
    private readonly now: () => number = Date.now,
    private readonly ttlMs = 5000,
    private readonly maxSnapshots = 3,
  ) {}

  async manifest(): Promise<Manifest | null> {
    if (this.manifestCache && this.now() - this.manifestCache.at < this.ttlMs)
      return this.manifestCache.value;
    const bytes = await this.storage.get(MANIFEST_KEY);
    const value = bytes ? ManifestSchema.parse(JSON.parse(new TextDecoder().decode(bytes))) : null;
    this.manifestCache = { at: this.now(), value };
    return value;
  }

  async state(): Promise<IngestState | null> {
    if (this.stateCache && this.now() - this.stateCache.at < this.ttlMs)
      return this.stateCache.value;
    const bytes = await this.storage.get(STATE_KEY);
    const value = bytes
      ? IngestStateSchema.parse(JSON.parse(new TextDecoder().decode(bytes)))
      : null;
    this.stateCache = { at: this.now(), value };
    return value;
  }

  /** Snapshot-Bytes (gzip) nach Hash; prüft den Hash beim ersten Laden. Hash MUSS vorher validiert sein. */
  async snapshot(hash: string): Promise<Uint8Array | null> {
    const hit = this.snapshots.get(hash);
    if (hit) {
      this.snapshots.delete(hash);
      this.snapshots.set(hash, hit);
      return hit;
    }
    const bytes = await this.storage.get(snapshotKey(hash));
    if (!bytes || sha256Hex(bytes) !== hash) return null;
    this.snapshots.set(hash, bytes);
    while (this.snapshots.size > this.maxSnapshots) {
      const oldest = this.snapshots.keys().next().value;
      if (oldest === undefined) break;
      this.snapshots.delete(oldest);
    }
    return bytes;
  }

  async health(version: string): Promise<Health> {
    const [m, s] = await Promise.all([
      this.manifest().catch(() => null),
      this.state().catch(() => null),
    ]);
    const age = m
      ? Math.max(0, Math.floor((this.now() - Date.parse(m.current.createdAt)) / 60_000))
      : null;
    return {
      status: healthStatus(age),
      snapshotAgeMinutes: age,
      lastIngest: s?.lastIngest ?? null,
      version,
    };
  }
}
