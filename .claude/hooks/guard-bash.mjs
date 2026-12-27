#!/usr/bin/env node
/**
 * PreToolUse-Hook (Bash): blockiert Production-Eingriffe, Secret-Zugriffe und destruktive Befehle –
 * auch dann, wenn sie hinter Wrappern stehen, die die `deny`-Muster in settings.json nicht erkennen
 * (`cd x && kubectl delete …`, `sudo helm upgrade …`, `bash -c "git push --force"`).
 * Regeln aus CLAUDE.md („Was du NICHT ohne ausdrückliche Bestätigung des Menschen tust“) und SECURITY.md.
 * Ein Mensch kann jeden blockierten Befehl selbst ausführen.
 */
import { fileURLToPath } from 'node:url';
import { block, commands, gitArgs, isSecretPath, prog, readHookInput } from './lib/shell.mjs';

/** Production-Namespace (Helm-Values production); Staging heißt otc-staging. */
const PROD_NAMESPACE = 'otc';

const KUBECTL_MUTATING = new Set([
  'apply',
  'create',
  'edit',
  'patch',
  'replace',
  'delete',
  'scale',
  'autoscale',
  'drain',
  'cordon',
  'uncordon',
  'taint',
  'label',
  'annotate',
  'set',
  'run',
  'expose',
  'cp',
  'exec',
  'attach',
  'debug',
  'port-forward',
  'proxy',
]);
const KUBECTL_FLAGS_WITH_VALUE = new Set([
  '-n',
  '--namespace',
  '--context',
  '--kubeconfig',
  '--cluster',
  '--user',
  '-s',
  '--server',
  '--token',
  '-l',
  '--selector',
  '-o',
  '--output',
  '-f',
  '--filename',
  '--as',
  '--as-group',
]);
const HELM_BLOCKED = new Set([
  'install',
  'upgrade',
  'uninstall',
  'delete',
  'rollback',
  'push',
  'registry',
  'plugin',
  'get',
]);
const HELM_FLAGS_WITH_VALUE = new Set([
  '-n',
  '--namespace',
  '--kube-context',
  '--kubeconfig',
  '-f',
  '--values',
  '--set',
  '--version',
  '--repo',
]);
const AWS_MUTATING = new Set([
  'delete',
  'terminate',
  'stop',
  'start',
  'reboot',
  'modify',
  'create',
  'put',
  'update',
  'run',
  'authorize',
  'revoke',
  'attach',
  'detach',
  'associate',
  'disassociate',
  'replace',
  'change',
  'import',
  'restore',
  'tag',
  'untag',
  'reset',
  'disable',
  'enable',
  'register',
  'deregister',
  'release',
  'allocate',
  'send',
]);
const LOAD_TOOLS = new Set([
  'k6',
  'ab',
  'hey',
  'wrk',
  'vegeta',
  'autocannon',
  'artillery',
  'siege',
  'bombardier',
  'oha',
]);
const DOWNLOADERS = new Set(['curl', 'wget']);
const INTERPRETERS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'python',
  'python3',
  'node',
  'perl',
  'ruby',
]);
const READERS = new Set([
  'cat',
  'less',
  'more',
  'head',
  'tail',
  'bat',
  'grep',
  'rg',
  'egrep',
  'sed',
  'awk',
  'cut',
  'sort',
  'uniq',
  'base64',
  'xxd',
  'od',
  'hexdump',
  'strings',
  'source',
  '.',
  'cp',
  'mv',
  'scp',
  'rsync',
  'tar',
  'zip',
  'nl',
  'tac',
  'jq',
  'yq',
  'python',
  'python3',
  'node',
  'openssl',
  'curl',
  'wget',
  'nc',
  'diff',
]);

