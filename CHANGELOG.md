# Changelog

## [Unreleased]

### Behoben
- Qualitätssteuerung maß die Render-Häufigkeit statt der Renderdauer und stufte im requestRenderMode
  auch schnelle Geräte herab; jetzt Renderdauer-basiert, Software-WebGL startet in „Niedrig“
- „Neue Version verfügbar“-Hinweis erschien fälschlich beim ersten Besuch
- Hinweisbanner konnten geöffnete Panels (z. B. den Schließen-Knopf) verdecken

### Sicherheit
- Node 24.22.3 (Sicherheitsrelease vom 2026-11-10)
- Runtime-Image auf minimales, bei jedem Build gepatchtes Debian-13-Root-FS umgestellt (ADR-011):
  behebt veraltete `ca-certificates`/`tzdata` und glibc-Lücken mit verfügbarem Fix
- ESLint 10.15.0 / typescript-eslint 8.73.0: `minimatch` 11.0.9 (CVE-2026-118764)
- CI blockiert Image-Lücken ab MEDIUM (mit Fix) und npm-Lücken ab „moderate“, auch in Dev-Abhängigkeiten

## [1.0.0] – unveröffentlicht

### Neu
- Monorepo (pnpm-Workspaces): `packages/schema`, `packages/orbit-core`, `apps/ingest`, `apps/server`, `apps/web`
- SGP4-Orbit-Kern mit Batch-Propagation, Bahnparametern, Überflug-Vorhersage und Sichtbarkeit
- Ingest mit Validierung, Mengen-/Ausschussprüfung, Halt bei 301/403/404, inhaltsadressierten Snapshots und Daten-Rollback
- Server mit CSP/Security-Headern, Rate-Limit, CSP-Report-Endpunkt, Metriken, Health/Readiness
- Web-App: Cesium-Globus ohne Ion, 2D-Fallback, Suche, Filter, Zeitsteuerung, Detailpanel, teilbare Links,
  Überflüge mit Polardiagramm und Benachrichtigung, Listenansicht, PWA/Offline, Deutsch/Englisch
- Container-Image (distroless, non-root), Helm-Chart, AWS-VPS-Bootstrap (k3s, cert-manager), CI/CD-Workflows
