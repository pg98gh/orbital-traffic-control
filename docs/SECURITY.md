# Sicherheit & Datenschutz

> Diese Datei hat Vorrang vor allen anderen. Regeln hier werden nicht für Bequemlichkeit gelockert. Ausnahmen nur mit schriftlicher Begründung unten im Abschnitt „Ausnahmen“ und Freigabe durch einen Menschen.

## Bedrohungsmodell (Kurzfassung)

| Bedrohung | Gegenmaßnahme |
|---|---|
| Manipulierte oder kaputte Quelldaten | zod-Validierung, Plausibilitätsprüfung, Mengenprüfung, letzter guter Snapshot bleibt aktiv |
| XSS über Objektnamen aus Quelldaten | Quelldaten sind **untrusted**: nur über `textContent` ausgeben, nie `innerHTML`; strikte CSP |
| Lieferkettenangriff (npm, Actions) | Lockfile, exakte Versionen, Actions per SHA gepinnt, `pnpm audit` in CI, Renovate mit Wartezeit (z. B. 3 Tage) für neue Versionen |
| Gestohlene Deploy-Tokens | Minimal-Rechte, nur in GitHub Environments, Production-Environment mit Approval |
| Überlastung / Kostenexplosion | Alles statisch + Edge-Cache; Rate Limiting auf `/api/*`; Budget-Alarme beim Hoster |
| Sperrung durch Datenquelle | Strikte Abrufregeln (DATA_SOURCES.md) |
| Rückschluss auf Nutzerstandort | Standort verlässt nie das Gerät; keine Standortdaten in URLs, Logs, Analytics |

## Content Security Policy

Ziel-Policy (gesetzt vom Server für jede Antwort: `apps/server/src/headers.ts`; ursprünglich `_headers` für Cloudflare Pages, siehe ADR-004):

```
default-src 'self';
script-src 'self' 'wasm-unsafe-eval';
worker-src 'self' blob:;
style-src 'self';
img-src 'self' data: blob:;
font-src 'self';
connect-src 'self';
object-src 'none';
base-uri 'none';
frame-ancestors 'none';
form-action 'none';
require-trusted-types-for 'script';
trusted-types default dompurify;
upgrade-insecure-requests;
report-uri /api/csp-report;
report-to csp-endpoint
```

- Starte mit genau dieser Policy. Nur wenn Cesium nachweislich etwas anderes braucht (z. B. `blob:` für Worker, `'unsafe-inline'` für Styles), ergänze das **Minimum** und begründe es unten.
- Zuerst als `Content-Security-Policy-Report-Only` auf Staging, Reports auswerten, dann scharf schalten.
- Kein `'unsafe-eval'`, kein `'unsafe-inline'` für Scripts, niemals.
- **Trusted Types** (ADR-015): In Browsern mit Trusted Types nehmen DOM-XSS-Sinks (`innerHTML`, `script.src`,
  `new Worker`, `importScripts` …) keine Strings an. Die Default-Policy (`apps/web/src/trusted-types.ts`, erstes Modul in
  `main.ts`) bereinigt dort HTML mit DOMPurify, erlaubt Skript-URLs nur von der eigenen Origin (auch `blob:` der eigenen
  Origin), erzeugt nie Skript-Quelltext und lehnt Wiedereintritt ab. Ablehnungen gibt sie als `null` zurück, damit der
  Browser den Verstoß meldet (`/api/csp-report`, Label `require-trusted-types-for`/`trusted-types`) und auch
  Report-Only funktioniert. Erlaubte Policy-Namen: nur `default` und `dompurify` (kein `'allow-duplicates'`), damit
  eingeschleuster Code keine eigene, freizügige Policy anlegen kann. Ohne Trusted-Types-Unterstützung wird die Policy nie
  aufgerufen, dort gilt nur die übrige CSP. In Worker-Realms gibt es keine Default-Policy: String-Sinks dort werden
  blockiert (fail closed). E2E `e2e/security.spec.ts` prüft im Browser, dass Event-Handler entfernt, `data:`-Worker,
  fremde Skripte und zusätzliche Policies (auch ein zweites `dompurify`) blockiert und die Verstöße gemeldet werden
  (Gegenprobe ohne die Direktiven: Test rot).

