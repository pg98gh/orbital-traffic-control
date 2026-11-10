---
description: Aktuellen Branch als PR mit Preview-Deployment bereitstellen
---

1. Führe `/verify` aus. Nur bei grünem Ergebnis weitermachen.
2. Stelle sicher, dass du **nicht** auf `main` bist. Falls doch: stoppen und den Menschen fragen.
3. Commit-Nachricht im Conventional-Commits-Format (`feat:`, `fix:`, `chore:` …).
4. Push des Branches (niemals `--force`; falls nötig `--force-with-lease` nur nach Rückfrage).
5. PR öffnen (z. B. mit `gh pr create`) mit:
   - Zusammenfassung: was und warum
   - Bezug zur Phase in docs/BUILD_PLAN.md
   - Begründung für neue Abhängigkeiten oder CSP-Änderungen
   - ausgefüllte Definition-of-Done-Checkliste aus CLAUDE.md
6. Warte auf die CI (`gh pr checks --watch`). Das Preview-Deployment erzeugt die CI selbst. Du deployst nicht manuell.
7. Öffne die Preview-URL aus dem PR-Kommentar und prüfe: Seite lädt, Objekte sichtbar, Datenalter-Anzeige, keine Konsolenfehler, Security-Header vorhanden.
8. Melde dem Menschen: PR-Link, Preview-Link, CI-Status, Auffälligkeiten.

Dieser Befehl berührt niemals Staging- oder Production-Ressourcen.
