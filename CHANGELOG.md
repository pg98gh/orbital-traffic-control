# Changelog

## [Unreleased]

### Geändert
- Propagation verteilt auf 1–4 Web Worker (je nach Kernen und Objektzahl), ohne `SharedArrayBuffer`
- Snapshots zusätzlich Brotli-komprimiert (kleiner als gzip); unkomprimierte Antwort wird gestreamt
- `apps/web/src/ui/app.ts` in kleinere Module aufgeteilt (Städte, Erinnerungen, Icons, Überflug- und Info-Ansicht)
- HTML mit `stale-if-error=86400`; CDN (CloudFront) und Mehr-Node-Betrieb vorbereitet, nicht aktiviert

### Behoben
- Qualitätssteuerung maß die Render-Häufigkeit statt der Renderdauer und stufte im requestRenderMode
  auch schnelle Geräte herab; jetzt Renderdauer-basiert, Software-WebGL startet in „Niedrig“
- „Neue Version verfügbar“-Hinweis erschien fälschlich beim ersten Besuch
- Hinweisbanner konnten geöffnete Panels (z. B. den Schließen-Knopf) verdecken

### Sicherheit
- Server läuft mit dem Node-Permission-Model (nur Lesen unter `/app`/`/data`, keine Prozesse/Worker/Addons) und
  ohne Codegenerierung aus Strings; Ingest ohne `eval`/`new Function` (ADR-015)
- Trusted Types erzwungen (Default-Policy mit DOMPurify, Skript-URLs nur eigene Origin); E2E-Test prüft die Wirkung
- Permissions-Policy sperrt alle ungenutzten Gerätefunktionen; `Origin-Agent-Cluster`
- pnpm: Mindestalter 3 Tage für neue Versionen, Trust-Downgrade-Schutz, keine Git/Tarball-Unterabhängigkeiten,
  Install-Skripte neuer Pakete brechen ab
- CODEOWNERS für sicherheitsrelevante Pfade; gitleaks prüft vor dem Commit auch den Staging-Bereich
- Vite-Dev-/Preview-Server nur lokal, ohne CORS, mit erweiterter Sperrliste für Geheimnis-Dateien
- CI-Fix: gitleaks-Fund (erfundenes Test-Token) behoben, Firefox-E2E-Navigation in CI mit realistischem Timeout
- Image-Signatur per cosign (keyless) und Signaturprüfung gegen Workflow, Ref und Commit-SHA in den Deploy-Workflows
  (ADR-014); private Repos nur mit `SIGN_IMAGES=true`, sonst bricht Production ab (`ALLOW_UNSIGNED_DEPLOY` nur bewusst)
- Ingest-Speicher lehnt Symlinks auch in Zwischenverzeichnissen ab und räumt Temp-Reste abgestürzter Läufe auf
- Worker-Absturz beim Start zeigt einen Fehlerhinweis statt endloser Ladeanzeige; offene Anfragen hängen nicht mehr
- Ingest-Ablage absturzsicher und symlink-fest (`O_EXCL`, `fsync` von Datei und Verzeichnis, `O_NOFOLLOW`)
- `cities.json` wird im Browser strikt validiert statt ungeprüft übernommen
- Brotli nur für aktuelle/vorherige Snapshots (kein CPU-DoS), RFC-9110-konforme `Accept-Encoding`-Aushandlung
- Optionaler Origin-Schutz hinter einem CDN (`X-Origin-Verify`, konstante Laufzeit, Rotation mit zweitem Token);
  Traefik-Rate-Limit pro Besucher-IP hinter CDN; Chart lehnt unsichere Proxy-Einstellungen ab
- Brotli-Cache unabhängig vom Snapshot-Cache (kein wiederholtes Komprimieren durch Abruf alter Snapshots)
- Trivy 0.76.2 lokal und in CI (prüft jetzt auch das gerenderte Helm-Chart), Ausnahmen A-8 bis A-10 begründet
- Node 24.24.0 (Sicherheitsrelease vom 2026-12-07); Basis-Images neu gepinnt
- `cross-spawn` 7.1.2 (CVE-2026-137197, -137198, -137199), `dompurify` 3.5.2 (CVE-2026-140391, -144292),
  `minimatch` 11.0.28 (CVE-2026-141514) per eng gefasster `pnpm.overrides`; ESLint 10.17.0, typescript-eslint 8.77.0, Vitest 5.1.2
- SSRF-Schutz für Datenquelle und Alarm-Webhook (`urlguard`: https/443, keine privaten/internen Ziele, Host-Allowlist,
  DNS-Rebinding-Prüfung, keine Redirects); unsicheres Ziel hält den Ingest an (ADR-012)