## Weitere Security-Header

```
Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: geolocation=(self), camera=(), microphone=(), payment=(), usb=(), accelerometer=(), gyroscope=(),
  magnetometer=(), bluetooth=(), serial=(), hid=(), midi=(), display-capture=(), xr-spatial-tracking=(),
  publickey-credentials-get=(), browsing-topics=()
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
Origin-Agent-Cluster: ?1
```

- Permissions-Policy: Standort nur für die eigene Origin (nach Knopfdruck); die aufgeführten Funktionen sind gesperrt
  (vollständige Liste in `apps/server/src/headers.ts`, u. a. auch `fullscreen`, `autoplay`, `storage-access`,
  `identity-credentials-get`). `clipboard-write` bleibt frei (Link kopieren). Neue Browser-Funktion in der App → hier
  bewusst freigeben und begründen
- `Cross-Origin-Embedder-Policy` bewusst (noch) nicht: würde `crossOriginIsolated` aktivieren, bringt ohne
  `SharedArrayBuffer` keinen Nutzen und kann Safari-Versionen brechen; Entscheidung bei Bedarf per ADR

- HSTS-`preload` erst nach Freigabe durch den Menschen (schwer rückgängig zu machen)
- Header-Test in E2E: jede Antwort von `/` und `/api/*` muss die Header enthalten

## Secrets

- Einzige Secrets: Kubeconfig eines minimal berechtigten ServiceAccounts pro Umgebung für CI (`deploy/aws/deployer-rbac.yaml`, nur ein Namespace) und der Alarm-Webhook
- Gespeichert ausschließlich als **GitHub Environment Secrets** (`staging`, `production`) bzw. als Kubernetes-Secret (`otc-alert`, vom Menschen angelegt; k3s mit `secrets-encryption`)
- Niemals in `.env`-Dateien im Repo, niemals in Logs, niemals im Frontend-Bundle
- CI prüft das Bundle auf Token-Muster (gitleaks über `dist/`)
- Claude Code liest, erstellt oder rotiert Secrets nie selbst. Es gibt nur an, welches Secret mit welchem Scope nötig ist

## API-Härtung (`apps/server`)

- Nur `GET` und `HEAD` erlaubt; alles andere → 405 (Ausnahme A-1)
- **Keine Konten, Sessions, Cookies oder Admin-Funktionen.** Die API ist absichtlich öffentlich und nur lesend. Query-Strings und Header werden nie als Rechte ausgewertet (kein `?admin=true`, `X-Role`, `X-HTTP-Method-Override`); Betriebsaktionen laufen ausschließlich über Kubernetes-RBAC (`kubectl`/Helm), nie über HTTP. Regressionstest: „Keine versteckten Rechte“ in `apps/server/test/server.test.ts`
- `POST /api/csp-report`: nur Content-Types `application/csp-report`, `application/reports+json`, `application/json` (sonst 415, CSRF-Schutz gegen Formular-POSTs), Körper ≤ 16 KB (413, auch per `Content-Length` vorab)
- Eingabegrenzen: URL ≤ 2048 Zeichen (414), Header ≤ 8 KiB und ≤ 50 Stück, Request-Timeout 30 s, strenger HTTP-Parser (kein `insecureHTTPParser`), Host-Header Pflicht
- Konfiguration: alle Umgebungsvariablen über zod validiert (z. B. `SECURITY_CONTACT` nur `https:`/`mailto:` ohne Steuerzeichen, `APP_VERSION`/`ENVIRONMENT` mit fester Zeichenmenge)
- Pfad-Parameter (Hash) gegen Regex `^[a-f0-9]{64}$` prüfen, sonst 400; kein Durchreichen von Nutzereingaben an Speicherschlüssel ohne Prüfung (zusätzlich Schlüssel-Whitelist in `FsStorage`)
- CORS: nur eigene Origins bzw. explizit konfigurierte `https://`-Origins; keine Wildcard, kein `null`, keine Credentials
- Rate Limiting auf `/api/*` pro IP: Traefik-Middleware am Ingress plus Token-Bucket im Server (nur im Arbeitsspeicher, IPs werden nie geloggt)
- Fehlerantworten ohne Stacktraces oder interne Pfade
- Komprimierung: Brotli wird nur für `current`/`previous` des Manifests berechnet (einmal pro Hash, im Speicher), nie
  für beliebige ältere Snapshots (CPU-DoS); `Accept-Encoding` nach RFC 9110, `q=0` wird respektiert, Header > 1 KiB → identity
