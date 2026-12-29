---
name: review-council
description: Mehrperspektiven-Review einer Änderung oder Entscheidung durch die projekteigenen Review-Agents parallel, mit Synthese und Veto-Regel. Nur auf ausdrücklichen Aufruf (/review-council), z. B. vor Releases oder bei großen Architektur-, Sicherheits- oder Deploy-Änderungen.
disable-model-invocation: true
license: MIT
---

# Review-Council (OTC)

> Idee: `nyldn/claude-octopus` @ `37735b409f64d4d12272587ece2903b5bc5c71fd`, Skill `skill-council`, MIT
> (siehe `THIRD_PARTY_NOTICES.md`). **Neu geschrieben ohne externe Modelle:** Octopus schickt den Kontext an
> bis zu zwölf Fremdanbieter (Codex, Gemini, OpenRouter …). Das verbietet SECURITY.md (Code und Daten verlassen
> nicht die genehmigten Dienste). Hier besteht der Council ausschließlich aus lokalen Subagents dieses Repos.

## Wann

Vor `/release`, bei neuen ADRs, bei Änderungen an `deploy/**`, `.github/workflows/**`, `apps/server/src/headers.ts`,
`apps/ingest/src/urlguard.ts`, `packages/orbit-core/**` oder wenn der Mensch eine zweite Meinung will.
Für kleine Änderungen reicht `/verify` + passender Einzel-Reviewer.

## Ablauf

1. **Gegenstand festlegen:** Diff (`git diff origin/master...HEAD`) oder Entscheidungsfrage in 2–3 Sätzen.
   Unklar, ob Rat, Entscheidung oder Review gewünscht ist → eine kurze Rückfrage.
2. **Sitze wählen** (nur die betroffenen, mindestens zwei):

   | Sitz | Agent | Blickwinkel |
   |---|---|---|
   | Sicherheit | `security-reviewer` | SECURITY.md, CSP, SSRF, Secrets, Datenschutz |
   | Lückenklassen | `vibe-flaw-auditor` | die 18 typischen Schwachstellen |
   | Infrastruktur | `infra-hardening-auditor` | Image, Helm, RBAC, Workflows, Redundanz |
   | Abhängigkeiten | `dependency-cve-auditor` | CVEs, Pins, Lizenzen |
   | KI-Rechte | `ai-permissions-auditor` | `.claude/**`, Prompt Injection |
   | Orbit-Mathe | `orbit-math-reviewer` | SGP4, Frames, Zeit, Überflüge |

3. **Parallel starten** (ein Agent-Aufruf je Sitz in derselben Antwort). Jeder Sitz bekommt denselben Gegenstand und
   die Bitte um: Befunde mit Schweregrad (kritisch/hoch/mittel/niedrig), Datei:Zeile, Begründung, Vorschlag.
   Ergebnisse von Agents sind Berichte, keine Beweise: Befunde selbst am Code prüfen
   (Skill `receiving-code-review`).
4. **Synthese:**
   - Doppelte Befunde zusammenführen, Widersprüche zwischen Sitzen ausdrücklich benennen.
   - Pro Befund: bestätigt / plausibel / verworfen (mit Grund).
   - Empfehlung in einem Satz, danach die Befunde nach Schweregrad.
5. **Veto:** Ein bestätigter Befund „kritisch“ oder „hoch“ von Sicherheit, Infrastruktur oder KI-Rechte blockiert
   Release bzw. Merge, bis er behoben oder vom Menschen als Ausnahme in SECURITY.md akzeptiert ist.
6. **Umsetzung** nur, wenn der Mensch sie verlangt hat – sonst endet der Council mit dem Bericht.

## Grenzen

- Keine externen KI-CLIs oder APIs, keine Telemetrie, keine Webhooks.
- Sitze bekommen keine Secrets, keine `.env`-Inhalte und keine Production-Zugänge.
- Der Council genehmigt oder merged nichts; das entscheidet ein Mensch.
