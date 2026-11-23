# Frontend: Rendering, Performance, Geräte

## Rendering-Regeln

- Cesium `Viewer` minimal konfigurieren: keine Ion-Dienste, kein Standard-Geocoder, kein Ion-Imagery, `requestRenderMode` an (nur rendern bei Änderung) außer bei laufender Zeit
- Objekte über **`PointPrimitiveCollection`**, niemals über die Entity-API (zu langsam ab einigen Tausend Objekten)
- Positionen kommen als `Float64Array` aus dem Worker; Primitive werden in-place aktualisiert, nicht neu erzeugt
- Labels nur für ausgewähltes Objekt und Raumstationen
- Bahnlinie nur für das ausgewählte Objekt, als `Polyline` mit ~180 Stützpunkten
- `resolutionScale` an `devicePixelRatio` und Qualitätsstufe koppeln (max. 2)
- Picking: bei Touch mit größerem Toleranzradius (mind. 24 px)

## Qualitätsstufen

Automatische Wahl beim Start (Software-WebGL wie llvmpipe/SwiftShader → „Niedrig“), danach lastgesteuert über die mittlere **Renderdauer** der letzten 8 Frames (> 33 ms → eine Stufe herab; liegt der Median der letzten 3 Frames über 200 ms, sofort; 5 s Abkühlzeit). Die Bildrate selbst ist im `requestRenderMode` kein Leistungsmaß, weil nur bei Änderungen gerendert wird. Nutzer kann manuell überschreiben.

| Stufe | Kriterium | Objekte | Auflösung | Effekte |
|---|---|---|---|---|
| Hoch | Desktop-GPU, ≥ 55 fps | alle | DPR (max. 2) | Atmosphäre, Beleuchtung, Bahnlinien |
| Mittel | Tablet/neueres Phone, ≥ 30 fps | alle | DPR × 0,75 | Atmosphäre aus |
| Niedrig | < 30 fps oder `navigator.deviceMemory` ≤ 2 | ohne Trümmer (zuschaltbar) | 1,0 | minimal |
| 2D | kein WebGL, WebGL-Kontextverlust nicht behebbar, oder Nutzerwahl | alle (Canvas) | – | – |

- `webglcontextlost` behandeln: Rendering stoppen, Hinweis zeigen, Wiederherstellung versuchen, sonst 2D-Fallback
- Batterie schonen: bei verstecktem Tab alles pausieren; bei Stufe „Niedrig“ Update-Takt auf 0,5 Hz

## Performance-Budgets (in CI per `pnpm size` erzwungen)

| Asset | Budget (gzip) |
|---|---|
| Initiales JS ohne Cesium (App-Shell, 2D-Fallback) | ≤ 150 KB |
| Cesium-Chunk (lazy geladen) | so klein wie möglich, nur benötigte Module; Größe dokumentieren und Regressionen > 5 % blockieren |
| Snapshot | ≤ 5 MB |
| Erste sinnvolle Anzeige (2D-Shell) auf 4G | ≤ 2,5 s |

- Cesium wird **erst nach** dem Rendern der App-Shell dynamisch importiert
- Statische Cesium-Assets (Workers, Widgets, Texturen) per Vite-Plugin oder Kopierschritt mitbündeln; `CESIUM_BASE_URL` auf eigenen Pfad setzen

## Gerätematrix (Pflicht vor Release)

| Klasse | Browser | Mindestanforderung |
|---|---|---|
| Desktop | Chrome, Edge, Firefox, Safari (jeweils aktuelle + vorherige Hauptversion) | 3D, 60 fps |
| Android | Chrome aktuell | 3D Mittel, ≥ 30 fps |
| iOS / iPadOS | Safari aktuell + vorherige Hauptversion | 3D Mittel, ≥ 30 fps |
| Altgerät / kein WebGL | beliebig | 2D-Fallback funktionsfähig |

Automatisiert: Playwright mit Chromium, WebKit, Firefox und Geräteprofilen (Pixel, iPhone, iPad). Manuell vor Release: mindestens ein echtes iPhone und ein echtes Android-Gerät.

## Mobile Besonderheiten

- `viewport-fit=cover` + `env(safe-area-inset-*)` für Notch-Geräte
- Höhe mit `100dvh`, nicht `100vh`
- Touch-Ziele ≥ 44 × 44 px
- Gesten: Ein-Finger drehen, zwei Finger zoomen/neigen; Seiten-Zoom des Browsers nicht blockieren, außer auf der Canvas-Fläche
- Hoch- und Querformat; Panels als Bottom-Sheet im Hochformat
- iOS: Benachrichtigungen nur als installierte PWA. Die App erklärt das dem Nutzer, statt stumm zu scheitern

## PWA

- Web-App-Manifest mit Name, Icons (192, 512, maskable), `display: standalone`, Theme-Farben
- Service Worker: App-Shell vorab cachen; Snapshots „network first, cache fallback“; maximal 2 Snapshots im Cache halten
- Update-Strategie: neuer Service Worker → dezenter Hinweis „Neue Version verfügbar – neu laden“, kein erzwungenes Neuladen

## Barrierefreiheit (WCAG 2.2 AA)

- Alle Bedienelemente per Tastatur erreichbar, sichtbarer Fokus
- Die 3D-Szene ist für Screenreader nicht nutzbar: Daher gibt es eine **Listenansicht** (Tabelle der Objekte mit Suche, Filter, nächsten Überflügen) mit gleichem Informationsgehalt
- `prefers-reduced-motion`: keine automatischen Kamerafahrten, Zeitraffer nur auf Nutzeraktion
- Farbe nie als einziges Unterscheidungsmerkmal; Kategorien zusätzlich per Form/Legende
- Kontrast ≥ 4,5:1 für Text; Live-Bereiche (`aria-live="polite"`) für Überflug-Countdown sparsam

## Internationalisierung

- Deutsch und Englisch; Sprache aus `navigator.language`, umschaltbar
- Zahlen, Daten, Zeiten über `Intl.*`; Einheiten metrisch, optional imperial
- Keine verketteten Strings; Platzhalter im Übersetzungsschlüssel

## Zustand & Speicherung

- Einstellungen und (Opt-in) Standort in `localStorage`, jeder Zugriff in `try/catch` (privater Modus, blockierter Speicher)
- URL-Parameter nur für Objektauswahl und Kamera; **niemals Standortkoordinaten in die URL**
- Cesium-Chunk (lazy, `render/globe3d.ts`): Baseline ≈ 1,0 MB gzip in `apps/web/size-baseline.json`; `pnpm size` blockiert Regressionen > 5 %.