/** Erstes Nicht-Flag-Argument (Subkommando) und Wert eines Flags. */
function positional(tokens, flagsWithValue) {
  const args = [];
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.startsWith('-')) {
      if (!t.includes('=') && flagsWithValue.has(t)) i++;
      continue;
    }
    args.push(t);
  }
  return args;
}
function flagValue(tokens, names) {
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    for (const n of names) {
      if (t === n) return tokens[i + 1];
      if (t.startsWith(`${n}=`)) return t.slice(n.length + 1);
    }
  }
  return undefined;
}

function checkKubectl(t) {
  const args = positional(t, KUBECTL_FLAGS_WITH_VALUE);
  const sub = args[0];
  if (!sub) return null;
  if (KUBECTL_MUTATING.has(sub)) {
    return `kubectl ${sub} verändert Cluster-Ressourcen oder öffnet Zugriff in Pods. Deployments laufen über CI (deploy-staging.yml/release.yml), Betriebsaktionen nur durch einen Menschen (CLAUDE.md).`;
  }
  if (sub === 'rollout' && !['status', 'history'].includes(args[1] ?? '')) {
    return `kubectl rollout ${args[1] ?? ''} verändert Deployments – nur durch einen Menschen.`;
  }
  if (
    (sub === 'get' || sub === 'describe') &&
    args.slice(1).some((a) => /(^|,|\/)secrets?($|,|\/)/.test(a))
  ) {
    return 'Secrets lesen ist verboten (CLAUDE.md: „Secrets anlegen, rotieren oder auslesen“ nur durch Menschen).';
  }
  if (sub === 'config' && args[1] === 'view' && t.includes('--raw')) {
    return 'kubectl config view --raw gibt Zugangsdaten aus.';
  }
  if (
    sub === 'config' &&
    ['set-credentials', 'set-cluster', 'set-context', 'use-context', 'delete-context'].includes(
      args[1] ?? '',
    )
  ) {
    return `kubectl config ${args[1]} ändert die Cluster-Zugangsdaten/den Kontext – nur durch einen Menschen.`;
  }
  return null;
}

function checkHelm(t) {
  const args = positional(t, HELM_FLAGS_WITH_VALUE);
  const sub = args[0];
  if (sub && HELM_BLOCKED.has(sub)) {
    return sub === 'get'
      ? 'helm get zeigt Release-Werte inkl. Secrets (z. B. Alarm-Webhook) – verboten.'
      : `helm ${sub} verändert Releases/Registries. Deployments nur über CI mit Freigabe (DEPLOYMENT.md).`;
  }
  return null;
}

function checkGit(t) {
  const args = gitArgs(t);
  const sub = args[0];
  const globals = t.slice(1, t.length - args.length);
  if (globals.some((g, i) => g === '-c' && /^core\.hookspath=/i.test(globals[i + 1] ?? ''))) {
    return 'git -c core.hooksPath=… deaktiviert Hooks.';
  }
  if (sub === 'push') {
    const rest = args.slice(1);
    if (rest.some((a) => /^--force/.test(a) || a === '-f' || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a))) {
      return 'Force-Push ist verboten (CLAUDE.md).';
    }
    if (
      rest.some((a) =>
        ['--mirror', '--delete', '-d', '--prune', '--tags', '--follow-tags'].includes(a),
      )
    ) {
      return 'git push mit --mirror/--delete/--prune/--tags ist verboten (Tags lösen das Production-Release aus).';
    }
    const refs = rest.filter((a) => !a.startsWith('-')).slice(1);
    if (refs.some((r) => r.startsWith('+'))) return 'Force-Push per „+refspec“ ist verboten.';
    if (refs.some((r) => r.startsWith(':')))
      return 'Löschen entfernter Branches/Tags ist verboten.';
    if (refs.some((r) => /^(refs\/tags\/|v\d)/.test(r.split(':').pop() ?? ''))) {
      return 'Tag-Push löst release.yml (Production) aus – nur durch einen Menschen.';
    }
  }
  if (
    sub === 'commit' &&
    args.slice(1).some((a) => a === '--no-verify' || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a))
  ) {
    return 'git commit --no-verify/-n umgeht die Prüf-Hooks.';
  }
  if (sub === 'filter-branch' || sub === 'filter-repo')
    return 'History umschreiben ist verboten (CLAUDE.md).';
  if (sub === 'update-ref' && args.includes('-d')) return 'Refs löschen ist verboten.';
  if (sub === 'config' && args.some((a) => /^core\.hooksPath$/i.test(a)))
    return 'core.hooksPath ändern deaktiviert Hooks.';
  return null;
}

