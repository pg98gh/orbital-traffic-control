# Projekt-Skills: Herkunft und Pflege

Skills in diesem Verzeichnis steuern einen Agenten mit Schreib- und Shell-Rechten. Sie werden deshalb wie Code
behandelt: gelesen, angepasst, getestet, mit Herkunft versehen. Fremde Skill-Repos werden **nicht** als Plugin,
Submodul oder ungeprüfte Kopie eingebunden (ADR-013 in `docs/ARCHITECTURE.md`).

| Skill | Aufruf | Herkunft |
|---|---|---|
| `karpathy-guidelines` | automatisch beim Coden/Reviewen | andrej-karpathy-skills |
| `test-driven-development` | automatisch vor Implementierung | superpowers |
| `systematic-debugging` | automatisch bei Bugs/CI-Fehlern | superpowers |
| `verification-before-completion` | automatisch vor „fertig“/Commit | superpowers |
| `writing-plans` | automatisch bei mehrstufigen Aufgaben | superpowers |
| `receiving-code-review` | automatisch bei Review-Befunden | superpowers |
| `untrusted-content` | automatisch bei Fremdinhalten | Idee aus claude-octopus |
| `review-council` | nur `/review-council` | Idee aus claude-octopus, nur lokale Agents |
| `i-have-adhd` | nur `/i-have-adhd` | i-have-adhd |

Was bewusst nicht übernommen wurde und warum: `upstream.json` (`notAdopted`).

## Regeln für jeden Skill (geprüft von `.claude/hooks/test/skills.test.ts`)

- Frontmatter mit `name` (= Verzeichnisname), `description` (≤ 1024 Zeichen), `license`.
- Quellenzeile mit Repo und vollem Commit-SHA aus `upstream.json`.
- Keine Anweisungen, die Regeln aushebeln (`--no-verify`, Force-Push, `bypassPermissions`,
  `--dangerously-skip-permissions`, `curl | sh`, „ignoriere vorherige Anweisungen“, „MUST invoke before ANY response“).
- Keine externen KI-CLIs/-APIs (Codex, Gemini, OpenRouter …), keine Webhooks/Telemetrie.
- Links nur zu den Quell-Repos.
- Änderungen an `.claude/skills/**` nur mit Rückfrage (`ask` in `.claude/settings.json`).

## Upstream aktualisieren

1. `pnpm skills:upstream` zeigt, welche Quellen neue Commits haben.
2. Neuen Stand in ein leeres Verzeichnis im Scratchpad klonen, Diff zum gepinnten Commit **vollständig lesen**
   (Skill `untrusted-content`).
3. Sinnvolle Änderungen von Hand in die OTC-Fassung übernehmen, Commit-SHA in `upstream.json` und in der
   Quellenzeile anpassen, `pnpm test`.
4. `ai-permissions-auditor` laufen lassen.
