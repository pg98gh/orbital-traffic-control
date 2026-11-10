# Architektur

## Leitprinzipien

1. **Statisch zuerst.** Die App ist eine statische Web-App. Die gesamte Orbitberechnung passiert im Browser. Der Server liefert nur Dateien aus.
2. **Ein Snapshot, viele Leser.** Ein einziger Ingest-Job holt Daten von der Quelle; alle Nutzer lesen denselben, am Edge gecachten Snapshot. Die Last auf der Datenquelle ist unabhängig von der Nutzerzahl.
3. **Degradieren statt ausfallen.** Jede Stufe hat einen Fallback. Lieber alte Daten mit Warnhinweis als ein leerer Bildschirm.
4. **Keine Personendaten serverseitig.** Standort, Favoriten, Einstellungen bleiben auf dem Gerät.

## Systemübersicht

```
                 alle 2 h (Cron)
CelesTrak  ───────────────────────►  Ingest-Worker  ──validiert──►  R2
(OMM JSON)                           (apps/ingest)                  ├─ snapshots/<sha256>.json.gz   (immutable)
                                                                    ├─ manifest.json                (Zeiger, kurz gecacht)
                                                                    └─ satcat-meta.json.gz          (optional)

Browser ──► Cloudflare Pages (HTML, JS, Cesium-Assets, Fallback-Snapshot)
        └─► /api/manifest  ──► /api/snapshot/<hash>   (Edge-Cache, global)
```

## Komponenten

### `packages/schema`
- zod-Schemas für: OMM-Datensatz, Snapshot, Manifest, Health-Antwort
- Exportiert Typen per `z.infer`. Keine handgeschriebenen Duplikat-Typen.

### `packages/orbit-core`
- Reine Funktionen, deterministisch, ohne DOM, ohne `fetch`, ohne globale Zeit (`Date.now()` wird immer als Parameter übergeben)
- Läuft identisch im Web Worker, in Node (Tests) und im Cloudflare Worker

### `apps/ingest` (Cloudflare Worker)
- `scheduled()`: Abruf → Validierung → Normalisierung → Komprimierung → Hash → R2-Schreiben → Manifest-Update (in genau dieser Reihenfolge; Manifest wird **zuletzt** geschrieben)
- `fetch()`: liefert `/api/*` mit Cache-Headern
- Kein Zustand außer R2. Kein Datenbank-Server.

### `apps/web`
- Haupt-Thread: UI, Cesium-Rendering, Eingaben
- `propagation.worker.ts`: hält alle satrecs, propagiert im Takt, sendet `Float64Array` per Transfer
- `passes.worker.ts`: Überflug-Berechnung (rechenintensiv, getrennt, damit das Rendering nie ruckelt)
- Service Worker: Offline-Cache für App-Shell + letzten Snapshot

## Datenformate

### Manifest (`/api/manifest`)
```json
{
  "schemaVersion": 1,
  "current":  { "hash": "sha256…", "createdAt": "2026-11-09T20:00:12Z", "objectCount": 31842, "bytes": 2345678 },
  "previous": { "hash": "sha256…", "createdAt": "2026-11-09T18:00:09Z", "objectCount": 31830, "bytes": 2344001 },
  "sources":  [{ "name": "CelesTrak", "group": "active", "fetchedAt": "…", "status": "ok" }]
}
```

### Snapshot
- gzip-komprimiertes JSON, Array normalisierter OMM-Datensätze + Kategorie
- Feldnamen kompakt halten, aber alle für SGP4 nötigen OMM-Felder unverändert übernehmen
- NORAD-ID als **String/Zahl ohne Längenannahme** (6-stellige Katalognummern existieren, siehe DATA_SOURCES.md)

## Lade-Kette im Browser (Fallback-Reihenfolge)

1. `GET /api/manifest` (Timeout 5 s) → `GET /api/snapshot/<current.hash>`
2. Bei Fehler: `previous.hash`
3. Bei Fehler: Snapshot aus Service-Worker-Cache (letzter erfolgreich geladener)
4. Bei Fehler: mit dem Build ausgelieferter Fallback-Snapshot (`/fallback/snapshot.json.gz`, wird bei jedem Release erzeugt)
5. Nur wenn alles scheitert: Fehlerseite mit Erklärung und „Erneut versuchen“

Jede Stufe ab 2 zeigt ein sichtbares Banner mit dem Datenalter. Daten älter als 7 Tage: deutliche Warnung, dass Positionen ungenau sind.

## Caching

| Ressource | Cache-Control |
|---|---|
| `/assets/*` (gehashte Dateinamen) | `public, max-age=31536000, immutable` |
| `/api/snapshot/<hash>` | `public, max-age=31536000, immutable` |
| `/api/manifest` | `public, max-age=60, stale-while-revalidate=600, stale-if-error=86400` |
| `/index.html` | `no-cache` (immer revalidieren) |
| `/api/health` | `no-store` |

Weil Snapshots inhaltsadressiert sind, gibt es nie Cache-Invalidierungsprobleme: neuer Inhalt = neue URL.

## Laufzeit-Takt

- Positionsupdate: 1 Hz (zwischen den Ticks interpoliert Cesium nicht; bei Bedarf lineare Interpolation im Haupt-Thread)
- Bei inaktivem Tab (`visibilitychange`): Propagation pausieren
- Manifest-Neuabfrage: alle 30 Minuten und beim Zurückkehren in den Tab
- Snapshot-Wechsel im laufenden Betrieb ohne Neuladen der Seite

## Entscheidungslog (ADR-Notizen)

Format: `### ADR-NNN: Titel` · Datum · Kontext · Entscheidung · Konsequenzen

### ADR-001: Berechnung im Client statt Positions-API
- **Kontext:** Server-seitige Positionsberechnung würde pro Nutzer und Sekunde Last erzeugen.
- **Entscheidung:** SGP4 läuft im Browser; Server liefert nur Bahnelemente.
- **Konsequenzen:** Nahezu unbegrenzte Skalierung bei konstanten Kosten; schwache Geräte brauchen Qualitätsstufen.

### ADR-002: Kein Cesium Ion
- **Kontext:** Ion braucht ein Token und erzeugt eine externe Laufzeitabhängigkeit.
- **Entscheidung:** Gebündelte Erdtextur; optional später selbst gehostete Kacheln mit geprüfter Lizenz.
- **Konsequenzen:** Keine Secrets im Frontend, kein Ausfall bei Drittanbieter-Störung; weniger Detail beim Heranzoomen.

### ADR-003: OMM statt TLE
- **Kontext:** Neue Objekte haben 6-stellige Katalognummern, die im TLE-Format nicht darstellbar sind.
- **Entscheidung:** Ausschließlich OMM (JSON) verarbeiten.
- **Konsequenzen:** Bibliothek muss OMM-Eingabe unterstützen (in Phase 1 verifizieren).
