# Deployment & Hochverfügbarkeit

## Warum diese Architektur hochverfügbar ist

- **Kein Ursprungsserver:** Web (Cloudflare Pages) und API (Worker) laufen auf dem globalen Edge-Netz; es gibt keinen einzelnen Server, der ausfallen kann.
- **Inhaltsadressierte Snapshots:** immutable, unbegrenzt cachebar; selbst bei R2-Störung liefert der Edge-Cache weiter.
- **Entkopplung:** Fällt der Ingest aus, läuft die App mit dem letzten Snapshot weiter. Positionen bleiben über Tage brauchbar genau.
- **Client-Fallbacks:** vorheriger Snapshot → Service-Worker-Cache → gebündelter Fallback (ARCHITECTURE.md).
- **Atomare Deploys:** Pages schaltet erst um, wenn der Upload vollständig ist; jede Version bleibt abrufbar und ist mit einem Klick wiederherstellbar.

Restrisiko: Ausfall des Hosters selbst bzw. des DNS. Optionale Stufe 2 (nur nach ADR + Freigabe): statischer Spiegel bei zweitem Anbieter mit DNS-Failover.

## Umgebungen

| Umgebung | Auslöser | URL | Daten |
|---|---|---|---|
| Lokal | `pnpm dev` / `pnpm dev:ingest` | localhost | Fixtures, lokales R2 (wrangler) |
| Preview | jeder PR | automatische Pages-Preview-URL | Staging-Snapshot (nur lesend) |
| Staging | Merge auf `main` | `staging.<domain>` | eigener R2-Bucket, eigener Ingest-Cron |
| Production | Git-Tag `v*` + manuelle Freigabe | `<domain>` | eigener R2-Bucket, eigener Ingest-Cron |

- Staging und Production teilen **keine** Ressourcen (eigene Buckets, eigene Worker, eigene Secrets).
- Staging-Ingest läuft seltener (z. B. alle 12 h), um die Datenquelle nicht doppelt zu belasten.
- Preview-Deploys sind mit `X-Robots-Tag: noindex` ausgeliefert.

## Konfiguration

- `apps/ingest/wrangler.toml` mit `[env.staging]` und `[env.production]`; Bucket-Namen, Routen und Cron pro Umgebung
- Keine Secrets in `wrangler.toml`
- Build-Zeit-Variablen fürs Frontend nur nicht-geheime Werte (z. B. `VITE_API_BASE`, `VITE_ENV`), alle mit `VITE_`-Präfix und dokumentiert

## CI/CD-Pipelines (GitHub Actions)

### `ci.yml` (jeder PR und Push)
1. Checkout, Node aus `.nvmrc`, pnpm mit Cache
2. `pnpm install --frozen-lockfile`
3. lint → typecheck → test (mit Coverage-Schwelle) → build → size
4. Playwright E2E gegen den Build (alle Browser + Mobile-Profile)
5. gitleaks über Repo und `dist/`, `pnpm audit --prod`, Lizenzprüfung
6. Preview-Deploy (Pages) und Link als PR-Kommentar

### `deploy-staging.yml` (Merge auf `main`)
1. Alles aus `ci.yml`
2. Worker deployen (`wrangler deploy --env staging`)
3. Pages deployen (Staging-Branch)
4. Smoke-Test gegen Staging: `/`, `/api/health`, `/api/manifest`, Snapshot-Hash prüfen, Security-Header prüfen

### `release.yml` (Tag `v*`)
1. Environment `production` mit **Required Reviewers** (Mensch muss freigeben)
2. Fallback-Snapshot aus aktuellem Production-Manifest in den Build einbetten
3. Worker zuerst deployen (abwärtskompatibel!), dann Pages
4. Smoke-Test gegen Production; bei Fehlschlag automatischer Rollback (siehe unten) und Alarm
5. GitHub Release mit Changelog anlegen

## Regeln für sichere Releases

- **Abwärtskompatibilität:** Worker und Web werden nacheinander deployt. Eine neue API muss die alte Web-Version weiter bedienen; ein neues Web muss mit der alten API zurechtkommen (Manifest-`schemaVersion` prüfen).
- Schema-Änderungen am Snapshot: neue `schemaVersion`, Ingest schreibt eine Übergangszeit lang beide Formate.
- Kein Deploy freitags nachmittags oder vor Feiertagen ohne Bereitschaft.
- Jeder Release hat einen Changelog-Eintrag und ein getestetes Rollback.

## Rollback

| Teil | Vorgehen | Ziel-Dauer |
|---|---|---|
| Web | Vorheriges Pages-Deployment als Production markieren (Dashboard oder API) | < 2 min |
| Worker | `wrangler rollback --env production` auf vorherige Version | < 2 min |
| Daten | Manifest auf `previous.hash` zurücksetzen (Script `pnpm ops:rollback-data`) | < 2 min |
| Ingest anhalten | Cron in `wrangler.toml` deaktivieren und deployen oder Kill-Switch-Variable | < 5 min |

- Alle Rollback-Wege vor Go-Live einmal auf Staging üben und Datum hier eintragen.
- Claude Code führt Production-Rollbacks nur nach Freigabe aus; Staging-Rollbacks darf es selbst durchführen.

## Domain & TLS

- DNS beim Hoster, DNSSEC aktiviert
- TLS automatisch durch den Hoster; minimale TLS-Version 1.2, besser 1.3
- `www` → Apex per 301
- CAA-Record auf die genutzte Zertifizierungsstelle

## Go-Live-Checkliste

- [ ] Alle Phasen aus BUILD_PLAN.md abgenommen
- [ ] CSP scharf geschaltet, keine offenen Reports
- [ ] Monitoring und Alarme aktiv und getestet (Test-Alarm empfangen)
- [ ] Rollback für Web, Worker, Daten geübt
- [ ] Impressum, Datenschutzerklärung, Attribution online und von Mensch geprüft
- [ ] Datenquellen-Nutzungsregeln erneut gegen die aktuelle Policy geprüft
- [ ] Budget-/Kostenalarme beim Hoster eingerichtet
- [ ] Mensch hat Go-Live freigegeben

## Protokoll Rollback-Übungen

| Datum | Teil | Ergebnis | Dauer |
|---|---|---|---|
| | | | |
