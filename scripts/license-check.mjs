#!/usr/bin/env node
/** Prüft die Lizenzen der ausgelieferten Abhängigkeiten gegen die erlaubte Liste (SECURITY.md). */
import { readFileSync } from 'node:fs';

const ALLOWED = new Set(['MIT', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'ISC', 'MPL-2.0']);
const { exceptions } = JSON.parse(
  readFileSync(new URL('./license-exceptions.json', import.meta.url), 'utf8'),
);
const pending = [];
const file = process.argv[2] ?? 'apps/web/dist/licenses.txt';
const text = readFileSync(file, 'utf8');
const bad = [];
for (const m of text.matchAll(/^== (.+?) \((.+)\) ==$/gm)) {
  const [, pkg, expr] = m;
  // SPDX-Ausdruck: "A OR B" → mindestens eine erlaubt; "A AND B" → alle erlaubt
  const clean = expr.replace(/[()]/g, '');
  const ok = clean.includes(' OR ')
    ? clean.split(' OR ').some((l) => ALLOWED.has(l.trim()))
    : clean.split(' AND ').every((l) => ALLOWED.has(l.trim()));
  if (ok) continue;
  const name = pkg.slice(0, pkg.lastIndexOf('@'));
  const ex = exceptions.find((e) => e.package === name && e.license === expr);
  if (!ex) bad.push(`${pkg}: ${expr}`);
  else if (!ex.approvedBy) pending.push(`${pkg}: ${expr}`);
}
if (bad.length) {
  console.error(`Nicht freigegebene Lizenzen (Mensch fragen, SECURITY.md):\n${bad.join('\n')}`);
  process.exit(1);
}
if (pending.length) {
  // Dokumentierte, noch nicht von einem Menschen freigegebene Ausnahmen: sichtbar, aber nicht blockierend
  console.warn(
    `::warning::Lizenz-Ausnahmen warten auf menschliche Freigabe: ${pending.join('; ')}`,
  );
}
console.log('Lizenzprüfung ok');