function checkGh(t) {
  const args = t.slice(1).filter((a) => !a.startsWith('-'));
  const [a, b] = args;
  if (a === 'secret' || (a === 'variable' && b !== 'list' && b !== 'get')) {
    return 'GitHub-Secrets/-Variablen verwalten nur Menschen (CLAUDE.md).';
  }
  if (a === 'repo' && ['delete', 'archive', 'rename', 'edit'].includes(b ?? ''))
    return `gh repo ${b} ist verboten.`;
  if (a === 'pr' && b === 'merge') return 'PRs merged nur ein Mensch.';
  if (a === 'pr' && b === 'review' && t.some((x) => x === '--approve' || x === '-a'))
    return 'PRs genehmigt nur ein Mensch.';
  if (a === 'release' && ['create', 'delete', 'edit', 'upload'].includes(b ?? ''))
    return 'Releases erstellt nur ein Mensch (Production).';
  if (a === 'workflow' && b === 'run' && t.some((x) => /release/.test(x)))
    return 'Release-Workflow startet nur ein Mensch.';
  if (a === 'api') {
    const method = flagValue(t, ['-X', '--method'])?.toUpperCase();
    if (method === 'DELETE' || method === 'PUT') return `gh api ${method} ist verboten.`;
    if (
      t.some((x) =>
        /\/(actions\/secrets|actions\/variables|environments\/[^/]+\/secrets|branches\/[^/]+\/protection|hooks|keys)\b/.test(
          x,
        ),
      ) &&
      method &&
      method !== 'GET'
    ) {
      return 'Änderungen an Secrets, Branch-Schutz, Webhooks oder Deploy-Keys nur durch Menschen.';
    }
  }
  return null;
}

function checkAws(t) {
  const args = t.slice(1).filter((a) => !a.startsWith('-'));
  const [service, action = ''] = args;
  if (action.includes('-') && AWS_MUTATING.has(action.split('-')[0]))
    return `aws ${service} ${action} verändert AWS-Ressourcen (Production) – nur durch einen Menschen.`;
  if (service === 'secretsmanager' && action === 'get-secret-value')
    return 'Secrets lesen ist verboten.';
  if (service === 'ssm' && /^get-parameters?/.test(action) && t.includes('--with-decryption'))
    return 'Secrets lesen ist verboten.';
  if (service === 'iam' || service === 'sts') return `aws ${service} nur durch einen Menschen.`;
  return null;
}

function checkOps(t) {
  // deploy/scripts/otc-ops.sh <namespace> <release> <befehl>
  const [ns, , cmd] = t.slice(1);
  if (ns === PROD_NAMESPACE && cmd !== 'status') {
    return `otc-ops.sh ${cmd ?? ''} im Production-Namespace „${PROD_NAMESPACE}“ führt nur ein Mensch aus (OPERATIONS.md).`;
  }
  return null;
}

