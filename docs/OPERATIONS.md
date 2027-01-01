# Betrieb: Monitoring, SLOs, Runbooks

## Service Level Objectives

| SLO | Ziel | Messung |
|---|---|---|
| Verfügbarkeit Web (`/` liefert 200 mit App-Shell) | 99,9 % / 30 Tage | externer Uptime-Check, 1-min-Intervall, mehrere Regionen (Single-VPS: realistisch nur mit CDN-Stufe 2 erreichbar, ADR-004) |
| Verfügbarkeit API (`/api/manifest` 200, gültiges JSON) | 99,9 % / 30 Tage | externer Uptime-Check |
| Datenfrische (`current.createdAt` jünger als 6 h) | 99 % der Zeit | Frische-Check auf Manifest |
| Fehlerbudget | 43 min/Monat | aus obigen Checks |

Ist das Fehlerbudget aufgebraucht: keine neuen Features, nur Stabilität, bis es sich erholt hat.

## Health-Endpunkt `/api/health`

```json
{ "status": "ok|degraded|down", "snapshotAgeMinutes": 74, "lastIngest": { "at": "…", "result": "ok|skipped|failed", "reason": "…" }, "version": "v1.4.2" }
```

- `degraded` ab 6 h Datenalter, `down` ab 48 h (dann HTTP 503, damit externe Checks anschlagen)
- Enthält keine Secrets, keine internen Pfade, keine Nutzerdaten

## Metriken (Port 9090, nur clusterintern)

| Metrik | Bedeutung |
|---|---|
| `otc_snapshot_age_seconds` | Alter des aktuellen Snapshots |
| `otc_snapshot_objects` | Objekte im aktuellen Snapshot |
| `otc_last_ingest_ok`, `otc_last_ingest_timestamp_seconds` | Ergebnis/Zeitpunkt des letzten Ingest-Laufs |
| `otc_ingest_halted` | 1 = Ingest nach 301/403/404 angehalten (RB-1) |
| `otc_http_requests_total`, `otc_http_request_duration_seconds` | Anfragen nach Route-Vorlage und Status (ohne IP/Query) |
| `otc_csp_reports_total{directive}`, `otc_rate_limited_total` | CSP-Verletzungen, Rate-Limit-Treffer |

Mit dem Prometheus Operator: `metrics.serviceMonitor.enabled=true` und `metrics.prometheusRule.enabled=true` (Alarme unten,
jeweils mit Runbook-Verweis). Zusätzlich **externer** Uptime-/Frische-Check auf `/api/health` (z. B. UptimeRobot, Better Stack,
CloudWatch Synthetics), weil ein Monitoring im selben Cluster bei Ausfall des VPS mit ausfällt.

## Alarme

| Alarm | Bedingung | Dringlichkeit |
|---|---|---|
| Web down | 3 Checks in Folge fehlgeschlagen | hoch |
| API down | 3 Checks in Folge fehlgeschlagen | hoch |
| Daten veraltet | Snapshot > 6 h | mittel |
| Daten sehr veraltet | Snapshot > 24 h | hoch |
| Ingest-Fehler | Nicht-200 von Quelle, Validierung abgelehnt, Speicherfehler | mittel (sofort, da Quelle evtl. sperrt) |
| CSP-Verletzungen | Anstieg über Grundrauschen | niedrig |
| Kosten | Hoster-Budget 80 % erreicht | mittel |

Alarmkanal: per Webhook (E-Mail/Chat), Ziel als Secret konfiguriert (`otc-alert`). Ingest-Fehler sendet der Ingest selbst
an den Webhook; die übrigen Alarme kommen aus Prometheus/Alertmanager bzw. dem externen Uptime-Check. Jeder Alarm verweist auf das passende Runbook unten.

## Logging

- Strukturierte JSON-Logs (stdout/stderr der Pods): `level`, `event`, `durationMs`, `objectCount`, `sourceStatus`, `snapshotHash`
- Abruf: `kubectl -n otc logs deploy/otc-server`, `kubectl -n otc logs job/<job>`; Aufbewahrung durch k3s/containerd-Logrotation
- Keine IP-Adressen, keine User-Agents, keine Query-Strings mit Nutzerdaten
- Ingest-Ergebnis jedes Laufs zusätzlich im Datenvolume (`ingest-log/YYYY-MM-DD.jsonl`, 30 Tage aufbewahren)
- Traefik-Access-Logs sind deaktiviert (keine IP-Adressen)

## Runbooks

### RB-1: Daten veraltet / Ingest schlägt fehl
1. `/api/health` → `lastIngest.reason` lesen
2. **Quelle antwortet 403:** Der Ingest hält sich automatisch an (`otc_ingest_halted=1`), zusätzlich Kill-Switch setzen (`deploy/scripts/otc-ops.sh otc otc kill-switch on`). Wahrscheinlich Rate-Limit oder Sperre. Usage-Policy der Quelle erneut lesen, Abrufmuster prüfen, erst nach Klärung mit `clear-halt` und `kill-switch off` wieder einschalten. **Nicht** durch häufigere Versuche „reparieren“.
3. **Quelle antwortet 301/404:** URL hat sich geändert (Ingest ist automatisch angehalten). Aktuelle Doku der Quelle lesen, `ingest.sourceUrlTemplate`/`ingest.groups` anpassen, PR, danach `clear-halt`. Neuer Host? Zusätzlich `ingest.sourceAllowedHosts` ergänzen.
4. **„Unsicheres Ziel“ (Ingest angehalten):** Quell- oder Webhook-Host löst auf eine private/interne Adresse auf oder die URL verstößt gegen den SSRF-Schutz (SECURITY.md, „Ausgehende Anfragen“). Möglicher Angriff (DNS-Manipulation) oder Fehlkonfiguration: DNS-Auflösung prüfen, Konfiguration prüfen, erst danach `clear-halt`.
5. **Quelle 50x:** abwarten, Ingest versucht es im nächsten Lauf.
6. **Validierung lehnt ab:** Fixture aus der abgelehnten Antwort erzeugen, analysieren (Formatänderung?), Schema anpassen per PR mit Test.
7. **Speicherfehler (Volume voll/defekt):** `kubectl -n otc get pvc`, Events prüfen; App läuft mit letztem Snapshot weiter. Notfalls PVC vergrößern (`persistence.size`) bzw. neu anlegen – der nächste Ingest-Lauf stellt die Daten wieder her.
8. Nutzer sehen automatisch das Datenalter-Banner. Keine manuellen Eingriffe am Frontend nötig.