- Hinter einem CDN (optional, ADR-014): `ORIGIN_VERIFY_TOKEN` (+ während einer Rotation `ORIGIN_VERIFY_TOKEN_NEXT`) aus
  Kubernetes-Secret, nie über `extraEnv` (Schema + Chart lehnen das ab); ohne passenden Header `X-Origin-Verify` → 403 für alle
  Pfade. Vergleich über SHA-256 + `timingSafeEqual`; Token erscheint nie in Antworten, Logs oder Metriken (Test). Erst damit ist
  `trustProxyHops: 2` bzw. Traefik `ipStrategy.depth` sicher; der Chart bricht ohne Origin-Schutz ab. Traefik muss den
  CloudFront-Bereichen vertrauen (`deploy/aws/traefik-cloudfront.example.yaml`), sonst teilen sich alle ein Limit. CSP-Reports
  gehen über CloudFront nur mit `Content-Type` an den Ursprung (keine Viewer-IP-/Geo-Header)
- Der Ingest läuft als eigener Job ohne HTTP-Schnittstelle und ist von außen nicht auslösbar

## Ausgehende Anfragen (SSRF-Schutz)

Nur der Ingest stellt ausgehende Anfragen (Datenquelle, Alarm-Webhook); der Server hat keinen Egress. Jede Ziel-URL durchläuft `apps/ingest/src/urlguard.ts`:

1. **Statisch** beim Laden der Konfiguration: nur `https:`, Port 443, keine Zugangsdaten in der URL, keine IP-Literale aus privaten/reservierten Netzen (inkl. `169.254.169.254`, IPv4-mapped/NAT64-IPv6, Dezimal-/Hex-Schreibweisen), keine internen Namen (`localhost`, `*.svc`, `*.cluster.local`, `*.internal`, Namen ohne Punkt). Datenquelle zusätzlich nur auf `SOURCE_ALLOWED_HOSTS` (Standard `celestrak.org`), Webhook optional auf `ALERT_WEBHOOK_ALLOWED_HOSTS`.
2. **Bei jeder Verbindung** (`guardedFetch`, node:https mit eigenem `lookup`): Die Adressen, zu denen tatsächlich verbunden wird, müssen öffentlich sein. Prüfung und Verbindung nutzen dieselbe DNS-Antwort, es gibt also kein Zeitfenster für DNS-Rebinding, auch nicht bei Retries. Aufgelöst wird als FQDN, deshalb greifen die Suchdomains des Pods nicht (`kubernetes.default`). Ein Verstoß hält den Ingest an (Alarm „hoch“, RB-1).
3. **Keine Weiterleitungen**: Quelle `redirect: 'manual'` (3xx → Halt), Webhook `redirect: 'error'`.
4. **Netzebene**: NetworkPolicy des Ingest sperrt private Netze und den Metadatendienst zusätzlich.

Alarm-Texte werden für Chat-Webhooks neutralisiert (`<`, `>`, `&` → keine `<!channel>`-Erwähnungen oder versteckten Links aus Fehlertexten).

