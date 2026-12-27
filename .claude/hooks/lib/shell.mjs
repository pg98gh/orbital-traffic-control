/**
 * Minimale Shell-Zerlegung für die PreToolUse-Hooks: genug, um Wrapper (`sudo`, `env X=1`,
 * `bash -c "…"`, `cd x && …`) zu durchschauen, ohne harmlose Texte wie `grep "kubectl apply"`
 * zu blockieren. Kein vollständiger Shell-Parser – im Zweifel lieber blockieren (Hook-Regeln).
 */

/** Zerlegt in Befehlssegmente an ; && || | & Zeilenumbrüchen, $( … ) und Backticks (außerhalb von Quotes). */
export function splitSegments(command) {
  const segments = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === '\\' && quote === '"' && i + 1 < command.length) {
        current += c + command[++i];
        continue;
      }
      if (c === quote) quote = null;
      current += c;
      continue;
    }
    if (c === '\\' && i + 1 < command.length) {
      current += c + command[++i];
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      current += c;
      continue;
    }
    const two = command.slice(i, i + 2);
    if (two === '$(' || two === '<(' || two === '>(') {
      segments.push(current);
      current = '';
      i++;
      continue;
    }
    if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '`' || c === ')' || c === '(') {
      segments.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  segments.push(current);
  return segments.map((s) => s.trim()).filter(Boolean);
}

/** Zerlegt ein Segment in Wörter (Quotes entfernt, Escapes aufgelöst). */
export function tokenize(segment) {
  const tokens = [];
  let current = '';
  let has = false;
  let quote = null;
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < segment.length) current += segment[++i];
      else current += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      has = true;
      continue;
    }
    if (c === '\\' && i + 1 < segment.length) {
      current += segment[++i];
      has = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (has || current) tokens.push(current);
      current = '';
      has = false;
      continue;
    }
    current += c;
    has = true;
  }
  if (has || current) tokens.push(current);
  return tokens;
}

const WRAPPERS = new Set([
  'sudo',
  'doas',
  'env',
  'command',
  'exec',
  'nohup',
  'time',
  'builtin',
  'xargs',
]);
const WRAPPERS_WITH_ARG = new Set(['timeout', 'nice', 'ionice', 'stdbuf']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);

/**
 * Entfernt Heredoc-Inhalte (Commit-Nachrichten, Dateiinhalte, Python-Skripte): Text, kein Befehl.
 * Ausnahme: Heredocs, die eine Shell ausführt (`bash <<EOF`, `ssh host <<EOF`), bleiben stehen.
 */
export function stripHeredocs(command) {
  const lines = command.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    out.push(line);
    const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(line);
    if (!m) continue;
    const before = tokenize(line.slice(0, m.index).split(/[;&|]/).pop() ?? '');
    const target = (
      before.find((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x) && !WRAPPERS.has(x)) ?? ''
    )
      .split('/')
      .pop();
    const executes = SHELLS.has(target) || target === 'ssh' || target === 'eval';
    let j = i + 1;
    while (j < lines.length && lines[j].replace(/^\t+/, '') !== m[2]) {
      if (executes) out.push(lines[j]);
      j++;
    }
    i = j; // Endmarke selbst überspringen; danach weiter mit der nächsten Zeile
  }
  return out.join('\n');
}

/**
 * Liefert alle „echten“ Befehle (Token-Listen) eines Kommandos: Wrapper und Variablenzuweisungen
 * werden entfernt, `bash -c "…"`/`eval "…"` rekursiv ausgewertet.
 */
export function commands(command, depth = 0) {
  const out = [];
  for (const segment of splitSegments(stripHeredocs(command))) {
    let t = tokenize(segment);
    for (;;) {
      if (t.length === 0) break;
      const head = t[0];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(head)) t = t.slice(1);
      else if (WRAPPERS.has(head)) {
        t = t.slice(1);
        while (t[0]?.startsWith('-')) t = t.slice(1); // Optionen von sudo/env/xargs
      } else if (WRAPPERS_WITH_ARG.has(head)) {
        t = t.slice(1);
        while (t[0]?.startsWith('-')) t = t.slice(1);
        t = t.slice(1); // Dauer/Priorität
      } else break;
    }
    if (t.length === 0) continue;
    const base = t[0].split('/').pop();
    if (depth < 4 && SHELLS.has(base)) {
      // -c auch in kombinierten Optionen (bash -lc, sh -ec, -xc …)
      const ci = t.findIndex((x, i) => i > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(x));
      if (ci !== -1 && t[ci + 1] !== undefined) {
        out.push(...commands(t[ci + 1], depth + 1));
        continue;
      }
    }
    if (depth < 4 && base === 'eval') {
      out.push(...commands(t.slice(1).join(' '), depth + 1));
      continue;
    }
    out.push(t);
  }
  return out;
}

const GIT_GLOBAL_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

/** git-Tokens ohne globale Optionen (-C dir, -c key=val …): Subkommando steht an Index 0. */
export function gitArgs(t) {
  let i = 1;
  while (i < t.length && t[i].startsWith('-')) i += GIT_GLOBAL_WITH_VALUE.has(t[i]) ? 2 : 1;
  return t.slice(i);
}

const SECRET_NAMES = new Set([
  '.dev.vars',
  'kubeconfig',
  'credentials',
  'terraform.tfstate',
  'terraform.tfstate.backup',
]);
const SECRET_EXT = new Set(['pem', 'key', 'p12', 'pfx', 'tfvars', 'tfstate', 'kubeconfig']);
const SECRET_DIRS = new Set(['.kube', '.aws', '.ssh']);
const ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template']);

/** true für Dateien/Verzeichnisse mit Zugangsdaten (.env*, Schlüssel, Kubeconfig, ~/.aws …). */
export function isSecretPath(path) {
  const parts = path.replace(/^~/, '').split('/').filter(Boolean);
  const name = parts.at(-1) ?? '';
  if (parts.some((p) => SECRET_DIRS.has(p))) return true;
  if (name === 'config.json' && parts.at(-2) === '.docker') return true;
  if (name === 'settings.local.json' && parts.at(-2) === '.claude') return true;
  if ((name === '.env' || name.startsWith('.env.')) && !ENV_TEMPLATES.has(name)) return true;
  if (SECRET_NAMES.has(name) || /^id_(rsa|ed25519|ecdsa)/.test(name)) return true;
  const dot = name.lastIndexOf('.');
  return dot > 0 && SECRET_EXT.has(name.slice(dot + 1));
}

/** Programmname ohne Pfad. */
export const prog = (tokens) => (tokens[0] ?? '').split('/').pop();

/** Liest das Hook-Eingabe-JSON von stdin. */
export async function readHookInput() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

/** Blockiert den Tool-Aufruf (Exit 2: Meldung geht an Claude, Befehl wird nicht ausgeführt). */
export function block(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}
