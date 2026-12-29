#!/usr/bin/env node
/**
 * Zeigt, welche Quell-Repos der Projekt-Skills (.claude/skills/upstream.json) seit dem gepinnten Commit
 * neue Commits haben. Liest nur `git ls-remote` (keine Downloads, nichts wird ausgeführt).
 * Aktualisieren: .claude/skills/UPSTREAM.md, Abschnitt „Upstream aktualisieren“.
 *
 *   node scripts/check-skill-upstream.mjs           # Bericht, Exit 0
 *   node scripts/check-skill-upstream.mjs --strict  # Exit 1, wenn eine Quelle neuer ist
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const { sources } = JSON.parse(
  readFileSync(new URL('../.claude/skills/upstream.json', import.meta.url), 'utf8'),
);
const strict = process.argv.includes('--strict');
let outdated = 0;
let failed = 0;

for (const [name, s] of Object.entries(sources)) {
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(s.repo))
    throw new Error(`Ungültige Repo-URL für ${name}`);
  try {
    const out = execFileSync('git', ['ls-remote', '--', `${s.repo}.git`, 'HEAD'], {
      encoding: 'utf8',
      timeout: 30_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    const head = out.split(/\s/)[0];
    if (head === s.commit) {
      console.log(`aktuell   ${name} (${s.commit.slice(0, 7)})`);
    } else {
      outdated++;
      console.log(
        `neuer     ${name}: gepinnt ${s.commit.slice(0, 7)}, upstream ${head.slice(0, 7)} – ${s.repo}/compare/${s.commit}...${head}`,
      );
    }
  } catch (err) {
    failed++;
    console.error(
      `FEHLER    ${name}: ${
        String(err.stderr || err.message)
          .trim()
          .split('\n')[0]
      }`,
    );
  }
}

if (failed > 0) process.exit(2);
if (strict && outdated > 0) process.exit(1);