## Abdeckung typischer Lückenklassen KI-generierter Apps

Regelmäßige Prüfung: `/security-audit` (Agents `vibe-flaw-auditor`, `dependency-cve-auditor`, `infra-hardening-auditor`, `ai-permissions-auditor`) und der wöchentliche Workflow `security-scheduled.yml`.

| Klasse | Stand im Projekt | Maschinelle Absicherung |
|---|---|---|
| SQL-/Command-Injection | keine Datenbank, keine Prozessaufrufe im App-Code | ESLint `no-restricted-imports` (child_process, vm), Schlüssel-Whitelist `FsStorage` |
| XSS | nur `textContent`/DOM-API, strikte CSP ohne `unsafe-inline` | ESLint-Verbote für HTML-Senken, `javascript:`-URLs, String-`setTimeout`, URL-Attribute |
| CSRF | keine Sessions/Cookies; einziger POST mit Content-Type-Allowlist | Server-Tests (415) |
| SSRF | siehe „Ausgehende Anfragen“ | `urlguard`-Tests, NetworkPolicy |
| CORS | Allowlist nur `https://`, ohne Credentials | zod-Konfiguration, Server-Tests |
| RCE | kein `eval`/`new Function`, Image ohne Shell | ESLint, `FROM scratch` |
| Prompt Injection | keine KI im Laufzeitpfad; Quelldaten gelangen in keine Prompts | Agent `ai-permissions-auditor` |
| Session-Hijacking | keine Sessions | Test: kein `Set-Cookie` |
| Offene API-Keys | keine Secrets im Repo/Bundle/Image | gitleaks (History + `dist/`), Trivy-Secret-Scan |
| Ungeschützte Endpunkte | API öffentlich by design, nur lesend; interner Port nur im Cluster | Tests (405), NetworkPolicy, Service ohne Metrik-Port nach außen |
| Mass Assignment | Eingaben nur über zod-Schemas mit expliziten Feldern | zod, Tests |
| Unverifizierte Webhooks | keine eingehenden Webhooks; ausgehender Webhook SSRF-geprüft | `urlguard`-Tests |
| Öffentliche Buckets | kein Objektspeicher; PVC im Namespace, keine Dotfiles/Maps ausgeliefert | Test „.env wird nicht ausgeliefert“ |
| Eingabevalidierung | Hash-Regex, Längen-/Größen-/Typ-Limits, zod für Env und Quelldaten; im Browser auch eigene Dateien (`cities.json`: zod-strikt, ≤ 5000 Einträge, keine Steuer-/Formatzeichen inkl. Bidi) | Server-/Ingest-Tests |
| Upload-Validierung | keine Uploads | jeder neue Body-Endpunkt ist „kritisch“ bis begrenzt + getestet |
| Zu weite KI-Rechte | Agents nur lesend; `deny`/`ask`-Regeln in `.claude/settings.json`, zusätzlich Hooks `.claude/hooks/guard-bash.mjs` (Production, Secrets, Force-Push auch hinter Wrappern) und `guard-commit.mjs` (Secret-Scan vor Commit) | Agent `ai-permissions-auditor`, `.claude/hooks/test/` |
| Privilege Escalation | UID 65532, keine Capabilities, PSA `restricted`; Deployer-RBAC ohne direktes Pod-Anlegen und ohne exec (Pods nur indirekt über die Chart-Workloads, Restrisiko siehe A-7) | Trivy-Misconfig-Scan, kubeconform |
| Auth-Bypass (`?admin=true`) | Query-Strings/Header werden nie als Rechte ausgewertet | Test „Keine versteckten Rechte“ |

## Datenschutz (DSGVO)

