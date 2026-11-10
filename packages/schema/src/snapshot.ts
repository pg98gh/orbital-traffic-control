import { z } from 'zod';
import { SnapshotObjectSchema } from './omm.js';

export const SNAPSHOT_SCHEMA_VERSION = 1 as const;

export const HashSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const HASH_PATTERN = /^[a-f0-9]{64}$/;

export const SnapshotSchema = z.object({
  schemaVersion: z.literal(SNAPSHOT_SCHEMA_VERSION),
  createdAt: z.iso.datetime(),
  objects: z.array(SnapshotObjectSchema),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

export const SnapshotRefSchema = z.object({
  hash: HashSchema,
  createdAt: z.iso.datetime(),
  objectCount: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});
export type SnapshotRef = z.infer<typeof SnapshotRefSchema>;

export const SourceStatusSchema = z.object({
  name: z.string().max(64),
  group: z.string().max(64),
  fetchedAt: z.iso.datetime(),
  status: z.enum(['ok', 'skipped', 'failed']),
});
export type SourceStatus = z.infer<typeof SourceStatusSchema>;

export const ManifestSchema = z.object({
  schemaVersion: z.literal(SNAPSHOT_SCHEMA_VERSION),
  current: SnapshotRefSchema,
  previous: SnapshotRefSchema.nullable(),
  sources: z.array(SourceStatusSchema),
});
export type Manifest = z.infer<typeof ManifestSchema>;
