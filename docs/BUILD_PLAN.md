# Build-Plan

## Stand (2026-11-10)

| Phase | Stand | Offen (Abnahme) |
|---|---|---|
| 0 Fundament | umgesetzt (Workspace, strict TS, ESLint+security, Prettier, CI, Dependabot, gitleaks) | CI-Lauf auf GitHub; Branch-Schutz (Mensch) |
| 1 Orbit-Kern | umgesetzt, 32 SGP4-Referenzfälle < 1 m, ≈ 99 % Coverage, 50 000 Objekte ≈ 28 ms | Review `orbit-math-reviewer` |
| 2 Ingest & API | umgesetzt (Kubernetes-Variante, ADR-004/005), alle Contract-Tests | CelesTrak-URL gegen Live-Doku prüfen |
| 3 Globus-MVP | umgesetzt (Cesium ohne Ion, Worker, PointPrimitives, Lade-Kette) | fps/Heap auf echten Geräten messen |
| 4 Interaktion | umgesetzt (Details, Bahnlinie, Suche, Filter, Zeitsteuerung, teilbarer Link) | E2E auf allen Browsern in CI |
| 5 Überflug-Alarm | umgesetzt (Geolocation/Städte, Liste, Polardiagramm, Benachrichtigung, Netzwerk-Mitschnitt-Test) | ISS-Vergleich mit unabhängiger Referenz |
| 6 Geräte & PWA | umgesetzt (2D-Fallback, Qualitätsstufen, PWA/Offline, a11y, DE/EN) | Gerätematrix manuell, Lighthouse |
| 7 Produktionsreife | Header/CSP + Report-Endpunkt, Staging/Production-Pipelines, Alarme, Rollback-Werkzeuge, Rechtstext-Entwürfe | Rollback-Übung, Lasttest, externe Checks, Go-Live-Freigabe |

Arbeite die Phasen strikt nacheinander ab. Eine Phase gilt erst als fertig, wenn alle Abnahmekriterien erfüllt sind und `/verify` grün ist. Am Ende jeder Phase: kurze Zusammenfassung an den Menschen, was fertig ist und was offen bleibt.

---

## Phase 0: Fundament

**Ziel:** Leeres, aber vollständig abgesichertes Monorepo mit CI.