function checkDocker(t) {
  const args = t.slice(1);
  if (
    args.some(
      (a) =>
        a === '--privileged' ||
        /^--(pid|ipc|uts|userns)=host$/.test(a) ||
        /^--cap-add(=|$)/.test(a),
    )
  ) {
    return 'Privilegierte Container (--privileged, Host-Namespaces, --cap-add) sind verboten.';
  }
  if (
    args.some(
      (a) =>
        /(^|:)\/var\/run\/docker\.sock/.test(a) || /^\/:/.test(a) || /(^|,)src=\/(,|$)/.test(a),
    )
  ) {
    return 'Docker-Socket oder Host-Root in Container mounten ist verboten.';
  }
  const sub = args.find((a) => !a.startsWith('-'));
  if (sub === 'push' || (sub === 'buildx' && args.includes('--push')))
    return 'Images veröffentlicht nur CI (GHCR, deploy-staging.yml/release.yml).';
  if (sub === 'login') return 'Registry-Logins nur durch einen Menschen (Secrets).';
  return null;
}

function checkRm(t) {
  const flags = t
    .slice(1)
    .filter((a) => a.startsWith('-'))
    .join('');
  if (!/r/i.test(flags)) return null;
  const targets = t.slice(1).filter((a) => !a.startsWith('-'));
  if (targets.some((a) => /^(\/|~\/?|\$HOME\/?|\.\.?\/?|\*|\/\*|\.git\/?)$/.test(a))) {
    return `rm -r auf „${targets.join(' ')}“ ist zu weitreichend.`;
  }
  return null;
}

/** Prüft ein Bash-Kommando; liefert eine Begründung, wenn es blockiert werden muss, sonst null. */
export function check(command) {
  const cmds = commands(command);
  // curl … | sh, bash <(curl …), wget -O- … | sudo bash: Downloader direkt neben einem Interpreter
  for (let i = 0; i < cmds.length; i++) {
    if (
      DOWNLOADERS.has(prog(cmds[i])) &&
      [cmds[i - 1], cmds[i + 1]].some((n) => n && INTERPRETERS.has(prog(n)))
    ) {
      return 'Skripte aus dem Netz direkt ausführen (curl | sh) ist verboten.';
    }
  }
  for (const t of cmds) {
    const p = prog(t);
    let reason = null;
    if (p === 'kubectl' || p === 'k3s' || p === 'oc')
      reason = checkKubectl(p === 'k3s' && t[1] === 'kubectl' ? t.slice(1) : t);
    else if (p === 'helm') reason = checkHelm(t);
    else if (p === 'git') reason = checkGit(t);
    else if (p === 'gh') reason = checkGh(t);
    else if (p === 'aws') reason = checkAws(t);
    else if (p === 'otc-ops.sh') reason = checkOps(t);
    else if (p === 'docker' || p === 'podman') reason = checkDocker(t);
    else if (p === 'rm') reason = checkRm(t);
    else if (p === 'wrangler') reason = 'Cloudflare wird nicht mehr verwendet (ADR-004).';
    else if (
      LOAD_TOOLS.has(p) &&
      t
        .slice(1)
        .flatMap((a) => a.match(/https?:\/\/[^\s'"]+/g) ?? [])
        .some((u) => !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(u))
    ) {
      reason =
        'Lasttests nur gegen lokale Ziele (127.0.0.1/localhost), nie gegen Staging/Production.';
    }
    if (
      !reason &&
      READERS.has(p) &&
      t.slice(1).some((a) => !a.startsWith('-') && isSecretPath(a))
    ) {
      reason =
        'Zugriff auf Secret-Dateien (.env, Kubeconfig, Schlüssel, ~/.aws, ~/.ssh …) ist verboten.';
    }
    if (reason) return reason;
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const input = await readHookInput();
    const command = input?.tool_input?.command;
    if (typeof command === 'string') {
      const reason = check(command);
      if (reason) block(`Blockiert durch .claude/hooks/guard-bash.mjs: ${reason}`);
    }
  } catch (err) {
    // Fail closed: lieber einen Befehl zu viel blockieren als eine Prüfung stillschweigend auslassen
    block(
      `guard-bash.mjs konnte die Eingabe nicht prüfen (${err?.message ?? err}) – Befehl blockiert.`,
    );
  }
}
