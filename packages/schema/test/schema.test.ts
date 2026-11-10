import { describe, expect, it } from 'vitest';
import {
  CATEGORIES,
  HASH_PATTERN,
  HealthSchema,
  ManifestSchema,
  OmmRecordSchema,
  healthStatus,
} from '../src/index.js';

describe('Schemas', () => {
  it('Health-Status nach Datenalter (OPERATIONS.md)', () => {
    expect(healthStatus(null)).toBe('down');
    expect(healthStatus(0)).toBe('ok');
    expect(healthStatus(359)).toBe('ok');
    expect(healthStatus(360)).toBe('degraded');
    expect(healthStatus(48 * 60)).toBe('down');
  });

  it('OMM: 6-stellige NORAD-ID, unbekannte Felder entfernt, Typfehler abgelehnt', () => {
    const base = {
      OBJECT_NAME: 'X',
      EPOCH: '2026-11-01T00:00:00',
      MEAN_MOTION: 15,
      ECCENTRICITY: 0.001,
      INCLINATION: 51,
      RA_OF_ASC_NODE: 0,
      ARG_OF_PERICENTER: 0,
      MEAN_ANOMALY: 0,
      NORAD_CAT_ID: 123456,
      BSTAR: 0,
      MEAN_MOTION_DOT: 0,
      MEAN_MOTION_DDOT: 0,
      EXTRA: 'weg',
    };
    const parsed = OmmRecordSchema.parse(base);
    expect(parsed.NORAD_CAT_ID).toBe(123456);
    expect('EXTRA' in parsed).toBe(false);
    expect(OmmRecordSchema.safeParse({ ...base, NORAD_CAT_ID: '25544' }).success).toBe(false);
    expect(OmmRecordSchema.safeParse({ ...base, NORAD_CAT_ID: 0 }).success).toBe(false);
    expect(OmmRecordSchema.safeParse({ ...base, MEAN_MOTION: Number.NaN }).success).toBe(false);
  });

  it('Manifest und Health', () => {
    const ref = {
      hash: 'a'.repeat(64),
      createdAt: '2026-11-01T00:00:00Z',
      objectCount: 1,
      bytes: 1,
    };
    expect(
      ManifestSchema.safeParse({ schemaVersion: 1, current: ref, previous: null, sources: [] })
        .success,
    ).toBe(true);
    expect(
      ManifestSchema.safeParse({ schemaVersion: 2, current: ref, previous: null, sources: [] })
        .success,
    ).toBe(false);
    expect(
      ManifestSchema.safeParse({
        schemaVersion: 1,
        current: { ...ref, hash: 'x' },
        previous: null,
        sources: [],
      }).success,
    ).toBe(false);
    expect(
      HealthSchema.safeParse({
        status: 'ok',
        snapshotAgeMinutes: 5,
        lastIngest: null,
        version: 'v1',
      }).success,
    ).toBe(true);
    expect(HASH_PATTERN.test('A'.repeat(64))).toBe(false);
    expect(CATEGORIES).toContain('debris');
  });
});
