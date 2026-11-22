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
upgrade-insecure-requests;
report-uri /api/csp-report;
report-to csp-endpoint
```

- Starte mit genau dieser Policy. Nur wenn Cesium nachweislich etwas anderes braucht (z. B. `blob:` für Worker, `'unsafe-inline'` für Styles), ergänze das **Minimum** und begründe es unten.
- Zuerst als `Content-Security-Policy-Report-Only` auf Staging, Reports auswerten, dann scharf schalten.
- Kein `'unsafe-eval'`, kein `'unsafe-inline'` für Scripts, niemals.

## Weitere Security-Header

```
Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: geolocation=(self), camera=(), microphone=(), payment=(), usb=()
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
```

- HSTS-`preload` erst nach Freigabe durch den Menschen (schwer rückgängig zu machen)
- Header-Test in E2E: jede Antwort von `/` und `/api/*` muss die Header enthalten

## Secrets

- Einzige Secrets: Kubeconfig eines minimal berechtigten ServiceAccounts pro Umgebung für CI (`deploy/aws/deployer-rbac.yaml`, nur ein Namespace) und der Alarm-Webhook
- Gespeichert ausschließlich als **GitHub Environment Secrets** (`staging`, `production`) bzw. als Kubernetes-Secret (`otc-alert`, vom Menschen angelegt; k3s mit `secrets-encryption`)
- Niemals in `.env`-Dateien im Repo, niemals in Logs, niemals im Frontend-Bundle
- CI prüft das Bundle auf Token-Muster (gitleaks über `dist/`)
- Claude Code liest, erstellt oder rotiert Secrets nie selbst. Es gibt nur an, welches Secret mit welchem Scope nötig ist

## API-Härtung (`apps/server`)

- Nur `GET` und `HEAD` erlaubt; alles andere → 405
- Pfad-Parameter (Hash) gegen Regex `^[a-f0-9]{64}$` prüfen, sonst 400; kein Durchreichen von Nutzereingaben an Speicherschlüssel ohne Prüfung (zusätzlich Schlüssel-Whitelist in `FsStorage`)
- CORS: nur eigene Origins; keine Wildcard
- Rate Limiting auf `/api/*` pro IP: Traefik-Middleware am Ingress plus Token-Bucket im Server (nur im Arbeitsspeicher, IPs werden nie geloggt)
- Fehlerantworten ohne Stacktraces oder interne Pfade
- Der Ingest läuft als eigener Job ohne HTTP-Schnittstelle und ist von außen nicht auslösbar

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
- `pnpm install` mit `--frozen-lockfile`; Postinstall-Scripts standardmäßig deaktivieren, nur explizit erlaubte Pakete (`onlyBuiltDependencies`)

## Repo-Schutz

- Branch-Protection auf `main`: PR-Pflicht, grüne CI, mindestens ein Review (Mensch), kein Force-Push
- Signierte Commits empfohlen
- GitHub Actions: `permissions:` je Workflow minimal (Standard `contents: read`)
- Keine `pull_request_target`-Workflows mit Checkout von Fremdcode

## Meldewege

- `SECURITY.md` im Repo-Root (Kurzfassung) mit Kontaktweg für Sicherheitsmeldungen
- `/.well-known/security.txt` ausliefern

## Container & Kubernetes

- Image `FROM scratch` mit minimalem Root-FS (nur die von Node geladenen Bibliotheken, bei jedem Build mit Debian-Sicherheitsupdates), ohne Shell und Paketmanager, Basis-Images per Digest gepinnt, Trivy-Scan in CI blockiert ab MEDIUM bei verfügbarem Fix (ADR-011)
- Pods: `runAsNonRoot`, UID 65532, `readOnlyRootFilesystem`, alle Capabilities entfernt, `seccompProfile: RuntimeDefault`, kein ServiceAccount-Token
- Server mountet das Datenvolume read-only; nur der Ingest schreibt
- NetworkPolicies: default deny; Server nur vom Ingress-Controller (Metriken nur aus dem Monitoring-Namespace), kein Egress;
  Ingest nur DNS + HTTPS ins Internet, private Netze und der Cloud-Metadatendienst (169.254.0.0/16) sind gesperrt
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
| A-5 | 2026-11-10 | Lizenzen `(MIT AND Zlib)` (pako) und `0BSD` (tslib) | Transitive Abhängigkeiten von CesiumJS; beide permissiv. Liste: `scripts/license-exceptions.json` (CI warnt, bis `approvedBy` gesetzt ist) | ausstehend (Mensch) |
