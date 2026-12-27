# Helm-Chart `otc` – Orbital Traffic Control

Installiert Web/API-Server (Deployment) und Ingest (CronJob) mit gemeinsamem Datenvolume.

```bash
helm upgrade --install otc oci://ghcr.io/pg98gh/charts/otc --version 1.0.0 \
  -n otc --create-namespace \
  --set-string ingress.hosts[0].host=otc.example.org \
  --set ingress.className=traefik \
  --set ingress.certManagerClusterIssuer=letsencrypt-prod \
  --atomic --wait
helm test otc -n otc
```

Aus dem Repository: `helm upgrade --install otc deploy/helm/otc -f deploy/helm/values-production.yaml …`

## Wichtige Werte

| Wert | Standard | Bedeutung |
|---|---|---|
| `image.repository` / `image.tag` / `image.digest` | GHCR / `v<appVersion>` / – | Digest hat Vorrang (empfohlen für Production) |
| `server.replicaCount` | `2` | ≥ 2 für unterbrechungsfreie Rollouts (PDB `minAvailable: 1`) |
| `server.config.cspReportOnly` | `false` | CSP nur melden statt durchsetzen (Staging) |
| `server.config.hstsPreload` | `false` | erst nach menschlicher Freigabe aktivieren |
| `server.config.trustProxyHops` | `1` | Anzahl Proxys vor dem Pod (für das Rate-Limit pro Client) |
| `server.config.rateLimitPerMinute` | `600` | Anfragen/min je Client auf `/api/*`, `0` = aus |
| `ingress.className` | – | `traefik` (k3s) oder `nginx` |
| `ingress.certManagerClusterIssuer` | – | z. B. `letsencrypt-prod` |
| `ingress.traefikRateLimit.enabled` | `false` | Traefik-Middleware für Rate-Limiting |
| `ingest.schedule` | `17 */2 * * *` | höchstens alle 2 h, nicht zur vollen Stunde (Usage-Policy) |
| `ingest.suspend` | `false` | Kill-Switch (CronJob angehalten) |
| `ingest.appEnabled` | `true` | Kill-Switch auf App-Ebene (auch für manuelle Jobs) |
| `ingest.runOnInstall` | `true` | erster Ingest direkt nach `helm install` |
| `ingest.sourceUrlTemplate` / `ingest.groups` | CelesTrak GP JSON | **vor Go-Live gegen die aktuelle CelesTrak-Doku prüfen** |
| `ingest.sourceAllowedHosts` | `[celestrak.org]` | SSRF-Schutz: Host der Quell-URL muss enthalten sein (inkl. Subdomains) |
| `ingest.alertWebhookAllowedHosts` | `[]` | optional, z. B. `[hooks.slack.com]`; leer = jeder öffentliche Host |
| `ingest.alertWebhook.existingSecret` | – | Secret mit `ALERT_WEBHOOK_URL` (vom Menschen angelegt) |
| `persistence.storageClass` / `size` / `accessModes` | – / `2Gi` / `RWO` | mehrere Nodes → `ReadWriteMany` (z. B. EFS) |
| `persistence.keep` | `true` | PVC bleibt bei `helm uninstall` erhalten |
| `networkPolicy.enabled` | `true` | default deny, Server nur vom Ingress-Controller, Ingest nur HTTPS ins Internet |
| `networkPolicy.ingressControllerNamespace` | `kube-system` | k3s/Traefik; ingress-nginx: `ingress-nginx` |
| `metrics.serviceMonitor.enabled` / `metrics.prometheusRule.enabled` | `false` | Prometheus Operator |

Alle Werte mit Kommentaren: [`values.yaml`](values.yaml); Validierung: [`values.schema.json`](values.schema.json).

## Sicherheit

Pods laufen als UID 65532 ohne Capabilities, mit read-only Root-Dateisystem, `seccompProfile: RuntimeDefault` und ohne
ServiceAccount-Token. Der Server mountet das Datenvolume read-only. Details: `docs/SECURITY.md`.
