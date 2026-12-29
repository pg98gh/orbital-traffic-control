---
name: systematic-debugging
description: Ursache finden vor dem Fix. Anwenden bei jedem Bug, roten Test, CI-Fehler, Ingest-Halt oder unerwartetem Verhalten, bevor eine Lösung vorgeschlagen wird.
license: MIT
---

# Systematisches Debugging (OTC-Fassung)

> Quelle: `obra/superpowers` @ `522986dabe61efd8bee711a6ffe30df679cf6195`, Skill `systematic-debugging`,
> MIT (siehe `THIRD_PARTY_NOTICES.md`). Gekürzt, übersetzt, um OTC-Schichten ergänzt.

**Eisernes Gesetz:** Kein Fix ohne Ursachenanalyse. Symptom-Fixes sind Fehlschläge.

## Phase 1: Ursache untersuchen

1. **Fehlermeldung vollständig lesen** – Stacktrace, Dateipfad, Zeilennummer, Exit-Code.
   CI: `gh api repos/{owner}/{repo}/commits/<sha>/check-runs`, Logs über `actions/jobs/<id>/logs`,
   Annotations über `check-runs/<id>/annotations` (zeigt auch „Job nicht gestartet“).
2. **Zuverlässig reproduzieren** – lokal mit demselben Befehl wie in CI (`pnpm …`, `scripts/docker-checks.sh …`,
   `docker compose --profile e2e run --rm e2e`). Nicht reproduzierbar → mehr Daten, nicht raten.
3. **Letzte Änderungen prüfen** – `git log --oneline -10`, `git diff`, Lockfile, Basis-Image-Digests, Node-Version.
4. **An Schichtgrenzen messen**, bevor du etwas änderst:

   | Schicht | Was prüfen |
   |---|---|
   | Quelle → Ingest | `urlguard`-Entscheidung, HTTP-Status, Validierungsfehler (`SourceNetworkError`, Halt-Grund) |
   | Ingest → Store | Manifest/`state.json` in `.data/store`, Hashes, `previous` |
   | Store → Server | `/api/manifest`, `/api/health`, Cache-Header, `DataStore`-Log |
   | Server → Browser | CSP-Verstöße (`/api/csp-report`), Konsole, Netzwerk-Tab |
   | Worker | SGP4-Fehlercodes, Epoche vs. Jetzt (UTC!) |

   Einmal mit Diagnose-Ausgabe laufen lassen, dann die *eine* kaputte Schicht untersuchen.
   Diagnose-Ausgaben nie mit Secrets oder Standortdaten (SECURITY.md).
5. **Datenfluss rückwärts verfolgen** – Woher kommt der falsche Wert? Wer hat ihn übergeben? Am Ursprung fixen.

## Phase 2: Muster vergleichen

- Funktionierendes Gegenstück im Repo suchen (ähnliche Route, ähnlicher Test, letzter grüner Commit).
- Unterschiede vollständig auflisten, auch „kann nicht sein“-Kandidaten.

## Phase 3: Hypothese prüfen

- Genau **eine** Hypothese formulieren: „X ist die Ursache, weil Y.“
- Mit der kleinsten Änderung prüfen; eine Variable zur Zeit. Falsch → zurücknehmen, neue Hypothese.

## Phase 4: Beheben

1. Rot werdenden Test schreiben, der den Bug zeigt (Skill `test-driven-development`).
2. Einen Fix an der Ursache. Keine „wenn ich schon dabei bin“-Änderungen.
3. `/verify` komplett.
4. **Drei Fixes gescheitert?** Stopp. Nicht weiter probieren, sondern Architektur/Annahme hinterfragen
   und mit dem Menschen besprechen.

## Warnsignale

„Schnell mal probieren“, „wahrscheinlich ist es X“, mehrere Änderungen auf einmal, Test abschwächen
oder überspringen, damit CI grün wird (verboten), Fehler mit `catch {}` verschlucken (verboten).
