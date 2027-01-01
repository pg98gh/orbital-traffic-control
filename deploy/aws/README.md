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

## 9. CDN (vorbereitet, nicht aktiv)

CloudFront vor der Instanz überbrückt einen Ausfall des VPS für App und Daten bis zu einem Tag (`stale-if-error`) und
entlastet ihn. **Kostenpflichtig und eine Production-Änderung (DNS, Security Group): nur nach Freigabe eines Menschen.**
Vorlage: `cloudfront.yaml` (ADR-014). Reihenfolge, damit es zu keinem Zeitpunkt eine ungeschützte Lücke gibt:

1. Ursprungs-Hostnamen (z. B. `origin.otc.example.com`) auf die Elastic IP zeigen lassen und im Ingress zusätzlich eintragen
   (`ingress.hosts`), damit cert-manager ein Zertifikat ausstellt.
2. Zufälliges Token erzeugen und als Secret `otc-origin-verify` (Schlüssel `token`) im Namespace `otc` anlegen, ohne dass
   es in der Shell-History, im Repo oder in einer Datei landet:
   `openssl rand -base64 48 | tr '+/' '-_' | tr -d '=\n' | kubectl -n otc create secret generic otc-origin-verify --from-file=token=/dev/stdin`
   (für Schritt 4 einmalig mit `kubectl … get secret` auslesen – Secrets auslesen nur durch einen Menschen).
3. ACM-Zertifikat für den öffentlichen Namen in **us-east-1** anfordern (DNS-Validierung).
4. Stack `cloudfront.yaml` mit `OriginDomain`, `Alias`, `AcmCertificateArn`, `OriginVerifyToken` (gleicher Wert) anlegen.
   Optional `WebAclArn` (AWS WAF, zusätzliche Kosten).
5. Traefik den CloudFront-Bereichen vertrauen lassen: `traefik-cloudfront.example.yaml` mit den aktuellen Bereichen
   füllen und als `/var/lib/rancher/k3s/server/manifests/traefik-config.yaml` ablegen. Ohne diesen Schritt teilen sich
   alle Besucher ein Rate-Limit.
6. `helm upgrade … -f deploy/helm/values-production.yaml -f deploy/helm/values-cdn.example.yaml` (Origin-Schutz,
   `trustProxyHops: 2`, Traefik-Limit pro Besucher-IP). Ab jetzt beantwortet der Server nur noch Anfragen mit dem Token.
   Der Chart bricht ab, wenn `trustProxyHops > 1` oder `ipStrategyDepth > 0` ohne Origin-Schutz gesetzt ist.
   Prüfen: von einem Anschluss aus schnell viele Anfragen an den nicht gecachten Pfad `/api/health` senden, bis 429 kommt;
   ein zweiter Anschluss (z. B. Mobilfunk) muss gleichzeitig weiter 200 erhalten.
7. DNS des öffentlichen Namens auf `DistributionDomain` umstellen (CNAME bzw. Route-53-Alias), Smoke-Test gegen den öffentlichen Namen.
8. Security Group: Port 443 nur noch aus der AWS-Managed-Prefix-List `com.amazonaws.global.cloudfront.origin-facing`;
   Port 80 bleibt für die HTTP-01-Challenge offen oder cert-manager wird auf DNS-01 umgestellt.

Token rotieren (ohne 403-Lücke): neuen Wert als Schlüssel `token-next` ins Secret, Server neu starten (beide Tokens gelten),
dann den Wert in CloudFront tauschen, nach dem Rollout der Distribution `token` durch den neuen Wert ersetzen, `token-next`
entfernen und den Server erneut neu starten. Hinweis: Das Token steht im Klartext in der Distribution-Konfiguration;
Leserechte auf CloudFront (`cloudfront:GetDistributionConfig`) entsprechend knapp vergeben.
Rückbau: DNS zurück auf die Elastic IP, `originVerify.enabled: false`, alte `traefik-config.yaml` wiederherstellen.

## 10. Mehrere Nodes (vorbereitet, nicht aktiv)

`deploy/helm/values-ha.example.yaml` verteilt drei Server-Replikas über Verfügbarkeitszonen (PDB `minAvailable: 2`).
Voraussetzung: k3s mit ≥ 3 Servern (embedded etcd) in ≥ 2 AZs und der EFS-CSI-Treiber mit StorageClass `efs-sc`
(Verschlüsselung at rest + in transit). Das bisherige `local-path`-Volume wird nicht migriert: der erste Ingest-Lauf füllt
das neue Volume (die Daten sind reproduzierbar, Abschnitt 7).