- **Keine** Cookies, kein Tracking, keine Fingerprinting-Analytics. Falls Nutzungsstatistik gewünscht: nur cookielose, aggregierte Analytics, Entscheidung durch Menschen, ADR
- Geolocation nur nach expliziter Nutzeraktion (Knopf), nie beim Seitenaufruf
- Standort optional lokal gespeichert (Opt-in, jederzeit löschbar über „Daten löschen“)
- Server-Logs: keine IP-Adressen speichern; Hoster-Logs auf das Minimum, Aufbewahrung dokumentieren
- Impressum und Datenschutzerklärung: Claude erstellt Entwürfe in `docs/legal/`, ein Mensch prüft sie (österreichisches/EU-Recht beachten)
- E2E-Test „Standort verlässt nie das Gerät“: alle Netzwerkanfragen während der Überflug-Funktion mitschneiden und auf Koordinaten prüfen

## Abhängigkeiten

- Neue Abhängigkeit nur mit Begründung (Zweck, Größe, Wartung, Lizenz, bekannte CVEs)
- Erlaubte Lizenzen: MIT, BSD, Apache-2.0, ISC, MPL-2.0 (Datei-Copyleft beachten). Alles andere → Mensch fragen
- `pnpm audit` in CI: Befunde ab „moderate“ blockieren den Merge – für ausgelieferte und für Dev-Abhängigkeiten
- Zweite und dritte CVE-Quelle: OSV-Scanner und Trivy (Lockfile, Image) in CI; wöchentlich erneut ohne Code-Änderung (`security-scheduled.yml`)
- Updates per Dependabot für npm, Actions, Basis-Images, compose und alle Prüfwerkzeuge (`scripts/tools/Dockerfile`)
- `pnpm install` mit `--frozen-lockfile`; Postinstall-Scripts standardmäßig deaktivieren, nur explizit erlaubte Pakete (`onlyBuiltDependencies`)
- pnpm-Schutz (`pnpm-workspace.yaml`, ADR-015):
  - `minimumReleaseAge: 4320` – beim Auflösen wird keine Version gewählt, die jünger als 3 Tage ist (gekaperte Pakete
    werden meist binnen Stunden entfernt). Gilt für `pnpm add`/`update`/Lockfile-Neuauflösung, nicht für
    `--frozen-lockfile`: Ein außerhalb dieser Konfiguration erzeugtes Lockfile fällt dabei nicht auf (Lockfile-Änderungen
    brauchen deshalb Code-Owner-Review).
    Dringender Sicherheitsfix jünger als 3 Tage: einzeln per `minimumReleaseAgeExclude` freigeben (Mensch, mit Begründung im PR)
  - `trustPolicy: no-downgrade` – Abbruch, wenn eine Version schwächer abgesichert veröffentlicht wurde als frühere (z. B. ohne Provenance)
  - `blockExoticSubdeps: true` – transitive Abhängigkeiten nur aus der Registry, nie aus Git/Tarball-URLs
  - `strictDepBuilds: true` – neue Pakete mit Install-Skripten brechen ab statt still übergangen zu werden

## Repo-Schutz

- Branch-Protection auf `master`: PR-Pflicht, grüne CI, mindestens ein Review (Mensch), kein Force-Push
- Signierte Commits empfohlen
- `.github/CODEOWNERS`: Sicherheitsregeln, Agenten-Rechte (`.claude/`), Lieferkette, Prüfskripte, Scanner-Ausnahmen,
  Server-Routing/Header/Trusted Types, Ingest, Ablage und `deploy/` brauchen die Review des Maintainers – wirksam erst
  mit Branch-Schutz „Require review from Code Owners“ (setzt ein Mensch). Solange es nur einen Maintainer gibt, zählt
  GitHub dessen Freigabe eigener PRs nicht; die Regel wirkt dann gegen fremde und automatisierte PRs (Dependabot,
  Agenten), eigene PRs gehen per dokumentiertem Admin-Bypass
- Secret-Scan **vor** dem Commit: `scripts/docker-checks.sh gitleaks` prüft auch den Staging-Bereich (`/verify`), weil die
  History nie umgeschrieben wird; zusätzlich der Hook `guard-commit.mjs`
