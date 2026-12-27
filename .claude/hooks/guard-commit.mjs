#!/usr/bin/env node
/**
 * PreToolUse-Hook (Bash): Secret-Scan vor jedem `git commit` (SECURITY.md: keine Secrets in Commits).
 *  1. Verbotene Dateien im Commit (.env*, .dev.vars, Schlüssel, Kubeconfig, tfstate …)
 *  2. gitleaks auf den Staging-Bereich, falls installiert (`gitleaks git --staged`)
 *  3. sonst/zusätzlich: eingebaute Muster für die häufigsten Token-Formate in hinzugefügten Zeilen
 * Bewusste Ausnahme in einer Zeile: Kommentar `gitleaks:allow` (wie bei gitleaks, Begründung im PR).
 * CI prüft unabhängig davon die gesamte Historie mit gitleaks (ci.yml).
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { block, commands, gitArgs, isSecretPath, prog, readHookInput } from './lib/shell.mjs';

/** Muster: Name → Regex (nur auf hinzugefügte Zeilen angewendet). */
export const SECRET_PATTERNS = [
  ['Private Key', /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/],
  ['AWS Access Key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['AWS Secret Key', /aws_secret_access_key\s*[:=]\s*['"]?[A-Za-z0-9/+=]{40}/i],
  ['GitHub Token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  ['GitLab Token', /\bglpat-[A-Za-z0-9_-]{20,}\b/],
  ['Slack Token', /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  [
    'Slack/Teams/Discord Webhook',
    /https:\/\/(?:hooks\.slack\.com\/services\/T[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+|[a-z0-9-]+\.webhook\.office\.com\/\S+|discord(?:app)?\.com\/api\/webhooks\/\d+\/\S+)/,
  ],
  ['Anthropic/OpenAI Key', /\b(?:sk-ant-[A-Za-z0-9_-]{20,}|sk-(?:proj-)?[A-Za-z0-9]{32,})\b/],
  ['Google API Key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Stripe Key', /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/],
  ['npm Token', /\bnpm_[A-Za-z0-9]{36}\b/],
  [
    'Kubeconfig-Zugangsdaten',
    /\b(?:client-key-data|client-certificate-data|token):\s*[A-Za-z0-9+/=._-]{40,}/,
  ],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['Passwort in URL', /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s:@]{6,}@[^/\s]+/i],
];

/** Prüft hinzugefügte Zeilen eines Unified-Diffs; liefert Befunde „Datei:Muster“. */
export function scanDiff(diff) {
  const findings = [];
  let file = '';
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line.replace(/^\+\+\+ (b\/)?/, '');
      continue;
    }
    if (!line.startsWith('+') || line.includes('gitleaks:allow')) continue;
    for (const [name, re] of SECRET_PATTERNS) {
      if (re.test(line)) findings.push(`${file}: ${name}`);
    }
  }
  return [...new Set(findings)];
}

/** true, wenn ein Kommando (auch hinter Wrappern) `git commit` ausführt; liefert dessen Tokens. */
export function findCommit(command) {
  const t = commands(command).find((x) => prog(x) === 'git' && gitArgs(x)[0] === 'commit');
  return t ? gitArgs(t) : undefined;
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function hasGitleaks() {
  try {
    execFileSync('gitleaks', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Prüft den Commit, den `tokens` erzeugen würde. Liefert Fehlermeldung oder null. */
export function checkCommit(tokens, cwd) {
  const all = tokens
    .slice(1)
    .some((a) => a === '-a' || a === '--all' || /^-[a-zA-Z]*a[a-zA-Z]*$/.test(a));
  // Mit -a gehen auch geänderte, nicht gestagte Dateien in den Commit
  const range = all ? ['HEAD'] : ['--cached'];
  const files = git(['diff', ...range, '--name-only', '--diff-filter=ACMR'], cwd)
    .split('\n')
    .filter(Boolean);
  const bad = files.filter((f) => isSecretPath(f));
  if (bad.length > 0)
    return `Verbotene Dateien im Commit: ${bad.join(', ')} (Secrets gehören nie ins Repo).`;
  if (!all && hasGitleaks()) {
    try {
      execFileSync(
        'gitleaks',
        ['git', '--staged', '--redact', '--no-banner', '--config', '.gitleaks.toml', '.'],
        { cwd, stdio: 'pipe' },
      );
    } catch (err) {
      return `gitleaks hat im Staging-Bereich Secrets gefunden:\n${String(err.stdout ?? '').slice(0, 2000)}`;
    }
  }
  const findings = scanDiff(
    git(['diff', ...range, '-U0', '--no-color', '--diff-filter=ACMR'], cwd),
  );
  if (findings.length > 0) {
    return `Mögliche Secrets im Commit:\n- ${findings.join('\n- ')}\nEntfernen (und das Secret rotieren lassen) oder bei Fehlalarm die Zeile mit „gitleaks:allow“ markieren und begründen.`;
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const input = await readHookInput();
    const command = input?.tool_input?.command;
    const tokens = typeof command === 'string' ? findCommit(command) : undefined;
    if (tokens) {
      const reason = checkCommit(
        tokens,
        input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd(),
      );
      if (reason) block(`Blockiert durch .claude/hooks/guard-commit.mjs: ${reason}`);
    }
  } catch (err) {
    block(
      `guard-commit.mjs konnte den Commit nicht prüfen (${err?.message ?? err}) – Commit blockiert.`,
    );
  }
}
