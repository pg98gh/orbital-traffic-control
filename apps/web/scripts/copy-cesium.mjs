#!/usr/bin/env node
/**
 * Kopiert die statischen Cesium-Assets (Workers, ThirdParty, Assets, Widgets) in einen versionierten
 * Pfad unter public/, damit sie selbst ausgeliefert werden (keine fremden CDNs) und dauerhaft
 * gecacht werden können (neue Version = neuer Pfad).
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const engine = join(here, '..', 'node_modules', '@cesium', 'engine');
const { version } = JSON.parse(readFileSync(join(engine, 'package.json'), 'utf8'));
const target = join(here, '..', 'public', 'cesium');
const dest = join(target, version);
if (existsSync(dest)) process.exit(0);
rmSync(target, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
for (const dir of ['Workers', 'ThirdParty', 'Assets', 'Widgets']) {
  cpSync(join(engine, 'Build', dir), join(dest, dir), { recursive: true });
}
console.log(`Cesium-Assets ${version} → public/cesium/${version}`);
