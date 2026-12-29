---
name: test-driven-development
description: Test zuerst, rot sehen, minimal grün machen. Pflicht für packages/orbit-core und die Ingest-Validierung, empfohlen für jede neue Logik und jeden Bugfix. Anwenden, bevor Implementierungscode geschrieben wird.
license: MIT
---

# Test-Driven Development (OTC-Fassung)

> Quelle: `obra/superpowers` @ `522986dabe61efd8bee711a6ffe30df679cf6195`, Skill `test-driven-development`,
> MIT (siehe `THIRD_PARTY_NOTICES.md`). Gekürzt, übersetzt, an Vitest/pnpm angepasst.

**Grundsatz:** Wer den Test nicht scheitern sah, weiß nicht, ob er das Richtige prüft.

## Wann

- **Immer:** `packages/orbit-core` (CLAUDE.md, Coverage ≥ 90 %), Ingest-Validierung (`apps/ingest`,
  `packages/schema`), Sicherheitsfixes (Regressionstest für den Angriff), Bugfixes.
- **Mit Augenmaß:** reine Konfiguration (Helm-Values, Workflows → dort `scripts/docker-checks.sh helm lint-infra`),
  Doku, generierter Code. Im Zweifel den Menschen fragen.

## Zyklus

1. **ROT:** Einen kleinen Test für genau ein Verhalten schreiben. Klarer Name, echter Code statt Mocks
   (Mocks nur an Systemgrenzen: Netz, Uhr, Dateisystem; Beispiele: `fetchImpl`, `resolveHost`, `now`).
2. **Rot prüfen (Pflicht):** `pnpm vitest run <pfad/zum/test>`
   - Er muss *scheitern*, nicht *abstürzen* (Tippfehler/Import zählen nicht).
   - Die Fehlermeldung muss das fehlende Verhalten zeigen.
   - Er ist sofort grün? Dann prüft er Bestehendes → Test ändern.
3. **GRÜN:** Die einfachste Implementierung, die den Test besteht. Keine Optionen „für später“.
4. **Grün prüfen (Pflicht):** derselbe Test, danach die **ganze Suite** `pnpm test`.
   Jeder rote Test – auch einer, den du nicht verursacht hast – gehört mit Namen in den Bericht.
5. **REFACTOR:** Nur bei Grün: Duplikate entfernen, Namen verbessern. Danach wieder `pnpm test`.

## OTC-Besonderheiten

- **Orbit-Mathe:** Referenzwerte aus veröffentlichten Quellen (Vallado-Testfälle, bekannte ISS-Überflüge)
  mit Toleranz und Begründung im Test; danach Agent `orbit-math-reviewer`.
- **Zeit:** intern immer UTC-Millisekunden; Tests setzen die Zeit explizit (kein `Date.now()` im Testfall).
- **Eingaben aus Drittquellen:** für jede Validierungsregel ein Fall „gültig“, „knapp ungültig“, „bösartig“
  (zu groß, falscher Typ, Steuerzeichen, Prototype-Pollution-Schlüssel).
- **Regressionstest-Gegenprobe:** Fix zurücknehmen → Test muss rot werden → Fix wieder einspielen.

## Ausreden, die nicht zählen

| Ausrede | Realität |
|---|---|
| „Zu einfach zum Testen“ | Einfacher Code bricht auch; der Test kostet eine Minute. |
| „Ich teste hinterher“ | Ein Test, der sofort grün ist, beweist nichts. |
| „Hab's manuell probiert“ | Nicht wiederholbar, nicht in CI. |
| „Nur diesmal“ | Genau so entstehen die Lücken, die CI später findet. |

Schon Code ohne Test geschrieben? Test schreiben, Code kurz entfernen bzw. auskommentieren,
Rot sehen, Code zurück, Grün sehen. Erst dann ist der Test belastbar.