- GitHub Actions: `permissions:` je Workflow minimal (Standard `contents: read`)
- Keine `pull_request_target`-Workflows mit Checkout von Fremdcode

## Entwicklungsumgebung

- Vite-Dev-/Preview-Server binden nur an `127.0.0.1` (kein `0.0.0.0`), `cors: false`, Host-Prüfung gegen DNS-Rebinding
  (fremder `Host` → 403), `fs.strict` und `fs.deny` für `.env*`, `.dev.vars`, Schlüssel/Zertifikate, kubeconfig,
  Terraform-State, `.npmrc` und SSH-Schlüssel (`apps/web/vite.config.ts`). Nie mit `--host` in fremden Netzen starten
- Lokale Prüfungen laufen in Containern ohne Capabilities, mit `no-new-privileges` und read-only gemountetem Repo
  (`scripts/docker-checks.sh`); der Docker-Socket wird nie in Container gemountet (Hook `guard-bash.mjs`)
- Agenten: Rechte und Hooks in `.claude/settings.json`, regelmäßig geprüft vom `ai-permissions-auditor`

## Meldewege

- `SECURITY.md` im Repo-Root (Kurzfassung) mit Kontaktweg für Sicherheitsmeldungen
- `/.well-known/security.txt` ausliefern

## Container & Kubernetes

- Image `FROM scratch` mit minimalem Root-FS (nur die von Node geladenen Bibliotheken, bei jedem Build mit Debian-Sicherheitsupdates), ohne Shell und Paketmanager, Basis-Images per Digest gepinnt, Trivy-Scan in CI blockiert ab MEDIUM bei verfügbarem Fix (ADR-011)
- Node-Laufzeit (ADR-015): Der Server startet mit dem Node-Permission-Model (`--permission`, nur Lesen unter `/app` und
  `/data`; kein Schreiben, kein `child_process`, keine Worker-Threads, keine Addons/WASI) und
  `--disallow-code-generation-from-strings` (kein `eval`/`new Function`). Die Flags stehen im Image-`ENTRYPOINT` und
  zusätzlich explizit im Helm-`command`; `NODE_OPTIONS` ist in `extraEnv` verboten (Schema + Template). Die Probe
  `scripts/runtime-probe.sh` prüft das am fertigen Image, lokal und in jeder CI. Grenzen: Das Permission-Model ist laut
  Node-Doku **keine Sandbox** gegen bewusst bösartigen Code (Symlinks werden verfolgt, `vm`-Modul und `import('data:…')`
  sind von `--disallow-code-generation-from-strings` nicht erfasst); es begrenzt unbeabsichtigte und viele
  ausgenutzte Zugriffe. Der Ingest läuft ohne `--permission`, weil Node 24 darunter `fsync` sperrt (geprüft:
  `ERR_ACCESS_DENIED`, absturzsichere Ablage nach ADR-014) – dafür ohne eingehenden Port, im `scratch`-Image ohne
  Shell/Binaries und ebenfalls ohne `eval`/`new Function`
- Pods: `runAsNonRoot`, UID 65532, `readOnlyRootFilesystem`, alle Capabilities entfernt, `seccompProfile: RuntimeDefault`, kein ServiceAccount-Token
- Server mountet das Datenvolume read-only; nur der Ingest schreibt. `FsStorage` schreibt atomar (temporäre Datei mit `O_EXCL`,
  `fsync` von Datei und Verzeichnis, `rename`), öffnet den letzten Pfadteil mit `O_NOFOLLOW`, lehnt Symlinks in Zwischenverzeichnissen
  ab (`lstat` je Pfadteil; Restrisiko TOCTOU nur mit Schreibzugriff auf das Volume), listet keine Symlinks und räumt verwaiste
  Temp-Dateien abgestürzter Läufe (> 1 h) beim Ingest-Start auf
