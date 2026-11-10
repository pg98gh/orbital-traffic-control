# Orbital Traffic Control (OTC)

Echtzeit-3D-Globus aller bekannten Objekte im Erdorbit (Satelliten, Raumstationen, Raketenstufen, Trümmer) mit Überflug-Vorhersage für den eigenen Standort. Läuft im Browser auf Desktop, Tablet und Smartphone, global hochverfügbar, ohne Nutzerkonten und ohne personenbezogene Daten auf dem Server.

> Diese Datei ist die verbindliche Arbeitsanweisung für Claude Code. Bei Widersprüchen gilt: **SECURITY.md > CLAUDE.md > restliche docs**.

## Lies diese Dokumente, bevor du Code schreibst

1. `docs/BUILD_PLAN.md`: Phasen, Reihenfolge, Abnahmekriterien. **Arbeite Phase für Phase.**
2. `docs/ARCHITECTURE.md`: Systemaufbau, Datenfluss, Entscheidungen
3. `docs/DATA_SOURCES.md`: Datenquellen, Nutzungsregeln, Validierung
4. `docs/FRONTEND.md`: Rendering, Performance, Gerätekompatibilität, Barrierefreiheit
5. `docs/SECURITY.md`: Sicherheits- und Datenschutzregeln (nicht verhandelbar)
6. `docs/DEPLOYMENT.md`: Umgebungen, CI/CD, Hochverfügbarkeit, Rollback
7. `docs/TESTING.md`: Teststrategie und Pflichttests
8. `docs/OPERATIONS.md`: Monitoring, SLOs, Runbooks

## Tech-Stack (fest, Änderungen nur mit Begründung im PR)

| Bereich | Wahl |
|---|---|
| Sprache | TypeScript (strict) überall |
| Paketmanager | pnpm (Workspaces), Node LTS (aktuelle Version prüfen, in `.nvmrc` pinnen) |
| Frontend | Vite + vanilla TS-Module, CesiumJS (3D), Canvas-2D-Fallback |
| Orbit-Mathe | `satellite.js` (SGP4/SDP4) in Web Workern |
| Validierung | `zod` |
| Ingest + Daten-API | Cloudflare Worker (Cron Trigger) |
| Speicher | Cloudflare R2 |
| Hosting Web | Cloudflare Pages |
| Tests | Vitest (Unit), Playwright (E2E, Chromium/WebKit/Firefox + Mobile-Emulation) |
| CI/CD | GitHub Actions |

Vor dem ersten `pnpm add`: aktuelle stabile Versionen recherchieren, Changelog auf Breaking Changes prüfen, exakt pinnen.

## Repo-Struktur

```
otc/
├─ apps/
│  ├─ web/              # Frontend (Vite + Cesium)
│  └─ ingest/           # Cloudflare Worker: Cron-Ingest + /api/*
├─ packages/
│  ├─ orbit-core/       # reine Funktionen: Propagation, Überflüge, Koordinaten (keine DOM-/Netz-Abhängigkeit)
│  └─ schema/           # zod-Schemas (OMM, Manifest, API-Antworten), geteilt von web + ingest
├─ docs/
├─ .claude/
│  ├─ commands/         # /verify, /deploy-preview, /release
│  └─ agents/           # security-reviewer, orbit-math-reviewer
└─ .github/workflows/
```

## Befehle

```bash
pnpm install --frozen-lockfile
pnpm dev                 # Web lokal (http://localhost:5173)
pnpm dev:ingest          # Worker lokal (wrangler dev)
pnpm lint                # ESLint + Prettier-Check
pnpm typecheck           # tsc --noEmit für alle Pakete
pnpm test                # Vitest
pnpm test:e2e            # Playwright
pnpm build               # Produktions-Build aller Apps
pnpm size                # Bundle-Budget-Check
```

Lege diese Scripts in Phase 0 genau so an.

## Arbeitsregeln

- **Kleine Schritte.** Ein Feature = ein Branch = ein PR. Nach jedem Schritt `/verify` ausführen.
- **Erst Test, dann Implementierung** für alles in `packages/orbit-core` und für die Ingest-Validierung.
- **Der Browser fragt niemals direkt bei CelesTrak oder anderen Drittquellen an.** Alle Orbitdaten kommen ausschließlich aus unserem Snapshot (siehe ARCHITECTURE.md).
- **Keine Secrets im Code, in Commits, Logs oder Build-Artefakten.** Das Frontend braucht keine Secrets, kein Cesium-Ion-Token.
- **Keine personenbezogenen Daten auf dem Server.** Standort bleibt im Browser.
- **Keine neue Abhängigkeit** ohne kurze Begründung (Zweck, Größe, Wartungsstand, Lizenz) im PR.
- **Keine Laufzeit-Abhängigkeit von fremden CDNs.** Alles wird gebündelt und selbst ausgeliefert.
- Fehler nie verschlucken: entweder behandeln mit sichtbarem Nutzerhinweis oder werfen.
- Jede Nutzer-sichtbare Zeichenkette über das i18n-Modul (Deutsch + Englisch).
- Zeitangaben intern immer UTC (`Date`/ms seit Epoch), Anzeige in lokaler Zeitzone des Geräts.

## Was du NICHT ohne ausdrückliche Bestätigung des Menschen tust

- In **Production** deployen oder Production-Ressourcen (DNS, R2-Bucket, Worker-Routen) ändern
- `git push --force`, History umschreiben, Branch-Schutz ändern
- Secrets anlegen, rotieren oder auslesen
- Kostenpflichtige Dienste oder Pläne aktivieren
- Die Lizenz- oder Datenschutztexte (Impressum, Datenschutzerklärung) final formulieren. Du lieferst Entwürfe, ein Mensch prüft sie.

## Definition of Done (jeder PR)

- [ ] `pnpm lint && pnpm typecheck && pnpm test && pnpm build` grün
- [ ] Neue Logik hat Tests; Abdeckung `orbit-core` ≥ 90 %
- [ ] E2E-Smoke-Test grün auf Chromium, WebKit, Firefox und mobiler Emulation
- [ ] Bundle-Budgets eingehalten (FRONTEND.md)
- [ ] Keine neuen CSP-Ausnahmen, oder jede ist in SECURITY.md begründet
- [ ] Doku aktualisiert, wenn Verhalten, Architektur oder Betrieb sich ändern
- [ ] `security-reviewer`-Agent hat bei sicherheitsrelevanten Änderungen keine offenen Befunde

## Bei Unklarheit

Triff die konservativste Entscheidung (sicherer, einfacher, weniger Abhängigkeiten), dokumentiere sie als ADR-Notiz in `docs/ARCHITECTURE.md` unter „Entscheidungslog“ und mach weiter. Bei irreversiblen Entscheidungen stoppen und fragen.
