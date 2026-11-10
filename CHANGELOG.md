# Changelog

## [1.0.0] – unveröffentlicht

### Neu
- Monorepo (pnpm-Workspaces): `packages/schema`, `packages/orbit-core`, `apps/ingest`, `apps/server`, `apps/web`
- SGP4-Orbit-Kern mit Batch-Propagation, Bahnparametern, Überflug-Vorhersage und Sichtbarkeit
- Ingest mit Validierung, Mengen-/Ausschussprüfung, Halt bei 301/403/404, inhaltsadressierten Snapshots und Daten-Rollback
- Server mit CSP/Security-Headern, Rate-Limit, CSP-Report-Endpunkt, Metriken, Health/Readiness
- Web-App: Cesium-Globus ohne Ion, 2D-Fallback, Suche, Filter, Zeitsteuerung, Detailpanel, teilbare Links,
  Überflüge mit Polardiagramm und Benachrichtigung, Listenansicht, PWA/Offline, Deutsch/Englisch
- Container-Image (distroless, non-root), Helm-Chart, AWS-VPS-Bootstrap (k3s, cert-manager), CI/CD-Workflows
