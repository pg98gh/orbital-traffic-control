/** Speicherschlüssel (Layout entspricht dem früheren R2-Layout aus ARCHITECTURE.md). */
export const MANIFEST_KEY = 'manifest.json';
export const STATE_KEY = 'ingest-state.json';
export const snapshotKey = (hash: string): string => `snapshots/${hash}.json.gz`;
export const groupCacheKey = (group: string): string => `cache/groups/${group}.json`;
export const ingestLogKey = (dateIso: string): string => `ingest-log/${dateIso.slice(0, 10)}.jsonl`;