- Lieferkette: Image-Digest wird in CI per cosign keyless signiert; die Deploy-Workflows (`deploy-staging.yml`, `release.yml`)
  verifizieren ihn vor `helm upgrade` gegen exakt die erwartete Identität (Workflow-Datei + Ref + Commit-SHA, ADR-014).
  **Grenzen:** Das schützt vor vertauschten/ersetzten Digests im Pipeline-Ablauf, nicht vor manuellen `helm upgrade` oder einem
  gestohlenen Deployer-Token (A-7) – dafür bräuchte es eine Admission-Prüfung im Cluster (sigstore policy-controller oder
  Kyverno `verifyImages`, offen). Privates Repository: Signatur nur mit `SIGN_IMAGES=true` (öffentlicher Rekor-Log); ohne
  Signatur bricht der Production-Deploy ab, außer ein Mensch setzt bewusst `ALLOW_UNSIGNED_DEPLOY=true`
- NetworkPolicies: default deny; Server nur vom Ingress-Controller (Metriken nur aus dem Monitoring-Namespace), kein Egress;
  Ingest nur DNS + HTTPS ins Internet, private Netze und der Cloud-Metadatendienst (169.254.0.0/16) sind gesperrt
- Lokal (`compose.yaml`) dieselbe Härtung: read-only, `cap_drop: ALL`, `no-new-privileges`, UID 65532, Ressourcenlimits, `/tmp` mit `noexec,nosuid,nodev`, Ports nur auf 127.0.0.1, Fixtures/Ingest ohne Netzwerk. Ausnahme ist der Dienst `e2e` (Profil `e2e`, nur Tests). Er braucht ein beschreibbares FS und Netz für `pnpm install`, läuft aber ohne Capabilities, mit eigenem IPC-Namespace und Limits, und lokale `.env*`-Dateien werden nicht hineinkopiert
- AWS: IMDSv2 erzwungen (Hop-Limit 1), Kubernetes-API (6443) nicht öffentlich, verschlüsseltes EBS-Volume

## Ausnahmen

_(Jede Abweichung von dieser Datei hier mit Datum, Grund, Umfang und Freigabe eintragen.)_

