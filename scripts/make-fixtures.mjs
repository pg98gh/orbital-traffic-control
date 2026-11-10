#!/usr/bin/env node
/**
 * Erzeugt SYNTHETISCHE OMM-Fixtures (CelesTrak-JSON-Format) für Tests, lokale Entwicklung und E2E.
 * Die Bahnelemente sind plausibel, aber erfunden (außer den ISS-Beispielelementen). Diese Daten
 * dürfen niemals als echte Daten an Nutzer ausgeliefert werden.
 *
 *   node scripts/make-fixtures.mjs --out <dir> [--epoch now|ISO]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const out = arg('out');
if (!out) {
  console.error('--out fehlt');
  process.exit(2);
}
const epochArg = arg('epoch', '2026-11-01T12:00:00');
const baseMs =
  epochArg === 'now' ? Date.now() - 3_600_000 : Date.parse(`${epochArg.replace(/Z$/, '')}Z`);

// Deterministischer PRNG (mulberry32)
let seed = 0x5eed;
const rand = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const r = (min, max) => min + rand() * (max - min);
const epoch = (offsetH = 0) =>
  new Date(baseMs - offsetH * 3_600_000).toISOString().replace('Z', '');

function omm(id, name, cospar, el) {
  return {
    OBJECT_NAME: name,
    OBJECT_ID: cospar,
    EPOCH: epoch(el.ageH ?? r(0, 20)),
    MEAN_MOTION: el.mm,
    ECCENTRICITY: el.e,
    INCLINATION: el.i,
    RA_OF_ASC_NODE: el.raan ?? r(0, 360),
    ARG_OF_PERICENTER: el.argp ?? r(0, 360),
    MEAN_ANOMALY: el.ma ?? r(0, 360),
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: 'U',
    NORAD_CAT_ID: id,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: Math.floor(r(100, 50000)),
    BSTAR: el.bstar ?? r(1e-5, 5e-4),
    MEAN_MOTION_DOT: el.ndot ?? r(0, 5e-5),
    MEAN_MOTION_DDOT: 0,
  };
}

const groups = {};
groups.stations = [
  omm(25544, 'ISS (ZARYA)', '1998-067A', {
    mm: 15.50103472,
    e: 0.0006703,
    i: 51.6416,
    raan: 247.4627,
    argp: 130.536,
    ma: 325.0288,
    ageH: 2,
    bstar: 0.0001027,
    ndot: 0.00016717,
  }),
  omm(48274, 'CSS (TIANHE)', '2021-035A', { mm: 15.6, e: 0.0004, i: 41.47, bstar: 0.0002 }),
  omm(49044, 'ISS (NAUKA)', '1998-067UL', {
    mm: 15.50103472,
    e: 0.0006703,
    i: 51.6416,
    raan: 247.4627,
    argp: 130.536,
    ma: 325.0,
    ageH: 2,
  }),
];
groups.starlink = [];
for (let k = 0; k < 240; k++) {
  groups.starlink.push(
    omm(44000 + k * 7, `STARLINK-${1000 + k}`, `2019-074${String.fromCharCode(65 + (k % 26))}`, {
      mm: r(15.05, 15.35),
      e: r(0.0001, 0.0003),
      i: [53, 53.2, 70, 97.6][k % 4],
    }),
  );
}
groups.gnss = [];
for (let k = 0; k < 31; k++) {
  groups.gnss.push(
    omm(24876 + k * 37, `GPS BIIR-${k + 2} (PRN ${String(k + 1).padStart(2, '0')})`, `1997-035A`, {
      mm: r(2.0055, 2.0057),
      e: r(0.002, 0.015),
      i: r(54, 56),
      bstar: 0,
      ndot: 0,
    }),
  );
}
for (let k = 0; k < 24; k++) {
  groups.gnss.push(
    omm(37846 + k * 11, `GSAT0${100 + k} (GALILEO ${k + 1})`, `2011-060A`, {
      mm: r(1.7047, 1.7049),
      e: r(0.0001, 0.0006),
      i: r(55, 57),
      bstar: 0,
      ndot: 0,
    }),
  );
}
groups.weather = [
  omm(41866, 'GOES 16', '2016-071A', { mm: 1.00271, e: 0.0001, i: 0.05, bstar: 0, ndot: 0 }),
  omm(43226, 'GOES 17', '2018-022A', { mm: 1.00272, e: 0.0001, i: 0.06, bstar: 0, ndot: 0 }),
  omm(38771, 'METOP-B', '2012-049A', { mm: 14.2148, e: 0.0002, i: 98.7 }),
  omm(43689, 'METOP-C', '2018-087A', { mm: 14.2149, e: 0.0002, i: 98.7 }),
  omm(37849, 'SUOMI NPP', '2011-061A', { mm: 14.1955, e: 0.0001, i: 98.73 }),
  omm(40069, 'METEOR-M 2', '2014-037A', { mm: 14.2064, e: 0.0005, i: 98.5 }),
];
groups.active = [
  ...groups.stations,
  ...groups.starlink.slice(0, 100),
  ...groups.gnss.slice(0, 10),
  ...groups.weather,
];
for (let k = 0; k < 300; k++) {
  const leo = k % 3 !== 0;
  groups.active.push(
    omm(
      20000 + k * 13,
      leo ? `SAT-${k} ` : `COMSAT ${k}`,
      `2000-001A`,
      leo
        ? { mm: r(13.5, 15.6), e: r(0.0001, 0.02), i: r(0, 100) }
        : { mm: r(1.0026, 1.0028), e: r(0.0001, 0.001), i: r(0, 5), bstar: 0, ndot: 0 },
    ),
  );
}
for (let k = 0; k < 40; k++) {
  groups.active.push(
    omm(30000 + k * 17, `SL-${k % 20} R/B`, '1990-001B', {
      mm: r(12, 15.2),
      e: r(0.001, 0.08),
      i: r(50, 99),
    }),
  );
}
groups.active.push(omm(270001, 'NEWSAT-6DIGIT', '2026-150A', { mm: 15.2, e: 0.0012, i: 97.4 }));
groups.active.push(
  omm(41000, 'MOLNIYA 1-93', '2004-005A', {
    mm: 2.00635,
    e: 0.72,
    i: 63.2,
    argp: 270,
    bstar: 0,
    ndot: 0,
  }),
);

const debris = (prefix, base, n, i) => {
  const list = [];
  for (let k = 0; k < n; k++)
    list.push(
      omm(base + k * 3, `${prefix} DEB`, '2007-001ABC', {
        mm: r(14.0, 15.8),
        e: r(0.0005, 0.03),
        i: r(i - 0.5, i + 0.5),
      }),
    );
  return list;
};
groups['cosmos-1408-debris'] = debris('COSMOS 1408', 49863, 80, 82.6);
groups['fengyun-1c-debris'] = debris('FENGYUN 1C', 29700, 160, 98.8);
groups['iridium-33-debris'] = debris('IRIDIUM 33', 33780, 60, 86.4);
groups['cosmos-2251-debris'] = debris('COSMOS 2251', 34430, 90, 74.0);

mkdirSync(out, { recursive: true });
let total = 0;
for (const [g, list] of Object.entries(groups)) {
  writeFileSync(join(out, `${g}.json`), JSON.stringify(list));
  total += list.length;
}
console.log(
  `Fixtures geschrieben: ${out} (${Object.keys(groups).length} Gruppen, ${total} Datensätze, Epoche ~${epoch(0)}Z)`,
);
