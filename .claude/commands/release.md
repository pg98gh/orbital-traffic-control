---
description: Production-Release vorbereiten (Deploy erfolgt erst nach menschlicher Freigabe)
argument-hint: <version, z. B. 1.4.0>
---

Ziel-Version: $ARGUMENTS

**Dieser Befehl bereitet einen Release vor. Den Tag pushen und damit Production auslösen darfst du erst, wenn der Mensch in diesem Chat ausdrücklich „Release freigegeben“ geschrieben hat.**

1. Prüfe: Branch `main`, sauberer Arbeitsbaum, lokaler Stand = `origin/main`.
2. Prüfe, dass die letzte Staging-Pipeline grün ist und der Staging-Smoke-Test bestanden hat.
3. Prüfe `/api/health` auf Staging: `status: ok`, Snapshot jünger als 6 h.
4. Prüfe die Go-Live- bzw. Release-Regeln in docs/DEPLOYMENT.md (Abwärtskompatibilität Worker ↔ Web, `schemaVersion`, kein Freitagnachmittag).
5. Changelog-Eintrag für $ARGUMENTS aus den PR-Titeln seit dem letzten Tag erstellen; Versionsnummern in `package.json`-Dateien anheben; als PR einreichen und mergen lassen.
6. Fasse für den Menschen zusammen:
   - enthaltene Änderungen
   - Risiken (Schema-, API-, CSP-Änderungen)
   - Rollback-Plan (Web, Worker, Daten) mit den konkreten Befehlen aus DEPLOYMENT.md
7. **Stopp. Warte auf Freigabe.**
8. Nach Freigabe: signierten Tag `v$ARGUMENTS` erstellen und pushen. Die Pipeline `release.yml` übernimmt; das GitHub-Environment `production` verlangt zusätzlich die Freigabe im GitHub-UI.
9. Pipeline beobachten. Nach dem Deploy: Smoke-Test Production (`/`, `/api/health`, `/api/manifest`, Security-Header).
10. Bei Fehlschlag: Rollback-Plan dem Menschen vorlegen und erst nach Bestätigung ausführen (sofern die Pipeline nicht bereits automatisch zurückgerollt hat).
