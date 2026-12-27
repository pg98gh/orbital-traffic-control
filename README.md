# Orbital Traffic Control (OTC)

Echtzeit-3D-Globus aller bekannten Objekte im Erdorbit (Satelliten, Raumstationen, Raketenstufen, Trümmer) mit
Überflug-Vorhersage für den eigenen Standort. Läuft im Browser auf Desktop, Tablet und Smartphone – ohne Nutzerkonten,
ohne Cookies, ohne personenbezogene Daten auf dem Server.

- **Frontend** (`apps/web`): Vite + TypeScript, CesiumJS-Globus (ohne Ion), Canvas-2D-Fallback, PWA/Offline, DE/EN, barrierearme Listenansicht
- **Orbit-Kern** (`packages/orbit-core`): SGP4 (satellite.js) im Web Worker, Überflüge mit AOS/TCA/LOS, Sichtbarkeit (Erdschatten, Dämmerung)
- **Ingest** (`apps/ingest`): validierter, inhaltsadressierter Snapshot aus CelesTrak-OMM-Daten, strikt nach Usage-Policy
- **Server** (`apps/server`): statische Auslieferung + `/api/*`, Security-Header/CSP, Rate-Limit, Prometheus-Metriken
- **Betrieb**: ein Container-Image, Helm-Chart für Kubernetes (k3s auf einem AWS-VPS), GitHub-Actions-Pipelines

## Schnellstart (lokal)

```bash
nvm use                       # Node 24 LTS (.nvmrc)
corepack enable               # pnpm 10 (packageManager in package.json)
pnpm install --frozen-lockfile
pnpm build
pnpm dev:ingest               # synthetische Testdaten → .data/store (nie echte Quelle)
pnpm dev:server               # http://localhost:8080
```

Frontend mit Hot Reload: `pnpm dev` (http://localhost:5173, leitet `/api` an den Server weiter).

### Alles in Containern (nur Docker nötig)

```bash
docker compose up --build                      # Fixtures → Ingest → Server, http://localhost:8080
docker compose --profile e2e run --rm e2e      # Playwright-E2E (Chromium) im offiziellen Image
scripts/docker-checks.sh                       # alle Prüfungen: lint, Tests, Helm, Trivy, gitleaks, hadolint …
```

Der Stack nutzt dasselbe gehärtete Image wie Kubernetes (read-only, ohne Capabilities, UID 65532) und
synthetische Daten – kein Zugriff auf CelesTrak.

## Qualität

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm size
pnpm exec playwright install chromium && pnpm test:e2e --project=chromium
scripts/docker-checks.sh app helm trivy        # dieselben Prüfungen containerisiert
```

Regelmäßige Sicherheits-Audits: `/security-audit` in Claude Code (Agents in `.claude/agents/`) und der
wöchentliche Workflow `security-scheduled.yml`.

## Deployment

- Container: `docker build -t otc:local .` (Targets: `runtime` = Standard, `check` = alle Prüfungen, `fixtures`)
- Lokal produktionsnah: `docker compose up --build` ([`compose.yaml`](compose.yaml))
- Kubernetes: Helm-Chart [`deploy/helm/otc`](deploy/helm/otc/README.md)
- AWS-VPS (EC2/Lightsail) von null an: [`deploy/aws/README.md`](deploy/aws/README.md)
- Umgebungen, Pipelines, Rollback: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)

## Dokumentation

[`CLAUDE.md`](CLAUDE.md) · [`docs/BUILD_PLAN.md`](docs/BUILD_PLAN.md) · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) ·
[`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md) · [`docs/FRONTEND.md`](docs/FRONTEND.md) · [`docs/SECURITY.md`](docs/SECURITY.md) ·
[`docs/TESTING.md`](docs/TESTING.md) · [`docs/OPERATIONS.md`](docs/OPERATIONS.md)

## Daten & Lizenzen

Bahndaten: [CelesTrak](https://celestrak.org/) (GP-Daten, OMM). Positionen werden mit SGP4 berechnet und dienen der
Information – **keine Kollisionswarnung**. Code: MIT. Drittanbieter-Lizenzen: [`NOTICE.md`](NOTICE.md) und `/licenses.txt` in der App.
