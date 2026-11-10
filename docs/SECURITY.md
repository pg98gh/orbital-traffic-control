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

Ziel-Policy (in `apps/web/public/_headers` für Cloudflare Pages):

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

- Einzige Secrets: Cloudflare-API-Token für CI (Scope: nur Pages + Workers + R2 des Projekts) und ggf. Alarm-Webhook
- Gespeichert ausschließlich als **GitHub Environment Secrets** (`staging`, `production`) bzw. Worker-Secrets per `wrangler secret`
- Niemals in `.env`-Dateien im Repo, niemals in Logs, niemals im Frontend-Bundle
- CI prüft das Bundle auf Token-Muster (gitleaks über `dist/`)
- Claude Code liest, erstellt oder rotiert Secrets nie selbst. Es gibt nur an, welches Secret mit welchem Scope nötig ist

## API-Härtung (`apps/ingest`)

- Nur `GET` und `HEAD` erlaubt; alles andere → 405
- Pfad-Parameter (Hash) gegen Regex `^[a-f0-9]{64}$` prüfen, sonst 400; kein Durchreichen von Nutzereingaben an R2-Keys ohne Prüfung
- CORS: nur eigene Origins; keine Wildcard
- Rate Limiting (Cloudflare-Regel) auf `/api/*` pro IP, großzügig genug für normale Nutzung
- Fehlerantworten ohne Stacktraces oder interne Pfade
- `scheduled()`-Handler ist nicht über HTTP auslösbar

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
- `pnpm audit --prod` in CI: hohe/kritische Befunde blockieren den Merge
- `pnpm install` mit `--frozen-lockfile`; Postinstall-Scripts standardmäßig deaktivieren, nur explizit erlaubte Pakete (`onlyBuiltDependencies`)

## Repo-Schutz

- Branch-Protection auf `main`: PR-Pflicht, grüne CI, mindestens ein Review (Mensch), kein Force-Push
- Signierte Commits empfohlen
- GitHub Actions: `permissions:` je Workflow minimal (Standard `contents: read`)
- Keine `pull_request_target`-Workflows mit Checkout von Fremdcode

## Meldewege

- `SECURITY.md` im Repo-Root (Kurzfassung) mit Kontaktweg für Sicherheitsmeldungen
- `/.well-known/security.txt` ausliefern

## Ausnahmen

_(Jede Abweichung von dieser Datei hier mit Datum, Grund, Umfang und Freigabe eintragen.)_
