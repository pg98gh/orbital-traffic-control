# Deployment & Hochverfügbarkeit

> Betriebsvariante seit ADR-004: **Kubernetes (k3s) auf einem AWS-VPS, Installation per Helm-Chart**
> (`deploy/helm/otc`). Schritt-für-Schritt-Anleitung für den Server: [`deploy/aws/README.md`](../deploy/aws/README.md).

## Bausteine

| Baustein | Umsetzung |
|---|---|
| Container-Image | `ghcr.io/pg98gh/orbital-traffic-control` – `FROM scratch` mit minimalem, bei jedem Build gepatchtem Debian-13-Root-FS (nur glibc/libstdc++/libgcc, ADR-011), non-root (UID 65532), read-only Root-FS, `linux/amd64` + `linux/arm64`, SBOM + Build-Provenance-Attestierung |
| Node-Laufzeit | Server: Permission-Model (nur Lesen `/app`, `/data`) + keine Codegenerierung, im Image-`ENTRYPOINT`; Ingest/Rollback: eigener `command` ohne `--permission` (wegen `fsync`), ohne Codegenerierung (ADR-015). Eigene Aufrufe des Images für Schreibaufgaben brauchen dasselbe `command` |
| Web + API | Deployment `<release>-server`, ≥ 2 Replikas, RollingUpdate `maxUnavailable: 0`, PodDisruptionBudget, optional HPA |
| Ingest | CronJob `<release>-ingest` (`17 */2 * * *`, UTC), `concurrencyPolicy: Forbid`, `backoffLimit: 0`; erster Lauf als Helm-Hook nach `install` |
| Speicher | PVC `<release>-data` (k3s: `local-path`), bleibt bei `helm uninstall` erhalten |
| Ingress/TLS | Traefik (k3s-Standard) + cert-manager (Let's Encrypt, HTTP-01), HTTP→HTTPS-Redirect, Rate-Limit-Middleware |
| Isolation | NetworkPolicies (default deny; Server nur vom Ingress-Controller, Ingest nur HTTPS ins Internet, nie in private Netze/IMDS) |
| Monitoring | `/metrics` (Port 9090, clusterintern), optional ServiceMonitor + PrometheusRule (Alarme aus OPERATIONS.md) |

## Warum die Architektur trotzdem robust ist

- **Inhaltsadressierte Snapshots:** immutable, ein Jahr cachebar (`Cache-Control: immutable`, ETag); neue Daten = neue URL.
- **Entkopplung:** Fällt der Ingest aus, läuft die App mit dem letzten Snapshot weiter. Positionen bleiben über Tage brauchbar genau.
- **Client-Fallbacks:** vorheriger Snapshot → Service-Worker-Cache → mitgelieferter Fallback (ARCHITECTURE.md).
- **Zero-Downtime-Rollouts:** neue Pods müssen `readyz` bestehen, bevor alte entfernt werden; `helm upgrade --atomic` rollt bei Fehlschlag automatisch zurück.

**Restrisiko (ehrlich):** Ein einzelner VPS ist ein Single Point of Failure (Hardware, AZ, Kernel-Update-Neustart).
Stufe 2 ist vorbereitet, aber **nicht aktiv** (ADR-014; Kosten und Production-Änderungen: nur nach Freigabe eines Menschen):

- **CDN:** `deploy/aws/cloudfront.yaml` + `deploy/helm/values-cdn.example.yaml`. Liefert App, Assets, Manifest und Snapshots
  bei Ausfall des Ursprungs bis zu einem Tag aus dem Cache (`stale-if-error`). Aktivierung: [`deploy/aws/README.md`](../deploy/aws/README.md#9-cdn-vorbereitet-nicht-aktiv).
- **Mehrere Nodes:** `deploy/helm/values-ha.example.yaml` (≥ 3 k3s-Server in ≥ 2 AZs, EFS als RWX-Speicher).

## Umgebungen

| Umgebung | Auslöser | Ziel | Daten |
|---|---|---|---|
| Lokal | `pnpm dev` + `pnpm dev:server` + `pnpm dev:ingest` | localhost | synthetische Fixtures (`.data/`) |
| PR | jeder Pull Request | – (CI: Build, E2E auf allen Browsern, Image-Smoke-Test, Helm-Validierung) | Fixtures |
| Staging | Push auf `master` | Namespace `otc-staging`, `staging.<domain>` | eigenes Volume, eigener Ingest (alle 12 h) |
| Production | Git-Tag `v*` + manuelle Freigabe | Namespace `otc`, `<domain>` | eigenes Volume, Ingest alle 2 h |

- Staging und Production teilen **keine** Volumes, Secrets oder Releases. Auf einem gemeinsamen VPS teilen sie jedoch Node und
  Ingress-Controller; strikte Trennung erfordert eine zweite Instanz (siehe deploy/aws/README.md).
- Staging liefert `X-Robots-Tag: noindex` und die CSP zunächst als `Report-Only` (`values-staging.yaml`).
- Preview-Deployments pro PR sind in dieser Variante nicht vorgesehen; der PR-Check deckt Build, E2E und Image ab.

## Konfiguration

- `deploy/helm/otc/values.yaml` (dokumentierte Standardwerte, per `values.schema.json` validiert)
- `deploy/helm/values-production.yaml`, `deploy/helm/values-staging.yaml` (Umgebungen; Staging wird zusätzlich zu Production angegeben)
- **Keine Secrets in Values-Dateien.** Einziges Laufzeit-Secret: Alarm-Webhook als Kubernetes-Secret `otc-alert` (vom Menschen angelegt, `ingest.alertWebhook.existingSecret`).
- Build-Zeit-Variablen fürs Frontend: nur `APP_VERSION` (nicht geheim).

## CI/CD-Pipelines (GitHub Actions, Actions per SHA gepinnt)

### `ci.yml` (jeder PR, Push auf `master`, auch als Baustein der anderen Workflows)
1. `pnpm install --frozen-lockfile` → lint → typecheck → test (Coverage-Schwellen, ohne Netzwerk) → build → size
2. `pnpm audit --audit-level moderate` (ausgelieferte und Dev-Abhängigkeiten), Lizenzprüfung (`scripts/license-check.mjs`), gitleaks über Historie und alle `dist/`
3. Playwright-E2E: chromium, firefox, webkit, Pixel 7, iPhone 14, iPad
4. Helm: `lint --strict` (Standard-, Voll- und Umgebungs-Values) + kubeconform gegen die Kubernetes-Schemas
5. Image: Build, Smoke-Test des Containers (read-only, ohne Capabilities), Trivy-Scan (jede Lücke ab MEDIUM mit verfügbarem Fix blockiert)
6. Infrastruktur-Lint (`scripts/docker-checks.sh lint-infra trivy osv`): hadolint, shellcheck, actionlint, zizmor (Workflow-Sicherheit: Script-Injection, Token-Rechte, Credential-Persistenz), Trivy-Dateisystem-Scan (Lockfile, Secrets, Fehlkonfiguration; Ausnahmen nur in `.trivyignore.yaml`, siehe SECURITY.md A-7) und OSV-Scanner als zweite CVE-Datenbank

### `code-scanning.yml` (Push, PR, wöchentlich) – nur bei öffentlichem Repository bzw. aktivem GitHub Advanced Security
CodeQL (`javascript-typescript`, `actions`, Suite `security-extended`), Dependency Review in PRs (blockiert ab „moderate“), OpenSSF Scorecard.
Für private Repositories persönlicher Konten bietet GitHub diese Dienste nicht an; die Jobs werden dann übersprungen.

### Dependabot (`.github/dependabot.yml`, wöchentlich, 3 Tage Wartezeit)
npm, GitHub Actions, `Dockerfile`, `compose.yaml` und die Werkzeug-Images in `scripts/tools/Dockerfile` (Trivy, gitleaks,
OSV-Scanner, Helm, kubeconform, hadolint, shellcheck, actionlint, zizmor; gruppiert). Vom Menschen in den Repo-Einstellungen
einzuschalten: „Dependabot alerts“ und „Dependabot security updates“ (Sicherheits-PRs sofort, unabhängig vom Wochenplan).

### `security-scheduled.yml` (wöchentlich, Montag 04:17 UTC, manuell auslösbar)
Findet **neue** Schwachstellen ohne Code-Änderung: `pnpm audit` (ab „low“), ausstehende Node-Sicherheitsreleases gegenüber `.nvmrc`,
frisch gebautes Image (aktuelle Debian-Updates) + Trivy, gitleaks, Helm/kubeconform, Infrastruktur-Lint. Rot → `dependency-cve-auditor`
bzw. Dependabot-PR (npm, Actions, Dockerfile, compose).

### Containerisierte Prüfungen (`scripts/docker-checks.sh`)
Alle Werkzeuge laufen in per Digest gepinnten Containern (ohne Capabilities, `no-new-privileges`, Repo read-only), lokal und in CI identisch:
`app` (Dockerfile-Target `check`: lint, typecheck, test, size), `image` (Runtime-Image + Compose-Stack + Smoke-Test), `trivy`, `osv`, `gitleaks`,
`helm`, `lint-infra`. Die Werkzeug-Versionen stehen ausschließlich in `scripts/tools/Dockerfile` (Tag + Digest). Hinter TLS-Proxys: `DOCKER_BUILD_ARGS="--build-arg APT_HTTPS=true --secret id=extra_ca,src=…"` und `EXTRA_CA_FILE=…`.

### Lokale Umgebung (`compose.yaml`)
`docker compose up --build` startet Fixtures → Ingest → Server mit demselben Image und denselben Härtungen wie Kubernetes
(read-only, `cap_drop: ALL`, `no-new-privileges`, UID 65532, Limits, Healthcheck auf `/readyz`, Port nur auf 127.0.0.1).
`docker compose --profile e2e run --rm e2e` führt die Playwright-Tests im offiziellen Playwright-Image auf einer Repo-Kopie aus.

### `deploy-staging.yml` (Push auf `master`)
1. `ci.yml`
2. Multi-Arch-Image `sha-<commit>` nach GHCR, SBOM + Provenance, Signatur per `cosign sign` (keyless)
3. Deploy-Job prüft die Signatur (`cosign verify`, Identität = dieser Workflow auf `master`), dann
   `helm upgrade --install --atomic` in `otc-staging` mit Image-**Digest**
4. Smoke-Test (`scripts/smoke.mjs`): `/`, `/api/health`, `/api/manifest`, Snapshot-Hash, Security-Header

### `release.yml` (Tag `v*`)
1. `ci.yml`
2. Fallback-Snapshot aus dem aktuellen Production-Manifest einbetten (ADR-008)
3. Image `vX.Y.Z` + Helm-Chart (OCI, `ghcr.io/pg98gh/charts/otc`)
4. Environment `production` mit **Required Reviewers** (Mensch gibt frei)
5. `cosign verify` (Identität = `release.yml` auf einem Tag `vX.Y.Z`), dann `helm upgrade --install --atomic` mit Image-Digest, danach Smoke-Test; schlägt er fehl: `helm rollback` + Pipeline rot
6. GitHub Release mit generierten Release-Notes

Benötigte Einstellungen (vom Menschen): Environments `staging`/`production` mit Secret `KUBECONFIG_B64` (ServiceAccount aus
`deploy/aws/deployer-rbac.yaml`, nur ein Namespace) und Variablen `STAGING_URL`, `STAGING_HOST`, `PRODUCTION_URL`, `PRODUCTION_HOST`.
Image-Signatur: bei öffentlichem Repository immer; bei privatem nur mit Repository-Variable `SIGN_IMAGES=true`
(der öffentliche Sigstore-Log Rekor enthält Repo- und Workflow-Namen). Ohne Signatur gibt Staging eine Warnung aus,
**Production bricht ab** – außer ein Mensch setzt bewusst `ALLOW_UNSIGNED_DEPLOY=true`. Geprüft wird exakt
`release.yml@refs/tags/<Tag>` bzw. `deploy-staging.yml@refs/heads/master` samt Commit-SHA des Laufs.
`STAGING_HOST` muss als **Repository**-Variable gesetzt sein (die Job-Bedingung kann Environment-Variablen nicht lesen); solange sie fehlt, baut `deploy-staging.yml` nur das Image und überspringt das Deployment mit einem Hinweis.

## Regeln für sichere Releases

- **Abwärtskompatibilität:** Server und Web stecken im selben Image und werden gemeinsam ausgerollt. Während des Rollouts
  laufen alte und neue Pods parallel; Clients mit alter App-Version laden weiterhin gecachte Assets. Manifest-`schemaVersion` bleibt die Vertragsgrenze.
- Schema-Änderungen am Snapshot: neue `schemaVersion`, Ingest schreibt eine Übergangszeit lang beide Formate.
- Kein Deploy freitags nachmittags oder vor Feiertagen ohne Bereitschaft.
- Jeder Release hat einen Changelog-Eintrag und ein getestetes Rollback.

## Rollback

| Teil | Vorgehen | Ziel-Dauer |
|---|---|---|
| App (Web + API) | `helm rollback otc <revision> -n otc --wait` (`helm history otc -n otc` zeigt Revisionen) | < 2 min |
| Daten | `deploy/scripts/otc-ops.sh otc otc rollback-data` (Manifest → `previous`, umkehrbar) | < 2 min |
| Ingest anhalten | `deploy/scripts/otc-ops.sh otc otc kill-switch on`, dauerhaft `ingest.suspend: true` | < 1 min |
| Ingest-Halt aufheben (nach Klärung) | `deploy/scripts/otc-ops.sh otc otc clear-halt` | < 2 min |

- Alle Rollback-Wege vor Go-Live einmal auf Staging üben und unten eintragen.
- Claude Code führt Production-Rollbacks nur nach Freigabe aus; Staging-Rollbacks darf es selbst durchführen.

## Domain & TLS

- DNS beim Anbieter (z. B. Route 53), DNSSEC aktiviert
- TLS durch cert-manager/Let's Encrypt; Traefik-Standard ist TLS ≥ 1.2
- `www` → Apex per 301
- CAA-Record `0 issue "letsencrypt.org"`
- HSTS ohne `preload`, bis ein Mensch es freigibt (`server.config.hstsPreload`)

## Go-Live-Checkliste

- [ ] Alle Phasen aus BUILD_PLAN.md abgenommen
- [ ] CelesTrak-URL-Parameter und Gruppennamen gegen die aktuelle Dokumentation geprüft (`ingest.sourceUrlTemplate`, `ingest.groups`)
- [ ] CSP auf Staging als Report-Only beobachtet, dann scharf geschaltet, keine offenen Reports
- [ ] Monitoring und Alarme aktiv und getestet (Test-Alarm empfangen), externer Uptime-Check eingerichtet
- [ ] Rollback für App, Daten und Ingest geübt
- [ ] Impressum, Datenschutzerklärung, Attribution online und von Mensch geprüft (Entwürfe: `docs/legal/`)
- [ ] Lizenz-Ausnahmen (`scripts/license-exceptions.json`) von einem Menschen freigegeben
- [ ] AWS-Budget-Alarm (80 %) eingerichtet; IMDSv2 erzwungen; Security Group nur 80/443 (+22 eingeschränkt)
- [ ] Mensch hat Go-Live freigegeben

## Protokoll Rollback-Übungen

| Datum | Teil | Ergebnis | Dauer |
|---|---|---|---|
| | | | |
