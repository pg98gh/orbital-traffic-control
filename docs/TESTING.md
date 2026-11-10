# Teststrategie

## Testpyramide

| Ebene | Werkzeug | Ziel | Wann |
|---|---|---|---|
| Unit | Vitest | `orbit-core`, `schema`, Ingest-Logik | jeder Commit |
| Contract | Vitest + Fixtures | Ingest gegen echte und kaputte Quelldaten | jeder Commit |
| Integration | Vitest (echter HTTP-Server auf Zufallsport) | Server-Endpunkte, Header, Schreibreihenfolge im Speicher | jeder PR |
| E2E | Playwright | Nutzerflüsse auf allen Browsern/Geräten | jeder PR |
| Visuell | Playwright-Screenshots | 2D-Fallback, Panels, Dark/Light | jeder PR (nur bei UI-Änderungen blockierend) |
| Performance | Playwright + Tracing, Lighthouse CI | fps, Heap, Ladezeiten | nightly + vor Release |
| Last | k6 oder vergleichbar | `/api/*` am Edge | vor Go-Live, dann quartalsweise |

## Pflichttests `orbit-core`

- **SGP4-Referenzvektoren:** die offiziellen Verifikationsfälle (Vallado et al., „Revisiting Spacetrack Report #3“) als Fixtures; Positionsabweichung < 1 m, Geschwindigkeit < 1 mm/s. Quelle der Vektoren im Test dokumentieren.
- OMM-Eingabe: Datensatz mit 6-stelliger NORAD-ID wird korrekt verarbeitet
- Koordinatentransformation ECI → ECEF → geodätisch gegen bekannte Werte
- Überflüge: synthetischer Orbit mit analytisch bekanntem Zenitdurchgang; AOS/TCA/LOS ± 1 s
- Sichtbarkeit: Erdschatten-Grenzfälle (Eintritt/Austritt)
- Fehlerfälle: zerfallene Bahn, Exzentrizität ≥ 1, NaN-Werte → definierter Fehler, kein Absturz
- Determinismus: gleiche Eingabe + gleiche Zeit = bitgleiches Ergebnis
- Property-based Tests (fast-check) für Koordinatenumrechnungen (Hin- und Rückweg)

## Pflichttests Ingest

Fixtures in `apps/ingest/test/fixtures/`:

| Fixture | Erwartung |
|---|---|
| gültige Antwort | Snapshot + Manifest geschrieben, Manifest zuletzt |
| leere Antwort | nichts veröffentlicht, Alarm |
| halbierte Objektzahl | nichts veröffentlicht, Alarm |
| ungültiges JSON | nichts veröffentlicht, Alarm |
| 10 % ungültige Datensätze | nichts veröffentlicht, Alarm |
| 1 % ungültige Datensätze | veröffentlicht ohne diese Datensätze, Warnung geloggt |
| HTTP 403 / 404 / 301 / 503 | kein Retry, Abbruch, Alarm |
| Timeout | max. 2 Retries mit Backoff, dann Abbruch |
| Überschreitung Größenlimit | Abbruch, Alarm |
| Speicher-Schreibfehler mitten im Lauf | altes Manifest bleibt unverändert gültig |
| Objektname mit `<script>` | wird als Text gespeichert, nicht verändert (Escaping ist Sache der Anzeige) |

Kein Test darf das echte Netzwerk oder CelesTrak aufrufen. CI blockiert ausgehende Anfragen in Unit- und Contract-Tests.

## Pflicht-E2E (Playwright)

Projekte: `chromium`, `firefox`, `webkit`, `Pixel 7`, `iPhone 14`, `iPad`.

1. **Smoke:** Startseite lädt, Globus oder 2D-Ansicht sichtbar, Objektanzahl > 0, Datenalter angezeigt
2. **Fallback-Kette:** Manifest blockiert → vorheriger Snapshot; alles blockiert → gebündelter Fallback mit Warnbanner
3. **Kein WebGL:** WebGL deaktiviert → 2D-Fallback funktioniert
4. **Suche & Auswahl:** „ISS“ suchen, auswählen, Detailpanel und Bahnlinie sichtbar
5. **Zeitsteuerung:** Pause, Zeitraffer, „Jetzt“
6. **Überflüge:** Standort per gemockter Geolocation, Liste erscheint; **Netzwerk-Mitschnitt enthält keine Koordinaten**
7. **Offline:** nach erstem Laden offline schalten, Neuladen → App funktioniert mit Cache
8. **Security-Header:** vorhanden auf `/` und `/api/*`; CSP verletzt nichts (Konsole ohne CSP-Fehler)
9. **XSS:** Snapshot-Fixture mit HTML im Objektnamen → wird als Text angezeigt
10. **Barrierefreiheit:** axe-core auf Hauptansicht und Listenansicht ohne ernste Befunde; komplette Bedienung per Tastatur
11. **Touch:** Tap-Auswahl auf mobilen Profilen, Bottom-Sheet bedienbar

E2E läuft gegen Fixture-Daten mit fester Simulationszeit (Uhr in Playwright einfrieren), damit Ergebnisse reproduzierbar sind.

## Performance-Tests

- 3D-Szene 60 s laufen lassen: mittlere fps protokollieren (Desktop-Ziel 60, mobile Emulation mit CPU-Drosselung 4× ≥ 30)
- Heap-Snapshot nach 1 min und nach 30 min: Wachstum < 10 %
- Lighthouse CI (2D-Modus und App-Shell): Performance, Accessibility, Best Practices ≥ 90

## Abdeckung

- `orbit-core` ≥ 90 % Zeilen und Zweige
- `schema` und Ingest ≥ 85 %
- Frontend: keine feste Quote, aber jede Funktion mit Logik (Qualitätsstufen, Fallback-Kette, i18n-Formatierung) hat Unit-Tests

## Regeln

- Flaky Tests werden nicht mit Retries versteckt, sondern behoben oder mit Issue-Link quarantänisiert (max. 7 Tage)
- Bugfix = zuerst ein Test, der den Bug reproduziert

## Umsetzungsstand (2026-11-10)

- Unit/Contract/Integration: 180+ Vitest-Tests; Coverage `orbit-core` ≈ 99 % Zeilen / 92 % Zweige (Schwellen in `vitest.config.ts`).
- SGP4: alle 32 Fälle aus `tcppver.out` (Δr < 1 m, Δv < 1 mm/s), Fall 33334 als definierter Fehlerfall.
- E2E: `e2e/*.spec.ts`, Server mit synthetischen Fixtures (`scripts/e2e-server.mjs`). Lokal verifiziert auf `chromium` und `Pixel 7`;
  `firefox`, `webkit`, `iPhone 14`, `iPad` laufen in CI.
- Abweichung: Die Playwright-Uhr wird nicht eingefroren, weil Cesium auf `requestAnimationFrame` angewiesen ist. Reproduzierbarkeit
  entsteht stattdessen durch Fixtures mit Epoche relativ zum Teststart; Tests prüfen Struktur und Verhalten, keine exakten Zeiten.
- Offen: ISS-Vergleich gegen eine unabhängige Referenz (< 1 min) und Lighthouse/Performance-/Lasttests (vor Go-Live, Phase 5–7).
