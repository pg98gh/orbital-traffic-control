---
name: writing-plans
description: Umsetzungsplan für eine mehrstufige Aufgabe schreiben (Dateien, Schnittstellen, Tests, Prüfschritte), bevor Code angefasst wird. Anwenden bei neuen Features, Phasen aus docs/BUILD_PLAN.md und größeren Refactorings.
license: MIT
---

# Pläne schreiben (OTC-Fassung)

> Quelle: `obra/superpowers` @ `522986dabe61efd8bee711a6ffe30df679cf6195`, Skill `writing-plans`,
> MIT (siehe `THIRD_PARTY_NOTICES.md`). Gekürzt, übersetzt, an BUILD_PLAN und CLAUDE.md angepasst.

Schreibe den Plan so, dass jemand ohne Kenntnis des Repos ihn Schritt für Schritt umsetzen kann.

**Ablage:** `docs/plans/JJJJ-MM-TT-<thema>.md` (Datum in UTC). Kleine Aufgaben (< 3 Schritte) brauchen keine Datei.

## Vorab

- **Passt es zur Phase?** `docs/BUILD_PLAN.md` lesen: Phase, Abnahmekriterien, Reihenfolge.
- **Umfang:** Mehrere unabhängige Teilsysteme → mehrere Pläne (CLAUDE.md: ein Feature = ein PR).
- **Regeln, die jede Aufgabe erbt:** SECURITY.md, Tech-Stack aus CLAUDE.md, Bundle-Budgets (FRONTEND.md),
  i18n DE+EN, UTC intern, keine Drittquellen aus dem Browser, keine neue Abhängigkeit ohne Begründung.

## Kopf des Plans

```markdown
# <Feature> – Umsetzungsplan

**Ziel:** <ein Satz>
**Ansatz:** <2–3 Sätze>
**Betroffene Pakete:** <apps/web, packages/orbit-core, deploy/helm/otc …>
**Phase / Abnahme:** <BUILD_PLAN-Phase, Kriterien>

## Globale Vorgaben
<Versionsgrenzen, Budgets, Sicherheitsregeln – je eine Zeile, Werte wörtlich>

## Review-Fokus
<bis zu 5 Eingaben/Fehlerfälle, die kein Test einer Aufgabe abdeckt, aber Nutzer treffen würden
(z. B. veraltete TLE, Standort verweigert, iOS Safari ohne WebGL2, Snapshot > Limit, Offline).
Für jeden Punkt einen Test der zuständigen Aufgabe zuordnen.>
```

## Aufgaben

Eine Aufgabe ist die kleinste Einheit mit eigenem Testzyklus, die ein Reviewer getrennt ablehnen könnte.
Setup, Konfiguration und Doku gehören in die Aufgabe, die sie braucht.

````markdown
### Aufgabe N: <Komponente>

**Dateien:** neu `…`, ändern `…`, Test `…`
**Schnittstellen:** nutzt `<Signatur>` · liefert `<Signatur mit Typen>`

- [ ] Rot werdenden Test schreiben (Code des Tests im Plan)
- [ ] `pnpm vitest run <pfad>` → erwartet: FAIL „<Meldung>“
- [ ] Minimal implementieren
- [ ] `pnpm vitest run <pfad>` → PASS, dann `pnpm test`
- [ ] Ggf. Doku (ARCHITECTURE-ADR, SECURITY, OPERATIONS) aktualisieren
- [ ] Commit mit aussagekräftiger Nachricht
````

Jeder Schritt ist **eine** Aktion mit prüfbarem Ergebnis (Befehl + erwartete Ausgabe).

## Abschluss des Plans

- Letzte Aufgabe: `/verify`, bei sicherheitsrelevanten Teilen `security-reviewer`,
  bei Orbit-Mathe `orbit-math-reviewer`, bei Deploy-/Helm-Änderungen `infra-hardening-auditor`.
- Was ein Mensch freigeben muss (Production, Secrets, Kosten, Rechtstexte), als eigener Punkt markieren.