- pnpm-Workspace mit `apps/web`, `apps/ingest`, `packages/orbit-core`, `packages/schema`
- TypeScript strict (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`)
- ESLint (inkl. `eslint-plugin-security`), Prettier, EditorConfig
- `.nvmrc`, `packageManager`-Feld, Lockfile committet
- Alle Scripts aus CLAUDE.md angelegt
- GitHub Actions: `ci.yml` (lint, typecheck, test, build) auf jedem PR
- Renovate oder Dependabot konfiguriert, Actions per Commit-SHA gepinnt
- `.gitignore` deckt `.env*`, `.wrangler/`, `dist/`, `coverage/` ab
- Secret-Scanning in CI (z. B. gitleaks)

**Abnahme:** CI läuft grün auf einem leeren PR; ein absichtlich eingecheckter Fake-Secret-String lässt CI fehlschlagen.

---

## Phase 1: Orbit-Kern (`packages/orbit-core`)

**Ziel:** Korrekte, getestete Orbitmathematik ohne UI.

- OMM-JSON → satrec (über satellite.js)
- `propagate(satrec, timeMs)` → ECI, ECEF, geodätisch (lat/lon/alt), Geschwindigkeit
- Batch-Propagation in typisiertes Array (`Float64Array`, 3 Werte pro Objekt) für Worker-Transfer
- Bahnparameter ableiten: Periode, Apogäum, Perigäum, Inklination, Orbitklasse (LEO/MEO/GEO/HEO)
- Überflug-Vorhersage: für Beobachter (lat, lon, Höhe) alle Überflüge der nächsten N Stunden mit AOS/TCA/LOS, max. Elevation, Richtung (Azimut)
- Sichtbarkeit: Objekt beleuchtet + Beobachter in Dämmerung/Nacht (Sonnenstand < −6°)
- Fehlerbehandlung: SGP4-Fehlercodes (z. B. zerfallene Bahn) → Objekt als „ungültig“ markieren, nicht abstürzen

**Abnahme:** Alle Referenztests aus TESTING.md (SGP4-Verifikationsvektoren) bestanden; Abdeckung ≥ 90 %; 50.000 Objekte werden in einem Worker in < 50 ms auf einem Desktop propagiert.

---

## Phase 2: Ingest & Daten-API (`apps/ingest`)

**Ziel:** Zuverlässiger, validierter Snapshot der Orbitdaten.

- Cron-Trigger (Intervall laut DATA_SOURCES.md, nicht häufiger)
- Abruf aller konfigurierten Gruppen nacheinander, mit Timeout, Größenlimit, Retry mit Backoff
- Validierung jedes Datensatzes mit zod; Plausibilitätsprüfungen (DATA_SOURCES.md)
- Snapshot schreiben: inhaltsadressiert `snapshots/<sha256>.json.gz` (immutable) + `manifest.json` (Zeiger)
- Vorherigen Snapshot im Manifest als `previous` behalten
- Endpunkte: `GET /api/manifest`, `GET /api/snapshot/<hash>`, `GET /api/health`
- Strukturierte Logs (JSON), keine Nutzer-IPs speichern

**Abnahme:** Contract-Tests mit kaputten, leeren, zu großen und halbierten Fixtures bestanden. In jedem Fall bleibt der letzte gute Snapshot aktiv.

---

## Phase 3: Globus-MVP (`apps/web`)

**Ziel:** Alle Objekte live auf dem 3D-Globus.

- Cesium ohne Ion-Token, mit gebündelter NaturalEarthII-Textur
- Lade-Kette: Manifest → Snapshot → Fallback (ARCHITECTURE.md)
- Propagation im Web Worker, 1 Hz, Positionen per Transferable an den Haupt-Thread
- Darstellung via `PointPrimitiveCollection` (nicht Entity-API), Farbe nach Kategorie
- Datenalter-Anzeige (z. B. „Bahndaten von vor 3 h“), Warnbanner bei veralteten Daten

**Abnahme:** 60 fps auf Desktop, ≥ 30 fps auf einem Mittelklasse-Smartphone mit allen aktiven Objekten; kein Memory-Leak über 30 Minuten (Heap stabil).

---

## Phase 4: Interaktion

- Klick/Tap auf Objekt → Detailpanel (Name, NORAD-ID, COSPAR-ID, Höhe, Geschwindigkeit, Bahnparameter, Datenalter)
- Bahnlinie (eine Umlaufperiode) für ausgewähltes Objekt
- Suche nach Name oder NORAD-ID (Debounce, Tastatur bedienbar)
- Filter nach Kategorie (Stationen, Starlink, GPS/GNSS, Wetter, Trümmer, Sonstige) und Orbitklasse
- Zeitsteuerung: Pause, 1×/10×/100×/1000×, Zeitschieber ±24 h, „Jetzt“-Knopf
- Teilbarer Link: URL-Parameter für ausgewähltes Objekt und Kamera (ohne Standortdaten!)

**Abnahme:** E2E-Tests für alle Interaktionen auf Desktop und Touch grün.

---

## Phase 5: Überflug-Alarm

- Standort per Geolocation-API (nur nach Klick des Nutzers) **oder** manuell per Städtesuche (gebündelte Liste, kein externer Geocoder)
- Liste der nächsten sichtbaren Überflüge (ISS + wählbare Objekte) mit Countdown
- Benachrichtigung über Notification-API, wenn erlaubt; auf iOS nur als installierte PWA
- Himmelsrichtungs-Ansicht: Pfad am Himmel als Polardiagramm
- Standort ausschließlich im Speicher bzw. optional lokal im Browser (Opt-in), nie gesendet

**Abnahme:** Vorhersage für ISS weicht stichprobenartig < 1 Minute von einer unabhängigen Referenz ab; Netzwerk-Mitschnitt im E2E-Test beweist: keine Koordinaten verlassen das Gerät.

---

## Phase 6: Gerätekompatibilität & PWA

- WebGL-Erkennung; automatischer 2D-Fallback (Canvas, äquirektanguläre Karte)
- Qualitätsstufen automatisch nach Gerät (Auflösungsskalierung, Punktanzahl, Bahnlinien)
- PWA: Manifest, Icons, Service Worker, Offline-Betrieb mit letztem Snapshot
- Barrierefreiheit: Tastatur, Screenreader-Listenansicht, `prefers-reduced-motion`, Kontraste
- i18n Deutsch/Englisch

**Abnahme:** Gerätematrix aus FRONTEND.md vollständig getestet; Lighthouse ≥ 90 in Performance (2D-Modus), Accessibility, Best Practices.

---

## Phase 7: Produktionsreife

- Security-Header + CSP (SECURITY.md), CSP-Report-Endpunkt
- Staging- und Production-Umgebung, Freigabe per Approval (DEPLOYMENT.md)
- Externes Uptime- und Frische-Monitoring, Alarme (OPERATIONS.md)
- Rollback für Web, Worker und Daten geübt und dokumentiert
- Impressum- und Datenschutz-Entwürfe, Quellen- und Lizenzhinweise (Attribution) im UI
- Lasttest der Daten-API

**Abnahme:** Rollback-Übung erfolgreich; alle Runbooks einmal trocken durchgespielt; Mensch gibt Go-Live frei.

---

## Ausbaustufen (erst nach Go-Live)

- Weltraumwetter-Overlay (NOAA SWPC)
- Annäherungs-Hinweise zwischen Objekten (nur als „Visualisierung“, ausdrücklich keine Kollisionswarnung)
- AR-Himmelsansicht (DeviceOrientation, Kamera)
- Zeitmaschine: historische Snapshots
