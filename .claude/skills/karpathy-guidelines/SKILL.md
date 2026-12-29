---
name: karpathy-guidelines
description: Verhaltensregeln gegen typische LLM-Codingfehler (Überkomplizieren, Nebenbei-Umbauten, stille Annahmen, unprüfbare Ziele). Anwenden beim Schreiben, Reviewen oder Refactoren von Code in diesem Repo.
license: MIT
---

# Karpathy-Leitlinien (OTC-Fassung)

> Quelle: `multica-ai/andrej-karpathy-skills` @ `2c606141936f1eeef17fa3043a72095b4765b9c2`, MIT
> (siehe `THIRD_PARTY_NOTICES.md`). Übersetzt und an CLAUDE.md angepasst.

Diese Regeln setzen auf Vorsicht statt Tempo. Bei trivialen Aufgaben mit Augenmaß anwenden.
Bei Widersprüchen gilt: SECURITY.md > CLAUDE.md > dieser Skill.

## 1. Erst denken, dann coden

- Annahmen ausdrücklich nennen. Unsicher → nachfragen oder die konservativste Variante wählen
  und als ADR-Notiz in `docs/ARCHITECTURE.md` festhalten (CLAUDE.md „Bei Unklarheit“).
- Gibt es mehrere Deutungen, sie nennen statt still eine zu wählen.
- Gibt es einen einfacheren Weg, ihn vorschlagen. Widersprechen, wenn es begründet ist.
- Irreversible Entscheidungen (Production, Secrets, History, Kosten): stoppen und fragen.

## 2. Einfachheit zuerst

- Nur, was verlangt ist: keine spekulativen Features, Optionen oder Abstraktionen für Einmal-Code.
- Keine Fehlerbehandlung für unmögliche Fälle, aber Fehler nie verschlucken (CLAUDE.md).
- Keine neue Abhängigkeit, wenn ein paar Zeilen reichen (Begründungspflicht im PR).
- 200 Zeilen, die auch 50 sein könnten → neu schreiben.

Prüffrage: „Würde ein erfahrener Entwickler das überkompliziert nennen?“

## 3. Chirurgische Änderungen

- Nur anfassen, was die Aufgabe braucht. Nachbarcode, Kommentare und Formatierung nicht „verbessern“.
- Bestehenden Stil übernehmen (Prettier/ESLint entscheiden, nicht Geschmack).
- Fremden toten Code erwähnen, nicht löschen. Eigene Reste (Imports, Variablen) entfernen.
- Jede geänderte Zeile muss sich auf die Anfrage zurückführen lassen; ein Feature = ein Commit/PR.

## 4. Zielgetrieben arbeiten

Aufgaben in prüfbare Ziele übersetzen:

| Aufgabe | Prüfbares Ziel |
|---|---|
| „Validierung ergänzen“ | Tests für ungültige Eingaben schreiben, dann grün machen |
| „Bug beheben“ | Test, der den Bug reproduziert (rot), dann Fix (grün) |
| „Refactoring“ | `pnpm test` vorher und nachher grün, Coverage nicht gesunken |
| „Sicherheitslücke schließen“ | Regressionstest für den Angriff + `security-reviewer` ohne Befund |

Bei mehrstufigen Aufgaben einen kurzen Plan mit Prüfschritt je Schritt nennen:

```
1. [Schritt] → Prüfung: [Befehl/Test]
2. [Schritt] → Prüfung: [Befehl/Test]
```

Abschluss immer mit `/verify` (siehe Skill `verification-before-completion`).
