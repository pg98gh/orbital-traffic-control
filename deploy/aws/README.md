# Betrieb auf einem AWS-VPS (EC2 oder Lightsail) mit k3s + Helm

Diese Anleitung bringt Orbital Traffic Control auf **einen** AWS-Server (Single-Node-Kubernetes mit k3s).
Architektur und Begründung: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md) (ADR-004), Betrieb: [`docs/DEPLOYMENT.md`](../../docs/DEPLOYMENT.md).

```
Internet ──443──► EC2 (Elastic IP) ─► Traefik (k3s, TLS via cert-manager/Let's Encrypt)
                                        └─► Service otc ─► 2× Pod „server“ (read-only Volume)
                                                             ▲
                     CronJob „ingest“ (alle 2 h) ──schreibt──┘ PVC /data (local-path, EBS-Root-Volume)
```

> **Bevor du loslegst:** Production-Ressourcen (DNS, Instanz, Security Group) legt ein Mensch an. Claude Code
> deployt nicht selbstständig nach Production (CLAUDE.md).

## 1. Instanz anlegen

| Einstellung | Empfehlung |
|---|---|
| Namespaces | `otc`/`otc-staging` erhalten per cloud-init das Pod-Security-Label `restricted` |
| Typ | EC2 `t4g.small` (ARM, 2 GiB) genügt; mit Puffer `t4g.medium`. Lightsail: Plan mit ≥ 2 GB RAM. Das Image ist für `linux/amd64` und `linux/arm64` gebaut. |
| AMI | Ubuntu Server 24.04 LTS (offizielles Canonical-AMI) |
| Speicher | gp3, 20 GiB, **verschlüsselt** |
| IMDS | **IMDSv2 erzwingen**, Hop-Limit **1** (Pods erreichen den Metadatendienst nicht; zusätzlich blockiert die NetworkPolicy 169.254.0.0/16) |
| IAM-Rolle | keine (die App braucht keine AWS-Rechte) |
| Netzwerk | Elastic IP zuweisen |
| Security Group | eingehend nur **80/tcp** und **443/tcp** von überall, **22/tcp nur von deiner IP** (besser: SSM Session Manager statt SSH). **6443 nicht öffnen.** |
| User Data | Inhalt von [`cloud-init.yaml`](cloud-init.yaml) (vorher `ACME_EMAIL` anpassen) |

Nach ca. 3–5 Minuten ist k3s, Helm, cert-manager und der ClusterIssuer `letsencrypt-prod` installiert
(`sudo cat /var/log/cloud-init-output.log`).

## 2. DNS

- `A`-Record `otc.example.org` → Elastic IP (optional `AAAA`)
- `CAA`-Record: `0 issue "letsencrypt.org"`
- DNSSEC beim DNS-Anbieter aktivieren (Route 53 unterstützt es)
- `www` → Apex per 301: zweiter Host im Ingress oder Redirect beim DNS-Anbieter

## 3. Secrets anlegen (Mensch)

```bash
sudo kubectl -n otc create secret generic otc-alert \
  --from-literal=ALERT_WEBHOOK_URL='https://hooks.example.org/…'
```

Der Webhook empfängt Ingest-Alarme (Slack-/Teams-/Mattermost-kompatibles JSON mit `text`-Feld).

## 4. Installation

Lokal auf dem Server (oder per SSH-Tunnel zum API-Server):

```bash
helm upgrade --install otc oci://ghcr.io/pg98gh/charts/otc --version 1.0.0 \
  --namespace otc \
  -f values-production.yaml \
  --set-string ingress.hosts[0].host=otc.example.org \
  --atomic --wait --timeout 10m
helm test otc -n otc
```

`values-production.yaml` liegt unter [`deploy/helm/`](../helm/values-production.yaml). Der erste Ingest läuft
direkt nach der Installation (Helm-Hook), danach alle 2 Stunden (Minute 17).

Staging auf demselben Server (eigener Namespace, eigenes Volume, eigene Secrets, Ingest alle 12 h):

```bash
helm upgrade --install otc deploy/helm/otc -n otc-staging \
  -f deploy/helm/values-production.yaml -f deploy/helm/values-staging.yaml \
  --set-string ingress.hosts[0].host=staging.otc.example.org --atomic --wait
```

> Strikte Trennung laut DEPLOYMENT.md („keine geteilten Ressourcen“) erreichst du nur mit einer **zweiten Instanz**
> für Staging. Ein gemeinsamer Server ist günstiger, teilt aber Kernel, Node und Ingress-Controller.

## 5. Automatische Deployments aus GitHub Actions

1. Pro Umgebung den minimal berechtigten ServiceAccount anlegen (Namespace in der Datei anpassen):
   ```bash
   sudo kubectl apply -f deploy/aws/deployer-rbac.yaml
   ```
2. Kurzlebiges Token erzeugen (`kubectl -n otc create token otc-deployer --duration=720h`, monatlich rotieren), daraus eine Kubeconfig für diesen ServiceAccount erzeugen und **als GitHub-Environment-Secret** `KUBECONFIG_B64`
   (Environments `staging` bzw. `production`) hinterlegen. Server-Adresse: Die API (6443) ist nicht öffentlich –
   empfohlen ist ein Tunnel (z. B. Tailscale/WireGuard) oder ein selbst gehosteter Runner – auf der Instanz nur kurzlebig,
   mit eigenem Label, ausschließlich für Deploy-Jobs mit Environment-Schutz, nie für `pull_request`-Workflows.
   Ohne solchen Zugang bleibt das Deployment manuell (Schritt 4).
3. GitHub-Environment-Variablen: `PRODUCTION_URL`, `PRODUCTION_HOST`, `STAGING_URL`, `STAGING_HOST`, optional `K8S_NAMESPACE`.
4. Environment `production` mit **Required Reviewers** schützen.

## 6. Kosten- und Budget-Alarme

AWS Budgets: monatliches Budget mit Alarm bei 80 % (OPERATIONS.md). Grobe Kosten: t4g.small + 20 GiB gp3 + Elastic IP + Traffic.
Snapshots sind inhaltsadressiert und lange cachebar; für hohe Last empfiehlt sich ein CDN (z. B. CloudFront) vor der Instanz
(siehe Entscheidungslog ADR-004).

## 7. Backups

Der Datenbestand (Snapshots) ist reproduzierbar: Nach Verlust des Volumes stellt der nächste Ingest-Lauf alles wieder her;
bis dahin zeigen Clients den gecachten oder mitgelieferten Datenstand. Optional: Amazon Data Lifecycle Manager für tägliche
EBS-Snapshots (7 Tage Aufbewahrung).

## 8. Updates

- **OS:** `unattended-upgrades` ist aktiv; Kernel-Updates erfordern einen Neustart (geplantes Wartungsfenster).
- **k3s:** Version in `cloud-init.yaml` pinnen; Upgrade per offizieller k3s-Anleitung, vorher Staging.
- **App:** Release-Pipeline (`git tag v1.2.3`) → Freigabe im GitHub-Environment `production`.