### RB-2: Web nicht erreichbar
1. AWS Health Dashboard / Instanzstatus prüfen (Status Checks, CPU-Credits bei t4g)
2. `kubectl -n otc get pods,ingress,certificate`; `kubectl -n kube-system get pods` (Traefik)
3. Letztes Deployment prüfen (`helm history otc -n otc`); falls zeitlich korreliert → `helm rollback` (DEPLOYMENT.md)
4. DNS/TLS prüfen (Zertifikat: `kubectl -n otc describe certificate`, Records, Elastic IP zugeordnet?)
5. Instanz nicht erreichbar: Neustart über die AWS-Konsole; bei Hardwaredefekt Instanz aus AMI/Snapshot neu aufsetzen (cloud-init + Helm), Daten stellt der Ingest wieder her
6. Bei Großstörung: abwarten oder (falls eingerichtet) DNS-Failover auf Spiegel

### RB-3: Fehlerhafte Daten veröffentlicht (z. B. Objekte an falscher Stelle)
1. Daten-Rollback: Manifest auf `previous.hash` (`deploy/scripts/otc-ops.sh otc otc rollback-data`, Production nur mit Freigabe)
2. Ingest anhalten
3. Ursache analysieren, Validierung um einen Test für genau diesen Fall erweitern, dann Ingest wieder einschalten

### RB-4: Sicherheitsvorfall (z. B. Token geleakt)
1. Betroffenes Token sofort widerrufen (Mensch): ServiceAccount-Token-Secret löschen/neu erzeugen, GitHub-Secret ersetzen
2. Kubernetes-Audit-Log prüfen (`/var/lib/rancher/k3s/server/logs/audit.log`), AWS CloudTrail: Was wurde mit dem Token getan?
3. Letzte Deployments mit bekannten Git-SHAs vergleichen; bei Zweifel aus sauberem Commit neu deployen
4. Neues Token mit minimalem Scope anlegen, in GitHub Environment hinterlegen
5. Ursache beheben (wie wurde es geleakt?), Postmortem schreiben

**`cosign verify` schlägt im Deploy fehl:** nicht umgehen (keine Prüfung deaktivieren, kein Deploy per Hand mit diesem Digest).
Der Digest stammt dann nicht aus dem erwarteten Workflow/Branch/Tag oder wurde in GHCR ersetzt. Wie bei einem geleakten
Token vorgehen (GHCR-Zugriffe und Paket-Versionen prüfen), sauberes Image aus bekanntem Commit neu bauen lassen.

**Kompromittierter oder fehlerhafter Frontend-Build, CDN aktiv:** *nicht* den Ursprung abschalten – HTML hat
`stale-if-error=86400`, CloudFront würde die alte `index.html` dann bis zu einen Tag weiter ausliefern. Stattdessen
sauberen Build ausrollen (`otc-ops.sh` Rollback) und danach eine CloudFront-Invalidation für `/*` anstoßen (Mensch).
`sw.js` ist nie veraltet gecacht, der Service Worker holt sich die neue Version sofort.

**Origin-Token (`X-Origin-Verify`, nur mit CDN) geleakt:** neuen Wert in CloudFront und Secret `otc-origin-verify` setzen,
Server neu starten (deploy/aws/README.md, Abschnitt 9). Bis dahin kann das CDN umgangen, aber nichts verändert werden (API nur lesend).

### RB-5: Kosten- oder Lastspitze
1. Cache-Hit-Rate prüfen. Ist `/api/manifest` oder ein Snapshot versehentlich nicht cachebar?
2. Rate-Limit prüfen und ggf. verschärfen (`ingress.traefikRateLimit`, `server.config.rateLimitPerMinute`), `otc_rate_limited_total` beobachten
3. Auffällige Anfragemuster (Bots) per Security Group/AWS WAF (mit CloudFront) drosseln; bei anhaltender Last die vorbereitete CDN-Stufe aktivieren (ADR-014, Freigabe durch einen Menschen)

## Wartungskalender

| Intervall | Aufgabe |
|---|---|
| wöchentlich | Dependabot-PRs prüfen und mergen; `unattended-upgrades`-Log prüfen |
| monatlich | SLO-Bericht, Fehlerbudget, CSP-Reports durchsehen |
| quartalsweise | Rollback-Übung, Lasttest, Nutzungsbedingungen aller Datenquellen erneut prüfen, Deploy-Token rotieren, k3s-Patch-Update |
| jährlich | Lizenzen, Impressum/Datenschutz prüfen, Bedrohungsmodell aktualisieren |

## Postmortems

Nach jedem Vorfall mit Nutzerauswirkung: schuldfreies Postmortem in `docs/postmortems/YYYY-MM-DD-titel.md` (Zeitlinie, Auswirkung, Ursache, was gut lief, Maßnahmen mit Verantwortlichen).
