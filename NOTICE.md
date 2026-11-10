# NOTICE – Drittanbieter-Komponenten

Die vollständigen Lizenztexte aller im Frontend gebündelten Laufzeit-Abhängigkeiten werden bei jedem Build automatisch
nach `apps/web/dist/licenses.txt` geschrieben (ausgeliefert unter `/licenses.txt`) und in CI gegen die erlaubten Lizenzen
geprüft (`scripts/license-check.mjs`).

| Komponente | Lizenz | Verwendung |
|---|---|---|
| CesiumJS (`@cesium/engine`, `@cesium/core`) | Apache-2.0 | 3D-Globus; mit Patch `patches/@cesium__engine@26.5.0.patch` (CSP, ADR-006) |
| Natural Earth II (mit CesiumJS ausgeliefert) | gemeinfrei (Natural Earth) | Erdtextur 3D und 2D – **vor Release Lizenzangabe erneut prüfen** |
| satellite.js | MIT | SGP4/SDP4 |
| zod | MIT | Validierung |
| pako (transitiv, Cesium) | MIT AND Zlib | Dekompression – Freigabe ausstehend (SECURITY.md A-5) |
| tslib (transitiv) | 0BSD | Laufzeithilfen – Freigabe ausstehend (SECURITY.md A-5) |
| weitere transitive Pakete | MIT / Apache-2.0 / ISC / BSD-3-Clause / MPL-2.0 | siehe `licenses.txt` |

Testdaten: `packages/orbit-core/test/fixtures/` (SGP4-Verifikationsvektoren, Vallado et al. 2006, via PyPI-Paket `sgp4`, MIT).
Bahndaten zur Laufzeit: CelesTrak (Nutzungsbedingungen siehe `docs/DATA_SOURCES.md`).
Städteliste: eigene Zusammenstellung geografischer Koordinaten (`apps/web/DATA.md`).
