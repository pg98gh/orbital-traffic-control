import type { SatRec } from 'satellite.js';
import {
  eciToEcef,
  geodeticToEcef,
  lookAngles,
  type Geodetic,
  type LookAngles,
  type Vec3,
} from './coords.js';
import { propagateEci } from './propagate.js';
import { isSunlit, sunElevationDeg, TWILIGHT_SUN_ELEVATION_DEG } from './sun.js';
import { gmst } from './time.js';

export type Observer = Geodetic;

export interface PassPoint {
  timeMs: number;
  azimuthDeg: number;
  elevationDeg: number;
  rangeKm: number;
  /** Satellit beleuchtet und Beobachter in Dämmerung/Nacht → mit bloßem Auge sichtbar */
  visible: boolean;
}

export interface Pass {
  aosMs: number;
  tcaMs: number;
  losMs: number;
  maxElevationDeg: number;
  aosAzimuthDeg: number;
  tcaAzimuthDeg: number;
  losAzimuthDeg: number;
  /** Mindestens ein Punkt des Überflugs ist sichtbar */
  visible: boolean;
  /** Überflug lief zum Startzeitpunkt bereits (AOS = Start des Fensters) */
  startsInProgress: boolean;
  /** Überflug endet erst nach dem Fenster (LOS = Ende des Fensters) */
  endsAfterWindow: boolean;
  /** Pfad am Himmel für das Polardiagramm */
  path: PassPoint[];
}

export interface PassOptions {
  /** Rasterweite der Grobsuche [s]; kurz genug, um keine LEO-Überflüge zu überspringen. Standard 20 s. */
  stepSeconds?: number;
  /** Nur Überflüge mit mindestens dieser Maximalhöhe [°]. Standard 0. */
  minMaxElevationDeg?: number;
  /** Anzahl Stützpunkte für `path`. Standard 31. */
  pathPoints?: number;
  /** Höchstzahl Überflüge. Standard 50. */
  maxPasses?: number;
  /** Zielgenauigkeit der Nullstellensuche [ms]. Standard 100 ms. */
  toleranceMs?: number;
}

/** Elevation als Funktion der Zeit; NaN, wenn SGP4 nicht propagieren kann. */
function makeLook(satrec: SatRec, observer: Observer) {
  const obsEcef = geodeticToEcef(observer);
  return (t: number): (LookAngles & { eci: Vec3 }) | null => {
    const pv = propagateEci(satrec, t);
    if (!pv) return null;
    const ecef = eciToEcef(pv.r, gmst(t));
    return { ...lookAngles(observer, obsEcef, ecef), eci: pv.r };
  };
}

