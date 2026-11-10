# Datenquellen

> Diese Regeln sind verbindlich. Ein Verstoß kann dazu führen, dass unsere IP bei der Quelle gesperrt wird, und dann fällt die ganze App auf veraltete Daten zurück.

## Primärquelle: CelesTrak GP-Daten

- Format: **OMM**, bevorzugt JSON (`FORMAT=json`); CSV ist eine erlaubte Alternative
- **Niemals TLE verwenden.** Seit Juli 2026 vergibt der Katalog 6-stellige Nummern (≥ 100000); für diese Objekte gibt es keine TLE-Daten.
- Abfrage-URLs **nicht aus dem Gedächtnis übernehmen**: vor der Implementierung die aktuelle Dokumentation auf celestrak.org (Seite „GP Data Formats“ und „Usage Policy“) lesen und die exakten Parameter dort entnehmen.
- Relevante Gruppen (Startvorschlag, gegen Doku prüfen): `active`, `stations`, `starlink`, `gnss`, `weather`, Trümmergruppen. Doppelte Objekte über Gruppen hinweg per NORAD-ID zusammenführen; Kategorie = spezifischste Gruppe.

### Nutzungsregeln (aus der CelesTrak-Usage-Policy, vor Go-Live erneut prüfen)

| Regel | Umsetzung |
|---|---|
| GP-Daten werden alle 2 h aktualisiert; nur einmal pro Update laden | Cron **maximal alle 2 Stunden**, mit zufälligem Versatz (nicht zur vollen Stunde) |
| Nur laden, was man braucht | Nur die konfigurierten Gruppen; keine Testläufe gegen Production-Quelle in CI (CI nutzt Fixtures) |
| Bei jeder Nicht-200-Antwort sofort stoppen und einen Menschen informieren | Kein automatischer Retry bei 301/403/404; Alarm auslösen. Retry nur bei Netzwerk-Timeout, max. 2× mit Backoff |
| 50x = Überlastung | Sofort abbrechen, frühestens beim nächsten Cron-Lauf erneut versuchen |
| Große Datensätze (z. B. `active`, Starlink) werden aktiv limitiert | Jede Gruppe höchstens einmal pro Lauf; Zustand „zuletzt geladen“ in R2 speichern und vor dem Abruf prüfen |

- **Der Browser darf CelesTrak niemals direkt abfragen.** Tausende Nutzer würden die Quelle belasten und unsere Nutzer gesperrt werden.
- Lokale Entwicklung und Tests verwenden ausschließlich gespeicherte Fixtures in `apps/ingest/test/fixtures/`.
- Setze einen eindeutigen `User-Agent` mit Projektname und Kontakt-URL (keine private E-Mail im Code).

## Validierung im Ingest (Pflicht)

Jeder Datensatz muss das zod-Schema bestehen. Zusätzlich:

| Prüfung | Grenze |
|---|---|
| `NORAD_CAT_ID` | positive Ganzzahl, keine Längenannahme |
| `EPOCH` | gültiges ISO-Datum, nicht in der Zukunft (> 1 Tag), nicht älter als 60 Tage (sonst Datensatz verwerfen) |
| `MEAN_MOTION` | > 0 und < 18 Umläufe/Tag |
| `ECCENTRICITY` | 0 ≤ e < 1 |
| `INCLINATION` | 0–180° |
| Testpropagation | jeder Datensatz einmal mit SGP4 zur Epoche propagieren; Fehler → verwerfen |

Auf Snapshot-Ebene:

- Antwortgröße pro Gruppe ≤ konfiguriertes Limit (z. B. 50 MB unkomprimiert), sonst abbrechen
- Objektanzahl muss ≥ 80 % des vorherigen Snapshots sein, sonst **nicht veröffentlichen** und alarmieren (schützt vor halbleeren Antworten)
- Mehr als 5 % verworfene Datensätze → nicht veröffentlichen, alarmieren
- Nach dem Schreiben: Snapshot aus R2 zurücklesen, Hash prüfen, erst dann Manifest aktualisieren

## Kartendaten

- Basistextur: NaturalEarthII (gebündelt mit CesiumJS); Lizenz vor Release prüfen und in `NOTICE.md` eintragen
- Keine Kachel-Server von Drittanbietern ohne geprüfte Lizenz und ADR

## Städteliste (manuelle Standortwahl)

- Gebündelte, gemeinfreie oder frei lizenzierte Liste (z. B. aus Natural Earth Populated Places); Lizenz prüfen und dokumentieren
- Kein externer Geocoding-Dienst

## Attribution

- Im UI unter „Über / Datenquellen“: CelesTrak, Kartendaten, CesiumJS, satellite.js, jeweils mit Lizenz und Link
- `NOTICE.md` im Repo mit allen Lizenzen der Abhängigkeiten (automatisch generieren und in CI prüfen)

## Ausbaustufen (nicht im MVP)

- NOAA SWPC Weltraumwetter: eigener Ingest-Job, eigene Regeln, vorher Nutzungsbedingungen prüfen
- Jede neue Quelle braucht: Nutzungsbedingungen geprüft, Abrufintervall festgelegt, Schema, Validierung, Fixtures, ADR
