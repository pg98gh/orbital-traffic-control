---
name: verification-before-completion
description: Beweis vor Behauptung. Anwenden, bevor du sagst, dass etwas fertig, behoben oder grün ist, und vor jedem Commit, Push oder PR.
license: MIT
---

# Verifikation vor Abschluss (OTC-Fassung)

> Quelle: `obra/superpowers` @ `522986dabe61efd8bee711a6ffe30df679cf6195`, Skill `verification-before-completion`,
> MIT (siehe `THIRD_PARTY_NOTICES.md`). Übersetzt, auf die OTC-Befehle zugeschnitten.

```
KEINE ERFOLGSMELDUNG OHNE FRISCHEN BEWEIS AUS DIESER NACHRICHT
```

## Ablauf

1. **Welcher Befehl beweist die Aussage?** (Tabelle unten)
2. **Vollständig ausführen**, nicht nur einen Teil.
3. **Ausgabe lesen:** Exit-Code, Anzahl Tests/Fehler, Warnungen.
4. **Erst dann** die Aussage treffen – mit Zahl (z. B. „370 Tests grün, Bundle 47,0/150 KB“).
   Gescheitert oder nicht ausgeführt? Genau das sagen, mit Ausgabe.

| Aussage | Beweis | Reicht nicht |
|---|---|---|
| Tests grün | `pnpm test` (ganze Suite, 0 failed) | ein einzelner Testfile, alter Lauf |
| Lint sauber | `pnpm lint` (ESLint **und** Prettier) | nur ESLint |
| Typen korrekt | `pnpm typecheck` | Lint grün |
| Build ok | `pnpm build` + `pnpm size` | Typecheck grün |
| E2E ok | `pnpm test:e2e` oder `pnpm docker:e2e` | Unit-Tests grün |
| Image/Helm/Workflows ok | `scripts/docker-checks.sh image helm lint-infra trivy` | „Dockerfile sieht gut aus“ |
| Kein Secret im Commit | Commit-Hook + `scripts/docker-checks.sh gitleaks` | „hab nichts gesehen“ |
| CI grün | `gh api …/commits/<sha>/check-runs`, alle `success` | lokal grün |
| Agent hat's erledigt | `git diff` selbst prüfen | Erfolgsmeldung des Agents |
| Sicherheitsrelevant ok | `security-reviewer` ohne offene Befunde | eigene Einschätzung |

Kurzform aller lokalen Pflichtchecks: `/verify`.

## Warnsignale

„sollte“, „müsste“, „wahrscheinlich“, „sieht gut aus“, Zufriedenheit vor dem Lauf, Commit/Push ohne Lauf,
nur Teilmengen geprüft, Ergebnis eines Subagents ungeprüft weitergegeben.

## Ehrlich berichten

- Was nicht geprüft werden konnte (z. B. Netzsperre in der Sandbox, CI wegen Abrechnung nicht gestartet),
  steht ausdrücklich im Bericht, samt Grund.
- Ein übersprungener Schritt ist ein übersprungener Schritt, kein „vermutlich ok“.