/** Bisektion: Zeitpunkt des Horizontdurchgangs zwischen a (Zustand `aboveAtA`) und b. */
function bisectHorizon(
  el: (t: number) => number,
  a: number,
  b: number,
  aboveAtA: boolean,
  tol: number,
): number {
  let lo = a;
  let hi = b;
  while (hi - lo > tol) {
    const mid = (lo + hi) / 2;
    const e = el(mid);
    if (Number.isNaN(e)) return Number.NaN; // Propagation bricht mitten im Pass ab → Pass verwerfen
    const above = e > 0;
    if (above === aboveAtA) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Goldener Schnitt: Maximum einer unimodalen Funktion in [a, b]. */
function goldenMax(f: (t: number) => number, a: number, b: number, tol: number): number {
  const g = (Math.sqrt(5) - 1) / 2;
  let lo = a;
  let hi = b;
  let x1 = hi - g * (hi - lo);
  let x2 = lo + g * (hi - lo);
  let f1 = f(x1);
  let f2 = f(x2);
  while (hi - lo > tol) {
    if (f1 < f2) {
      lo = x1;
      x1 = x2;
      f1 = f2;
      x2 = lo + g * (hi - lo);
      f2 = f(x2);
    } else {
      hi = x2;
      x2 = x1;
      f2 = f1;
      x1 = hi - g * (hi - lo);
      f1 = f(x1);
    }
  }
  return (lo + hi) / 2;
}

/**
 * Überflug-Vorhersage für einen Beobachter im Zeitfenster [startMs, endMs].
 * Vorgehen: Grobraster der Elevation, Horizontdurchgänge (AOS/LOS) per Bisektion auf `toleranceMs`
 * verfeinert, Kulmination (TCA) per Goldenem Schnitt um das Rastermaximum.
 * Sichtbarkeit: Satellit beleuchtet (konischer Erdschatten) und Sonne beim Beobachter < −6°,
 * ausgewertet an den `pathPoints` Stützpunkten (kurze sichtbare Abschnitte zwischen zwei Punkten
 * können entfallen). Horizont geometrisch (0°, ohne Refraktion); Pässe kürzer als ein Rasterschritt
 * werden nicht gefunden. GMST aus UTC statt UT1 (ΔUT1 < 0,9 s), Polbewegung vernachlässigt.
 */
export function predictPasses(
  satrec: SatRec,
  observer: Observer,
  startMs: number,
  endMs: number,
  options: PassOptions = {},
): Pass[] {
  const stepMs = (options.stepSeconds ?? 20) * 1000;
  const minMax = options.minMaxElevationDeg ?? 0;
  const pathPoints = Math.max(2, options.pathPoints ?? 31);
  const maxPasses = options.maxPasses ?? 50;
  const tol = options.toleranceMs ?? 100;
  const look = makeLook(satrec, observer);
  const el = (t: number): number => look(t)?.elevationDeg ?? Number.NaN;

  const passes: Pass[] = [];
  let t = startMs;
  const first = el(t);
  if (Number.isNaN(first)) return passes;
  let inPass = first > 0;
  let aos = inPass ? startMs : Number.NaN;
  let startsInProgress = inPass;
  let coarseMaxT = startMs;
  let coarseMax = first;

  const finish = (los: number, endsAfterWindow: boolean): void => {
    const lo = Math.max(aos, coarseMaxT - stepMs);
    const hi = Math.min(los, coarseMaxT + stepMs);
    const tca = goldenMax(el, lo, hi, tol);
    const tcaLook = look(tca);
    const aosLook = look(aos);
    const losLook = look(los);
    if (Number.isNaN(aos) || Number.isNaN(los) || Number.isNaN(tca)) return;
    if (!tcaLook || !aosLook || !losLook) return;
    if (tcaLook.elevationDeg < minMax) return;
    const path: PassPoint[] = [];
    for (let i = 0; i < pathPoints; i++) {
      const pt = aos + ((los - aos) * i) / (pathPoints - 1);
      const l = look(pt);
      if (!l) continue;
      const visible =
        l.elevationDeg > 0 &&
        isSunlit(l.eci, pt) &&
        sunElevationDeg(observer, pt) < TWILIGHT_SUN_ELEVATION_DEG;
      path.push({
        timeMs: pt,
        azimuthDeg: l.azimuthDeg,
        elevationDeg: l.elevationDeg,
        rangeKm: l.rangeKm,
        visible,
      });
    }
    passes.push({
      aosMs: aos,
      tcaMs: tca,
      losMs: los,
      maxElevationDeg: tcaLook.elevationDeg,
      aosAzimuthDeg: aosLook.azimuthDeg,
      tcaAzimuthDeg: tcaLook.azimuthDeg,
      losAzimuthDeg: losLook.azimuthDeg,
      visible: path.some((p) => p.visible),
      startsInProgress,
      endsAfterWindow,
      path,
    });
  };

  while (t < endMs && passes.length < maxPasses) {
    const next = Math.min(t + stepMs, endMs);
    const cur = el(next);
    if (Number.isNaN(cur)) break; // z. B. Zerfall im Fenster: bisherige Überflüge liefern
    if (!inPass && cur > 0) {
      aos = bisectHorizon(el, t, next, false, tol);
      if (Number.isNaN(aos)) break;
      inPass = true;
      startsInProgress = false;
      coarseMaxT = next;
      coarseMax = cur;
    } else if (inPass && cur <= 0) {
      const los = bisectHorizon(el, t, next, true, tol);
      finish(los, false);
      inPass = false;
    } else if (inPass && cur > coarseMax) {
      coarseMax = cur;
      coarseMaxT = next;
    }
    t = next;
  }
  if (inPass && passes.length < maxPasses && t >= endMs) finish(endMs, true);
  return passes;
}