- CSP-Report-Endpunkt: nur Report-Content-Types (CSRF-Schutz), Größenprüfung vorab; URL-Längenlimit (414), strenger HTTP-Parser
- Regressionstests gegen Auth-Bypass (`?admin=true`, `X-Role`), Mass Assignment, CORS-Missbrauch
- ESLint verbietet zusätzliche XSS-/RCE-Senken (`srcdoc`, `parseFromString`, `javascript:`-URLs, `child_process`/`vm` im App-Code …)
- Deployer-RBAC: Pods, Logs, Events, ReplicaSets nur noch lesend
- `.claude/settings.json` auf Kubernetes/Helm/AWS umgestellt (Cloudflare-Regeln entfernt): Production-Eingriffe,
  Secret-Zugriffe, Force-/Tag-Push und `--no-verify` verboten, Änderungen an Sicherheitsdateien nur mit Rückfrage
- PreToolUse-Hooks `guard-bash.mjs` (erkennt verbotene Befehle auch hinter `sudo`, `bash -c`, `&&`, `$(…)`) und
  `guard-commit.mjs` (Secret-Scan des Staging-Bereichs vor jedem Commit), beide mit Tests und „fail closed“
- Neue Auditor-Agents (`vibe-flaw-auditor`, `dependency-cve-auditor`, `infra-hardening-auditor`, `ai-permissions-auditor`),
  Command `/security-audit`, wöchentlicher Workflow `security-scheduled.yml`
- Node 24.22.3 (Sicherheitsrelease vom 2026-11-10)
- Runtime-Image auf minimales, bei jedem Build gepatchtes Debian-13-Root-FS umgestellt (ADR-011):
  behebt veraltete `ca-certificates`/`tzdata` und glibc-Lücken mit verfügbarem Fix
- ESLint 10.15.0 / typescript-eslint 8.73.0: `minimatch` 11.0.9 (CVE-2026-118764)
- CI blockiert Image-Lücken ab MEDIUM (mit Fix) und npm-Lücken ab „moderate“, auch in Dev-Abhängigkeiten

### Neu
- Projekt-Skills in `.claude/skills/` (ADR-013): `karpathy-guidelines`, `test-driven-development`, `systematic-debugging`,
  `verification-before-completion`, `writing-plans`, `receiving-code-review`, `untrusted-content`, `/review-council`
  (Review durch die eigenen Agents, ohne externe Modelle), `/i-have-adhd`; angepasst aus andrej-karpathy-skills,
  superpowers, claude-octopus und i-have-adhd (MIT, `THIRD_PARTY_NOTICES.md`), mit Integritätstest und
  `pnpm skills:upstream`
- `compose.yaml`: gehärteter lokaler Stack (Fixtures → Ingest → Server) und containerisierte E2E-Tests
- `scripts/docker-checks.sh`: alle Prüfungen (App, Image, Trivy, OSV-Scanner, gitleaks, Helm/kubeconform, hadolint, shellcheck, actionlint, zizmor) in gepinnten Containern; Versionen in `scripts/tools/Dockerfile`, von Dependabot gepflegt
- CI: zizmor und OSV-Scanner; alle Checkouts mit `persist-credentials: false`; `code-scanning.yml` (CodeQL, Dependency Review, Scorecard – bei öffentlichem Repo)
- Dependabot zusätzlich für `compose.yaml` und die Prüfwerkzeuge
- Dockerfile-Targets `check` und `fixtures`

### Verbessert
- Server lädt Manifest/Snapshot bei parallelen Cache-Misses nur einmal (weniger I/O und Hashing nach Deploys)

## [1.0.0] – unveröffentlicht

### Neu
- Monorepo (pnpm-Workspaces): `packages/schema`, `packages/orbit-core`, `apps/ingest`, `apps/server`, `apps/web`
- SGP4-Orbit-Kern mit Batch-Propagation, Bahnparametern, Überflug-Vorhersage und Sichtbarkeit
- Ingest mit Validierung, Mengen-/Ausschussprüfung, Halt bei 301/403/404, inhaltsadressierten Snapshots und Daten-Rollback
- Server mit CSP/Security-Headern, Rate-Limit, CSP-Report-Endpunkt, Metriken, Health/Readiness
- Web-App: Cesium-Globus ohne Ion, 2D-Fallback, Suche, Filter, Zeitsteuerung, Detailpanel, teilbare Links,
  Überflüge mit Polardiagramm und Benachrichtigung, Listenansicht, PWA/Offline, Deutsch/Englisch
- Container-Image (distroless, non-root), Helm-Chart, AWS-VPS-Bootstrap (k3s, cert-manager), CI/CD-Workflows
