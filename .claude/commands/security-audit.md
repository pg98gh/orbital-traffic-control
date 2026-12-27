---
description: Regelmäßiges Sicherheits-Audit (wöchentlich und vor jedem Release) mit allen Auditor-Agents
---

Führe ein vollständiges Sicherheits-Audit des aktuellen Stands durch. Ändere dabei keinen Code und keine Konfiguration; sammle nur Befunde.

1. Automatische Prüfungen (Container, gepinnte Werkzeuge):
   - `pnpm audit --audit-level low`
   - `scripts/docker-checks.sh lint-infra helm gitleaks image trivy` (nur mit Docker; sonst „nicht ausgeführt“ vermerken)
2. Starte diese Agents **parallel** und gib jedem den Hinweis, dass es ein Voll-Audit ist, kein Diff-Review:
   - `vibe-flaw-auditor` – die 18 Lückenklassen (SQLi … Auth-Bypass)
   - `dependency-cve-auditor` – CVEs in npm, Node, Images, Actions, k3s/Helm/cert-manager
   - `infra-hardening-auditor` – Image, compose, Helm, NetworkPolicy, RBAC, Workflows
   - `ai-permissions-auditor` – Prompt Injection und Rechte von KI-Agenten
3. Fasse zusammen:
   - Tabelle: Prüfung | Ergebnis | Befunde (kritisch/hoch/mittel/niedrig)
   - Alle Befunde **kritisch** und **hoch** einzeln mit Datei:Zeile und empfohlener Behebung
   - Was nicht geprüft werden konnte und warum

Behebungen erst nach Rückfrage beim Menschen umsetzen, jeweils als eigener kleiner Commit mit Test. Production-Ressourcen, Secrets und `.claude/settings.json` werden nie im Rahmen des Audits verändert.