| Nr. | Datum | Abweichung | Grund / Umfang | Freigabe |
|---|---|---|---|---|
| A-1 | 2026-11-10 | `POST /api/csp-report` (sonst nur GET/HEAD) | CSP-Reports werden vom Browser per POST gesendet (Phase 7). Körper ≤ 16 KB, nur Direktive wird gezählt/geloggt, keine IP/UA/URL (ADR-009) | ausstehend (Mensch) |
| A-2 | 2026-11-10 | CSP enthält zusätzlich `report-uri /api/csp-report` | Firefox unterstützt `report-to` nicht; `report-uri` ist das Minimum für Reports aus allen Browsern. Keine Lockerung der Policy | ausstehend (Mensch) |
| A-3 | 2026-11-10 | Zusätzlicher Header `X-Frame-Options: DENY` | Schutz für Altbrowser ohne `frame-ancestors`; verschärft nur | – |
| A-4 | 2026-11-10 | Patch an `@cesium/engine` (ADR-006) | Entfernt Inline-Styles/`<style>`-Injektion und den mitgelieferten Ion-Token, damit die CSP **ohne** `'unsafe-inline'` gilt. gitleaks-Allowlist nur für genau diesen öffentlichen Token in genau dieser Patch-Datei (`.gitleaks.toml`) | ausstehend (Mensch) |
| A-6 | 2026-11-10 | CSP ohne `upgrade-insecure-requests` **nur** im lokalen E2E-Server (`CSP_UPGRADE_INSECURE_REQUESTS=false`) | Tests laufen über http://127.0.0.1; WebKit stuft sonst auch Loopback-Requests auf https hoch. Standard und alle Kubernetes-Umgebungen: an (Unit-Test prüft das) | – |
| A-7 | 2026-12-27 | Trivy-Misconfig-Ausnahmen KSV-0048/0049/0056/0113 für `deploy/aws/deployer-rbac.yaml` (`.trivyignore.yaml`) | Der CI-Deployer muss die Objekte des Helm-Charts anlegen/ändern/löschen, Helm speichert Release-Daten als Secrets. Begrenzt auf Namespace `otc`, Pods/Logs/Events/ReplicaSets nur lesend, kein exec/escalate/bind/impersonate, PSA `restricted`, kurzlebige Tokens. **Restrisiko:** Wer das Deployer-Token stiehlt, kann über Deployments/Jobs Pods mit beliebigem Image starten, die Secrets des Namespace (z. B. `otc-alert`) mounten, NetworkPolicies löschen und Secrets lesen. PSA begrenzt nur Privilegien, nicht Datenzugriff. Mittelfristig: `HELM_DRIVER=configmap` und `secrets` aus der Role entfernen. Ausnahmen gelten nur für diese Datei; CVEs werden nie ausgenommen | ausstehend (Mensch) |
| A-8 | 2027-01-01 | CloudFront-Vorlage ohne WAF (AWS-0011) und ohne Zugriffslogs (AWS-0010) | WAF ist kostenpflichtig (Entscheidung des Betreibers, Parameter `WebAclArn` vorhanden); Logs enthielten Besucher-IPs. Schutz ohne WAF: Rate-Limits in Traefik und Server, Origin-Schutz (`X-Origin-Verify`), nur lesende API ohne dynamische Eingaben | ausstehend (Mensch) |
| A-9 | 2027-01-01 | Trivy KSV-01010 für `templates/configmap.yaml` | Fehlalarm der Namensheuristik (`PORT`, `FETCH_TIMEOUT_MS`, …). ConfigMaps enthalten nur Zahlen/Flags/URLs ohne Zugangsdaten; Secrets nur per `secretKeyRef`. Ersatzprüfung: `scripts/docker-checks.sh helm` bricht ab, sobald eine ConfigMap einen Schlüssel wie `*TOKEN*`, `*SECRET*`, `*WEBHOOK*` enthält (außer `*_ALLOWED_HOSTS`) | ausstehend (Mensch) |
| A-10 | 2027-01-01 | Trivy KSV-0125 („untrusted registry“) für Deployment/CronJob | Eigene Registry `ghcr.io`, Image per Digest gepinnt, `cosign verify` in den Deploy-Workflows (ADR-014). Nicht abgedeckt: manuelle Deploys (siehe „Container & Kubernetes“, Grenzen) | ausstehend (Mensch) |
| A-11 | 2027-01-01 | Trivy KSV-0037 für `deploy/aws/traefik-cloudfront.example.yaml` | k3s wertet die `HelmChartConfig` seines mitgelieferten Traefik nur im Namespace `kube-system` aus (wie die bestehende Konfiguration in `cloud-init.yaml`). Datei ist nur ein Beispiel, nicht aktiv | – |
| A-12 | 2027-01-01 | gitleaks-Fund per Fingerprint ignoriert (`.gitleaksignore`, Commit `461f4ca`, `apps/server/test/server.test.ts`) | Erfundenes Test-Token des Origin-Schutz-Tests (nie verwendet, kein Zugang zu irgendetwas). Die History wird nie umgeschrieben; der Fingerprint gilt nur für genau diesen Commit, diese Datei und diese Regel. Seither wird der Testwert ohne Entropie zur Laufzeit erzeugt, und `docker-checks.sh gitleaks` prüft auch gestagte Änderungen vor dem Commit | ausstehend (Mensch) |
| A-5 | 2026-11-10 | Lizenzen `(MIT AND Zlib)` (pako) und `0BSD` (tslib) | Transitive Abhängigkeiten von CesiumJS; beide permissiv. Liste: `scripts/license-exceptions.json` (CI warnt, bis `approvedBy` gesetzt ist) | ausstehend (Mensch) |
