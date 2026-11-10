import { z } from 'zod';

/**
 * OMM-Datensatz (CCSDS Orbit Mean-Elements Message) im JSON-Format, wie ihn CelesTrak
 * (GP-Daten, FORMAT=json) liefert. Nur die für SGP4 und die Anzeige nötigen Felder werden
 * übernommen; unbekannte Felder werden verworfen (`z.object` entfernt sie).
 *
 * Wichtig: NORAD_CAT_ID ohne Längenannahme (6-stellige Katalognummern ≥ 100000 existieren).
 */
export const OmmRecordSchema = z.object({
  OBJECT_NAME: z.string().max(200),
  OBJECT_ID: z.string().max(32).nullable().optional(),
  EPOCH: z.string().min(10).max(40),
  MEAN_MOTION: z.number().finite(),
  ECCENTRICITY: z.number().finite(),
  INCLINATION: z.number().finite(),
  RA_OF_ASC_NODE: z.number().finite(),
  ARG_OF_PERICENTER: z.number().finite(),
  MEAN_ANOMALY: z.number().finite(),
  EPHEMERIS_TYPE: z.number().int().optional(),
  CLASSIFICATION_TYPE: z.string().max(1).optional(),
  NORAD_CAT_ID: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  ELEMENT_SET_NO: z.number().int().optional(),
  REV_AT_EPOCH: z.number().finite().optional(),
  BSTAR: z.number().finite(),
  MEAN_MOTION_DOT: z.number().finite(),
  MEAN_MOTION_DDOT: z.number().finite(),
});
export type OmmRecord = z.infer<typeof OmmRecordSchema>;

/** Kategorien für Farbe, Filter und Legende. */
export const CategorySchema = z.enum([
  'station',
  'starlink',
  'gnss',
  'weather',
  'rocket-body',
  'debris',
  'other',
]);
export type Category = z.infer<typeof CategorySchema>;
export const CATEGORIES: readonly Category[] = CategorySchema.options;

export const SnapshotObjectSchema = OmmRecordSchema.extend({
  CATEGORY: CategorySchema,
});
export type SnapshotObject = z.infer<typeof SnapshotObjectSchema>;
