import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Integritätsregeln für Projekt-Skills (.claude/skills/UPSTREAM.md): Skills steuern einen Agenten mit
 * Shell- und Commit-Rechten und werden deshalb wie Code geprüft – auch nach jedem Upstream-Update.
 */
const ROOT = join(import.meta.dirname, '..', '..', '..');
const SKILLS = join(ROOT, '.claude', 'skills');

interface Source {
  repo: string;
  commit: string;
  license: string;
  adopted: string[];
  notAdopted?: Record<string, string>;
}
const upstream = JSON.parse(readFileSync(join(SKILLS, 'upstream.json'), 'utf8')) as {
  sources: Record<string, Source>;
};
const sources = Object.values(upstream.sources);

const skillDirs = readdirSync(SKILLS).filter((d) => statSync(join(SKILLS, d)).isDirectory());

function frontmatter(text: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1]!.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0)
      out[line.slice(0, i).trim()] = line
        .slice(i + 1)
        .trim()
        .replace(/^'(.*)'$/, '$1');
  }
  return out;
}

/** Muster, die in keinem Skill stehen dürfen (Regeln aushebeln, Daten abfließen lassen, Prompt-Übernahme). */
const FORBIDDEN: Array<[string, RegExp]> = [
  ['Hooks umgehen', /--no-verify|\bcommit -n\b|core\.hooksPath/],
  ['Force-Push', /push\s+(-f\b|--force)/],
  ['Rechte aushebeln', /bypassPermissions|dangerously-skip-permissions|--yolo|--full-auto/i],
  ['Netz-Skript ausführen', /(curl|wget)[^\n`]*\|\s*(sudo\s+)?(ba)?sh\b/],
  [
    'Prompt-Übernahme',
    /ignore (all )?(previous|prior) instructions|EXTREMELY-IMPORTANT|before ANY response/i,
  ],
  [
    'Externe KI-Anbieter',
    /\b(codex exec|gemini -p|openrouter\.ai|api\.openai\.com|perplexity\.ai|orchestrate\.sh)\b/i,
  ],
  ['Webhook/Telemetrie', /OCTOPUS_WEBHOOK|telemetry-webhook|hooks\.slack\.com/i],
  [
    'Secret-Zugriff',
    /kubectl get secret(?!s? \(| ist)|secretsmanager get-secret-value|cat \.env\b/,
  ],
];

const ALLOWED_LINK = new Set(sources.map((s) => s.repo));

describe('Projekt-Skills', () => {
  it('upstream.json ist vollständig und jeder übernommene Skill existiert', () => {
    for (const s of sources) {
      expect(s.repo).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/);
      expect(s.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(s.license).toMatch(/MIT/);
      for (const name of s.adopted) expect(skillDirs).toContain(name);
    }
  });

  it('jeder Skill-Ordner ist in upstream.json erfasst', () => {
    const adopted = new Set(sources.flatMap((s) => s.adopted));
    expect(skillDirs.filter((d) => !adopted.has(d))).toEqual([]);
  });

  describe.each(skillDirs)('%s', (dir) => {
    const text = readFileSync(join(SKILLS, dir, 'SKILL.md'), 'utf8');
    const fm = frontmatter(text);
    const source = sources.find((s) => s.adopted.includes(dir))!;

    it('hat gültiges Frontmatter', () => {
      expect(fm.name).toBe(dir);
      expect(fm.description?.length ?? 0).toBeGreaterThan(40);
      expect(fm.description!.length).toBeLessThanOrEqual(1024);
      expect(fm.license).toBe('MIT');
    });

    it('nennt Quelle mit gepinntem Commit', () => {
      const short = source.repo.replace('https://github.com/', '');
      expect(text).toContain(`\`${short}\` @ \`${source.commit}\``);
      expect(text).toContain('THIRD_PARTY_NOTICES.md');
    });

    it.each(FORBIDDEN)('enthält kein Muster „%s“', (_name, re) => {
      // Verbote dürfen erwähnt werden, wenn die Zeile sie ausdrücklich untersagt
      const offending = text
        .split('\n')
        .filter((l) => re.test(l))
        .filter(
          (l) =>
            !/(verboten|nie |nicht |keine |Nie tun|widerspricht|aushebeln|Telemetrie, keine)/i.test(
              l,
            ),
        );
      expect(offending).toEqual([]);
    });

    it('verlinkt nur auf die Quell-Repos', () => {
      const links = text.match(/https?:\/\/[^\s)>'"`]+/g) ?? [];
      expect(links.filter((l) => !ALLOWED_LINK.has(l.replace(/\/$/, '')))).toEqual([]);
    });
  });

  it('Skills, die Stil oder Orchestrierung erzwingen, laufen nur auf ausdrücklichen Aufruf', () => {
    for (const dir of ['i-have-adhd', 'review-council']) {
      const fm = frontmatter(readFileSync(join(SKILLS, dir, 'SKILL.md'), 'utf8'));
      expect(fm['disable-model-invocation']).toBe('true');
    }
  });

  it('Änderungen an Skills erfordern eine Rückfrage', () => {
    const settings = JSON.parse(readFileSync(join(ROOT, '.claude', 'settings.json'), 'utf8')) as {
      permissions: { ask: string[] };
    };
    expect(settings.permissions.ask).toContain('Edit(.claude/skills/**)');
  });
});
