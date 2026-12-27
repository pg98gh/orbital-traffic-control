---
description: Vollständige lokale Qualitätsprüfung vor jedem Commit/PR
---

Führe die Prüfungen in genau dieser Reihenfolge aus und brich beim ersten Fehler ab:

1. `pnpm install --frozen-lockfile`
2. `pnpm lint`
3. `pnpm typecheck`
4. `pnpm test` (Coverage-Schwellen aus docs/TESTING.md müssen erreicht sein)
5. `pnpm build`
6. `pnpm size`
7. `pnpm test:e2e --project=chromium` (vollständige Matrix läuft in CI)

Danach:

- Prüfe mit `git diff --cached` und `git diff`, dass keine Secrets, `.env`-Dateien, Fixtures mit echten Nutzerdaten oder Debug-Ausgaben (`console.log`) enthalten sind.
- Wenn sicherheitsrelevante Dateien geändert wurden (`_headers`, `apps/ingest/**`, Workflows, Abhängigkeiten, alles mit `fetch`, `innerHTML`, Geolocation), starte den Agenten `security-reviewer`.
- Wenn `packages/orbit-core/**` geändert wurde, starte den Agenten `orbit-math-reviewer`.
- Wenn `Dockerfile`, `compose.yaml`, `deploy/**` oder `.github/workflows/**` geändert wurden: `scripts/docker-checks.sh lint-infra helm` (falls Docker verfügbar) und Agent `infra-hardening-auditor`.
- Wenn `package.json`/`pnpm-lock.yaml` geändert wurden: Agent `dependency-cve-auditor`.
- Wenn eine neue Route, Eingabe, ausgehende Anfrage oder ein neuer Speicherort hinzukommt: Agent `vibe-flaw-auditor`.

Bei einem Fehler: Ursache analysieren und beheben. Tests niemals abschwächen, überspringen oder Schwellen senken, um grün zu werden. Wenn ein Test falsch ist, erkläre warum, bevor du ihn änderst.

Gib am Ende eine kurze Tabelle aus: Schritt | Ergebnis | Dauer, plus offene Befunde der Reviewer.
