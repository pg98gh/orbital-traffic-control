# Betrieb: Monitoring, SLOs, Runbooks

## Service Level Objectives

| SLO | Ziel | Messung |
|---|---|---|
| Verfügbarkeit Web (`/` liefert 200 mit App-Shell) | 99,9 % / 30 Tage | externer Uptime-Check, 1-min-Intervall, mehrere Regionen |
| Verfügbarkeit API (`/api/manifest` 200, gültiges JSON) | 99,9 % / 30 Tage | externer Uptime-Check |
| Datenfrische (`current.createdAt` jünger als 6 h) | 99 % der Zeit | Frische-Check auf Manifest |
| Fehlerbudget | 43 min/Monat | aus obigen Checks |

Ist das Fehlerbudget aufgebraucht: keine neuen Features, nur Stabilität, bis es sich erholt hat.

## Health-Endpunkt `/api/health`

```json
{ "status": "ok|degraded|down", "snapshotAgeMinutes": 74, "lastIngest": { "at": "…", "result": "ok|skipped|failed", "reason": "…" }, "version": "v1.4.2" }
```

- `degraded` ab 6 h Datenalter, `down` ab 48 h
- Enthält keine Secrets, keine internen Pfade, keine Nutzerdaten

## Alarme

| Alarm | Bedingung | Dringlichkeit |
|---|---|---|
| Web down | 3 Checks in Folge fehlgeschlagen | hoch |
| API down | 3 Checks in Folge fehlgeschlagen | hoch |
| Daten veraltet | Snapshot > 6 h | mittel |
| Daten sehr veraltet | Snapshot > 24 h | hoch |
| Ingest-Fehler | Nicht-200 von Quelle, Validierung abgelehnt, R2-Fehler | mittel (sofort, da Quelle evtl. sperrt) |
| CSP-Verletzungen | Anstieg über Grundrauschen | niedrig |
| Kosten | Hoster-Budget 80 % erreicht | mittel |

Alarmkanal: per Webhook (E-Mail/Chat), Ziel als Secret konfiguriert. Jeder Alarm verweist auf das passende Runbook unten.

## Logging

- Strukturierte JSON-Logs im Worker: `level`, `event`, `durationMs`, `objectCount`, `sourceStatus`, `snapshotHash`
- Keine IP-Adressen, keine User-Agents, keine Query-Strings mit Nutzerdaten
- Ingest-Ergebnis jedes Laufs zusätzlich als kleine Datei in R2 (`ingest-log/YYYY-MM-DD.jsonl`, 30 Tage aufbewahren)

## Runbooks

### RB-1: Daten veraltet / Ingest schlägt fehl
1. `/api/health` → `lastIngest.reason` lesen
2. **Quelle antwortet 403:** sofort Ingest stoppen (Kill-Switch). Wahrscheinlich Rate-Limit oder Sperre. Usage-Policy der Quelle erneut lesen, Abrufmuster prüfen, erst nach Klärung wieder einschalten. **Nicht** durch häufigere Versuche „reparieren“.
3. **Quelle antwortet 301/404:** URL hat sich geändert. Aktuelle Doku der Quelle lesen, Konfiguration anpassen, PR.
4. **Quelle 50x:** abwarten, Ingest versucht es im nächsten Lauf.
5. **Validierung lehnt ab:** Fixture aus der abgelehnten Antwort erzeugen, analysieren (Formatänderung?), Schema anpassen per PR mit Test.
6. **R2-Fehler:** Status des Hosters prüfen; App läuft mit letztem Snapshot weiter.
7. Nutzer sehen automatisch das Datenalter-Banner. Keine manuellen Eingriffe am Frontend nötig.

### RB-2: Web nicht erreichbar
1. Hoster-Statusseite prüfen
2. Letztes Deployment prüfen; falls zeitlich korreliert → Rollback Web (DEPLOYMENT.md)
3. DNS/TLS prüfen (Zertifikat, Records)
4. Bei Hoster-Großstörung: abwarten oder (falls eingerichtet) DNS-Failover auf Spiegel

### RB-3: Fehlerhafte Daten veröffentlicht (z. B. Objekte an falscher Stelle)
1. Daten-Rollback: Manifest auf `previous.hash` (`pnpm ops:rollback-data --env production`, nur mit Freigabe)
2. Ingest anhalten
3. Ursache analysieren, Validierung um einen Test für genau diesen Fall erweitern, dann Ingest wieder einschalten

### RB-4: Sicherheitsvorfall (z. B. Token geleakt)
1. Betroffenes Token sofort beim Hoster widerrufen (Mensch)
2. Audit-Log des Hosters prüfen: Was wurde mit dem Token getan?
3. Letzte Deployments mit bekannten Git-SHAs vergleichen; bei Zweifel aus sauberem Commit neu deployen
4. Neues Token mit minimalem Scope anlegen, in GitHub Environment hinterlegen
5. Ursache beheben (wie wurde es geleakt?), Postmortem schreiben

### RB-5: Kosten- oder Lastspitze
1. Cache-Hit-Rate prüfen. Ist `/api/manifest` oder ein Snapshot versehentlich nicht cachebar?
2. Rate-Limit-Regel prüfen und ggf. verschärfen
3. Auffällige Anfragemuster (Bots) per Firewall-Regel drosseln

## Wartungskalender

| Intervall | Aufgabe |
|---|---|
| wöchentlich | Renovate-PRs prüfen und mergen |
| monatlich | SLO-Bericht, Fehlerbudget, CSP-Reports durchsehen |
| quartalsweise | Rollback-Übung, Lasttest, Nutzungsbedingungen aller Datenquellen erneut prüfen, Token rotieren |
| jährlich | Lizenzen, Impressum/Datenschutz prüfen, Bedrohungsmodell aktualisieren |

## Postmortems

Nach jedem Vorfall mit Nutzerauswirkung: schuldfreies Postmortem in `docs/postmortems/YYYY-MM-DD-titel.md` (Zeitlinie, Auswirkung, Ursache, was gut lief, Maßnahmen mit Verantwortlichen).
