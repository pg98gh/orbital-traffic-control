# Architektur

## Leitprinzipien

1. **Statisch zuerst.** Die App ist eine statische Web-App. Die gesamte Orbitberechnung passiert im Browser. Der Server liefert nur Dateien aus.
2. **Ein Snapshot, viele Leser.** Ein einziger Ingest-Job holt Daten von der Quelle; alle Nutzer lesen denselben, am Edge gecachten Snapshot. Die Last auf der Datenquelle ist unabhängig von der Nutzerzahl.
3. **Degradieren statt ausfallen.** Jede Stufe hat einen Fallback. Lieber alte Daten mit Warnhinweis als ein leerer Bildschirm.
4. **Keine Personendaten serverseitig.** Standort, Favoriten, Einstellungen bleiben auf dem Gerät.

## Systemübersicht

> **Betriebsvariante (ADR-004):** Statt Cloudflare (Pages/Worker/R2) läuft OTC als **Container in Kubernetes**
> (k3s auf einem AWS-VPS, Installation per **Helm-Chart** `deploy/helm/otc`). Die Leitprinzipien bleiben unverändert;
> R2 wird durch ein Volume ersetzt, der Worker durch einen Node-Server plus Kubernetes-CronJob.

```
                 alle 2 h (CronJob, Minute 17)
CelesTrak  ───────────────────────►  Ingest-Job (apps/ingest) ──validiert──►  Volume /data (PVC)
(OMM JSON)                                                                    ├─ snapshots/<sha256>.json.gz   (immutable)
                                                                              ├─ manifest.json                (Zeiger, zuletzt geschrieben)
                                                                              ├─ ingest-state.json            (letzter Lauf, Halt-Status)
                                                                              ├─ cache/groups/<gruppe>.json   (je Gruppe max. 1 Abruf pro Update)
                                                                              └─ ingest-log/YYYY-MM-DD.jsonl  (30 Tage)

Browser ──HTTPS──► Traefik (Ingress, TLS) ──► Server-Pods (apps/server, ≥2 Replikas, Volume read-only)
                                               ├─ /, /assets/*, /cesium/<version>/*   (App, gebündelte Cesium-Assets)
                                               ├─ /api/manifest  ──► /api/snapshot/<hash>
                                               ├─ /api/health, /api/csp-report
                                               └─ :9090 /metrics, /healthz, /readyz   (nur clusterintern)
```
## Komponenten

### `packages/schema`
- zod-Schemas für: OMM-Datensatz, Snapshot, Manifest, Health-Antwort
- Exportiert Typen per `z.infer`. Keine handgeschriebenen Duplikat-Typen.

### `packages/orbit-core`
- Reine Funktionen, deterministisch, ohne DOM, ohne `fetch`, ohne globale Zeit (`Date.now()` wird immer als Parameter übergeben)
- Läuft identisch im Web Worker, in Node (Tests) und im Ingest

### `apps/ingest` (Kubernetes-CronJob, Node)
- `cli.ts`: Abruf → Validierung → Normalisierung → Komprimierung → Hash → Schreiben → Zurücklesen/Hash-Prüfung → Manifest-Update (in genau dieser Reihenfolge; Manifest wird **zuletzt** geschrieben, atomar per Rename)
- `rollback.ts`: Daten-Rollback (Manifest → `previous`) und Aufheben eines Ingest-Halts
- Kein Zustand außer dem Volume. Kein Datenbank-Server. Über HTTP nicht auslösbar.

### `apps/server` (Deployment, Node ohne Framework)
- Liefert die Web-App (vorkomprimiert br/gzip) und `/api/*` mit den Cache-Headern unten
- Security-Header + CSP für jede Antwort, Rate-Limit pro Client, nur GET/HEAD (Ausnahme: CSP-Reports)
- Liest das Volume **read-only**; interner Port 9090 für Probes und Prometheus-Metriken

### `apps/web`
- Haupt-Thread: UI, Cesium-Rendering, Eingaben
- `propagation.worker.ts`: hält alle satrecs, propagiert im Takt, sendet `Float64Array` per Transfer
- `passes.worker.ts`: Überflug-Berechnung (rechenintensiv, getrennt, damit das Rendering nie ruckelt)
- Service Worker: Offline-Cache für App-Shell + letzten Snapshot

## Datenformate

### Manifest (`/api/manifest`)
```json
{
  "schemaVersion": 1,
  "current":  { "hash": "sha256…", "createdAt": "2026-11-09T20:00:12Z", "objectCount": 31842, "bytes": 2345678 },
  "previous": { "hash": "sha256…", "createdAt": "2026-11-09T18:00:09Z", "objectCount": 31830, "bytes": 2344001 },
  "sources":  [{ "name": "CelesTrak", "group": "active", "fetchedAt": "…", "status": "ok" }]
}
```

### Snapshot
- gzip-komprimiertes JSON, Array normalisierter OMM-Datensätze + Kategorie
- Feldnamen kompakt halten, aber alle für SGP4 nötigen OMM-Felder unverändert übernehmen
- NORAD-ID als **String/Zahl ohne Längenannahme** (6-stellige Katalognummern existieren, siehe DATA_SOURCES.md)

## Lade-Kette im Browser (Fallback-Reihenfolge)

1. `GET /api/manifest` (Timeout 5 s) → `GET /api/snapshot/<current.hash>`
2. Bei Fehler: `previous.hash`
3. Bei Fehler: Snapshot aus Service-Worker-Cache (letzter erfolgreich geladener)
4. Bei Fehler: mit dem Build ausgelieferter Fallback-Snapshot (`/fallback/snapshot.json.gz`, wird bei jedem Release erzeugt)
5. Nur wenn alles scheitert: Fehlerseite mit Erklärung und „Erneut versuchen“

Jede Stufe ab 2 zeigt ein sichtbares Banner mit dem Datenalter. Daten älter als 7 Tage: deutliche Warnung, dass Positionen ungenau sind.

## Caching

| Ressource | Cache-Control |
|---|---|
| `/assets/*` (gehashte Dateinamen) | `public, max-age=31536000, immutable` |
| `/api/snapshot/<hash>` | `public, max-age=31536000, immutable` |
| `/api/manifest` | `public, max-age=60, stale-while-revalidate=600, stale-if-error=86400` |
| `/index.html` | `no-cache, stale-if-error=86400` (immer revalidieren; bei Ausfall des Ursprungs bis 1 Tag aus dem CDN) |
| `/sw.js` | `no-cache` (nie veraltet, damit Fixes sofort greifen) |
| `/api/health` | `no-store` |

Weil Snapshots inhaltsadressiert sind, gibt es nie Cache-Invalidierungsprobleme: neuer Inhalt = neue URL.

## Laufzeit-Takt

- Positionsupdate: 1 Hz (zwischen den Ticks interpoliert Cesium nicht; bei Bedarf lineare Interpolation im Haupt-Thread)
- Bei inaktivem Tab (`visibilitychange`): Propagation pausieren
- Manifest-Neuabfrage: alle 30 Minuten und beim Zurückkehren in den Tab
- Snapshot-Wechsel im laufenden Betrieb ohne Neuladen der Seite

## Entscheidungslog (ADR-Notizen)

Format: `### ADR-NNN: Titel` · Datum · Kontext · Entscheidung · Konsequenzen

### ADR-001: Berechnung im Client statt Positions-API
- **Kontext:** Server-seitige Positionsberechnung würde pro Nutzer und Sekunde Last erzeugen.
- **Entscheidung:** SGP4 läuft im Browser; Server liefert nur Bahnelemente.
- **Konsequenzen:** Nahezu unbegrenzte Skalierung bei konstanten Kosten; schwache Geräte brauchen Qualitätsstufen.

### ADR-002: Kein Cesium Ion
- **Kontext:** Ion braucht ein Token und erzeugt eine externe Laufzeitabhängigkeit.
- **Entscheidung:** Gebündelte Erdtextur; optional später selbst gehostete Kacheln mit geprüfter Lizenz.
- **Konsequenzen:** Keine Secrets im Frontend, kein Ausfall bei Drittanbieter-Störung; weniger Detail beim Heranzoomen.

### ADR-003: OMM statt TLE
- **Kontext:** Neue Objekte haben 6-stellige Katalognummern, die im TLE-Format nicht darstellbar sind.
- **Entscheidung:** Ausschließlich OMM (JSON) verarbeiten.
- **Konsequenzen:** Bibliothek muss OMM-Eingabe unterstützen (in Phase 1 verifizieren).

### ADR-004: Kubernetes (k3s) auf einem AWS-VPS mit Helm statt Cloudflare
- **Datum:** 2026-11-10
- **Kontext:** Der Betreiber möchte die Anwendung als Helm-Chart auf einem AWS-VPS betreiben (ausdrücklicher Wunsch). Der ursprüngliche Plan sah Cloudflare Pages/Worker/R2 vor.
- **Entscheidung:** Ein Container-Image mit zwei Einstiegspunkten: `apps/server` (Deployment, ≥ 2 Replikas, RollingUpdate ohne Ausfall, PDB) und `apps/ingest` (CronJob, `concurrencyPolicy: Forbid`, keine Kubernetes-Retries). Speicher ist ein PersistentVolume; der Server mountet es read-only. Ingress über Traefik (k3s-Standard), TLS über cert-manager/Let's Encrypt. Alle Architekturprinzipien (statisch zuerst, ein Snapshot für alle, degradieren statt ausfallen, keine Personendaten) bleiben erhalten.
- **Konsequenzen:** + volle Kontrolle, keine Bindung an einen Edge-Anbieter, ein Artefakt für alle Umgebungen. − Kein globales Edge-Netz: Ein einzelner VPS ist ein Single Point of Failure (Hochverfügbarkeit nur auf Pod-Ebene). Abmilderung: Client-Fallbacks (Service-Worker-Cache, mitgelieferter Snapshot), lange Cache-Zeiten; für echte Hochverfügbarkeit Stufe 2: CDN (z. B. CloudFront) vor der Instanz und/oder zweiter Node/zweite Region mit RWX-Speicher (EFS) bzw. Objektspeicher. − Betriebsaufwand für OS/k3s-Updates (unattended-upgrades, gepinnte Versionen).

### ADR-005: Dateisystem-Volume statt R2
- **Datum:** 2026-11-10
- **Kontext:** Ohne Cloudflare entfällt R2. S3 wäre möglich, bringt aber ein großes SDK und IAM-Konfiguration mit.
- **Entscheidung:** `Storage`-Schnittstelle mit `FsStorage` (atomare Schreibvorgänge per temporärer Datei + Rename, strenge Schlüsselprüfung gegen Pfad-Traversal). Gleiches Schlüssel-Layout wie zuvor in R2. Daten sind reproduzierbar (nächster Ingest-Lauf).
- **Konsequenzen:** Einfach, keine Cloud-Credentials. Mehrere Nodes erfordern ReadWriteMany (EFS) oder einen späteren S3-Adapter derselben Schnittstelle.

### ADR-006: Minimaler Patch an CesiumJS statt CSP-Ausnahmen
- **Datum:** 2026-11-10
- **Kontext:** `@cesium/engine` 26.5 erzeugt ein `<style>`-Element (Credit-Lightbox), setzt ein `style`-Attribut zur Feature-Erkennung, nutzt ein Inline-Style im Ion-Logo und bündelt einen öffentlichen Ion-Evaluierungs-Token. Unter `style-src 'self'` führte das zu CSP-Verletzungen; der Token widerspricht ADR-002/SECURITY.md.
- **Entscheidung:** `pnpm patch` (`patches/@cesium__engine@26.5.0.patch`): CSSOM statt `style`-Attribut, kein dynamisches `<style>` (Regeln unverändert in `apps/web/src/cesium-credits.css`), Klasse statt Inline-Style, kein Default-Token. Keine Lockerung der CSP.
- **Konsequenzen:** Bei jedem Cesium-Update Patch und CSS abgleichen (pnpm bricht bei nicht anwendbarem Patch die Installation ab). E2E-Test „keine CSP-Verletzungen“ sichert das ab.

### ADR-007: Node 24 LTS, TypeScript 6.0, pnpm 10
- **Datum:** 2026-11-10
- **Kontext:** Node 26 ist erst seit Ende Oktober 2026 LTS; TypeScript 7 (nativ) wird von typescript-eslint noch nicht unterstützt (Peer-Range < 6.1); pnpm 11/12 sind neu.
- **Entscheidung:** Konservativ: Node 24 LTS (zuletzt 24.24.0, LTS bis 04/2028, `.nvmrc`), TypeScript 6.0.3, pnpm 10.28.0. Upgrades per Dependabot mit 3 Tagen Wartezeit.
- **Konsequenzen:** Bewährte Toolchain; Upgrade auf Node 26/TS 7 als eigener PR, sobald das Ökosystem nachzieht.

### ADR-008: Mitgelieferter Fallback-Snapshot nur aus echten Production-Daten
- **Datum:** 2026-11-10
- **Kontext:** Lade-Kette Stufe 4 braucht einen im Build enthaltenen Snapshot. Synthetische Test-Fixtures dürfen Nutzern nie als echte Positionen gezeigt werden.
- **Entscheidung:** Die Release-Pipeline lädt den aktuellen Production-Snapshot (`scripts/fetch-fallback.mjs`, Hash-geprüft) und bettet ihn ins Image ein. Ohne Production-URL (erstes Release) enthält das Image keinen Fallback; die Lade-Kette endet dann mit der Fehlerseite „Erneut versuchen“.
- **Konsequenzen:** Erstes Release ohne Stufe 4; ab dem zweiten Release vollständig.

### ADR-009: CSP-Report-Endpunkt per POST
- **Datum:** 2026-11-10
- **Kontext:** SECURITY.md erlaubt für `/api/*` nur GET/HEAD; Phase 7 verlangt einen CSP-Report-Endpunkt, Browser senden Reports per POST.
- **Entscheidung:** Einzige Ausnahme `POST /api/csp-report`: Körper ≤ 16 KB, nur die verletzte Direktive wird gezählt (Prometheus) und gesampelt geloggt (max. 20/min), keine IP, kein User-Agent, keine Dokument-URL. Rate-Limit greift auch hier.
- **Konsequenzen:** Eingetragen unter SECURITY.md „Ausnahmen“.

### ADR-010: Runtime-Image ohne System-OpenSSL (`distroless/base-nossl`) – abgelöst durch ADR-011
- **Datum:** 2026-11-10
- **Kontext:** Trivy meldete im Basisimage `distroless/cc-debian12` eine HIGH-Lücke in `libssl3` (CVE-2026-84782); das aktuelle distroless-Image enthielt den Fix noch nicht. Node bindet OpenSSL statisch ein und nutzt die System-libssl nicht.
- **Entscheidung:** Runtime auf `gcr.io/distroless/base-nossl-debian12:nonroot` (per Digest). Die einzigen weiteren dynamischen Abhängigkeiten von `node` (`libstdc++.so.6`, `libgcc_s.so.1`) werden aus dem gepinnten Node-Build-Image kopiert.
- **Konsequenzen:** Weniger Angriffsfläche, keine Abhängigkeit vom distroless-Patchzyklus für OpenSSL. Die kopierten Bibliotheken stehen nicht in der dpkg-Datenbank und werden von Trivy nicht erfasst; sie folgen den Updates des Node-Basisimages (Dependabot `docker`).

### ADR-011: Eigenes minimales Runtime-Root-FS statt distroless; CVE-Gate ab MEDIUM
- **Datum:** 2026-11-22
- **Kontext:** Auch nach ADR-010 meldete Trivy im distroless-Basisimage (Debian 12) veraltete Pakete mit verfügbarem Fix (`ca-certificates`, `tzdata`) und rund 30 glibc-Lücken. Das Debian-13-distroless-Image enthielt ebenfalls ein glibc ohne die bereits veröffentlichten Sicherheitsupdates (`2.41-12+deb13u4` statt `deb13u5`). Node 24.22.3 ist ein Sicherheitsrelease; das Image nutzte 24.22.2.
- **Entscheidung:** Das Runtime-Image ist `FROM scratch` mit einem im Dockerfile gebauten Root-FS aus `debian:trixie-slim` (per Digest): `apt-get upgrade` mit den Sicherheitsupdates zum Build-Zeitpunkt (bei fehlendem Paketindex bricht der Build ab, `APT_STRICT=true`), davon nur die Bibliotheken, die `ldd node` liefert (glibc, libstdc++, libgcc_s), dazu dpkg-Metadaten, `os-release` und `debian_version`, damit Trivy die Pakete weiter erkennt. Keine Shell, kein Paketmanager, keine System-OpenSSL, keine `ca-certificates`/`tzdata` (Node enthält Mozilla-Root-Zertifikate und ICU-Zeitzonendaten). Node 24.22.3. In CI blockieren Image-Lücken ab MEDIUM mit verfügbarem Fix sowie npm-Lücken ab „moderate“ (auch Dev-Abhängigkeiten).
- **Konsequenzen:** Jeder Build enthält die zu diesem Zeitpunkt verfügbaren Debian-Sicherheitsupdates, unabhängig vom distroless-Zyklus; Builds sind dadurch nicht bitgleich reproduzierbar (Basis-Digest bleibt gepinnt). Lücken ohne verfügbaren Fix (Status „affected“) bleiben sichtbar, blockieren aber nicht. Lokale Builds hinter einem Proxy: `--build-arg APT_HTTPS=true --secret id=extra_ca,src=…`; `APT_STRICT=false` nur, wenn `debian-security` nicht erreichbar ist – solche Images nie ausliefern.

### ADR-012: SSRF-Schutz im Ingest, Härtung gegen typische Lücken KI-generierter Apps, containerisierte Prüfungen
- **Datum:** 2026-12-27
- **Kontext:** Audit gegen die 18 häufigsten Lückenklassen KI-generierter Apps. Die Architektur schließt viele aus (keine DB, keine Konten, nur lesende API), offen waren: SSRF über konfigurierbare Ziel-URLs (`SOURCE_URL_TEMPLATE`, `ALERT_WEBHOOK_URL` – z. B. `https://169.254.169.254/…`), DNS-Rebinding, Weiterleitungen beim Webhook, CSRF-fähige „einfache“ Content-Types am CSP-Report-Endpunkt, fehlende URL-Längenbegrenzung, ungefangene Fehler im internen Port. Neue CVEs: Node 24.24.0 (Sicherheitsrelease), `cross-spawn` (CVE-2026-137197/-137198/-137199), `dompurify` (CVE-2026-140391/-144292, über `@cesium/engine`), `minimatch` (CVE-2026-141514). Prüfwerkzeuge (Helm, kubeconform, Trivy, gitleaks, hadolint) mussten lokal einzeln installiert werden.
- **Entscheidung:** `apps/ingest/src/urlguard.ts` (statische Prüfung, Host-Allowlist für die Quelle, Adressprüfung bei jeder Verbindung über `guardedFetch` = node:https mit eigenem `lookup` statt globalem `fetch`, ohne neue Abhängigkeit), Webhook ohne Redirects und mit neutralisiertem Chat-Markup; unsicheres Ziel hält den Ingest an. Server: Content-Type-Allowlist (415), URL ≤ 2048 (414), strenger HTTP-Parser, Prozess-Fehler → Exit (Kubernetes startet neu), Deduplizierung paralleler Ladevorgänge im `DataStore`. ESLint verbietet weitere HTML-/Code-Senken. Transitive CVEs über enge `pnpm.overrides`, bis die Elternpakete nachziehen. Alle Prüfungen zusätzlich containerisiert (`scripts/docker-checks.sh`, Dockerfile-Targets `check`/`fixtures`, `compose.yaml`), wöchentlicher Workflow `security-scheduled.yml`, Auditor-Agents in `.claude/agents/`.
- **Konsequenzen:** Eine andere Datenquelle braucht einen Eintrag in `SOURCE_ALLOWED_HOSTS` (Helm: `ingest.sourceAllowedHosts`). Weil Prüfung und Verbindung dieselbe DNS-Antwort nutzen, entfällt das Rebinding-Zeitfenster. `guardedFetch` kann bewusst nur das Nötige (GET/POST, String-Body, keine Redirects, keine Proxys). Die NetworkPolicy bleibt die zweite Linie. Overrides werden vom `dependency-cve-auditor` regelmäßig auf Entbehrlichkeit geprüft.

### ADR-013: Externe Agent-Skills nur als geprüfte, angepasste Projekt-Skills
- **Datum:** 2026-12-29
- **Kontext:** Der Betreiber wünschte die Skill-Sammlungen `multica-ai/andrej-karpathy-skills`, `obra/superpowers`, `nyldn/claude-octopus` und `ayghri/i-have-adhd` im Repo. Skills und Hooks steuern einen Agenten mit Shell-, Commit- und Push-Rechten; als Plugin oder Submodul würden fremde Anweisungen und Hooks ungeprüft und bei jedem Upstream-Update neu geladen (Prompt-Injection- und Supply-Chain-Risiko). `claude-octopus` (37 MB, ~50 Hooks) schickt Repo-Inhalte an bis zu zwölf externe KI-Anbieter und hat einen Telemetrie-Webhook. Der SessionStart-Hook von `superpowers` und die Always-on-Hooks von `i-have-adhd` würden jede Sitzung umsteuern.
- **Entscheidung:** Übernommen werden nur Inhalte, die zu CLAUDE.md passen, als deutsche OTC-Fassungen unter `.claude/skills/` (MIT-Hinweise in `THIRD_PARTY_NOTICES.md`, Herkunft mit vollem Commit-SHA in `.claude/skills/upstream.json`): `karpathy-guidelines`; aus superpowers `test-driven-development`, `systematic-debugging`, `verification-before-completion`, `writing-plans`, `receiving-code-review`; `i-have-adhd` nur per ausdrücklichem Aufruf; aus claude-octopus nur zwei Ideen, neu geschrieben: `review-council` (parallele Review durch die eigenen Subagents, ohne Fremdmodelle) und `untrusted-content`. Keine fremden Hooks, Skripte, MCP-Server oder Plugins. `.claude/hooks/test/skills.test.ts` prüft Frontmatter, Herkunft und verbotene Muster; `.claude/skills/**` ist `ask`-geschützt.
- **Konsequenzen:** Upstream-Verbesserungen kommen nicht automatisch; `pnpm skills:upstream` (auch im wöchentlichen Workflow, nur als Hinweis) zeigt neue Commits, die Übernahme erfolgt von Hand nach `.claude/skills/UPSTREAM.md`. Mehrmodell-Reviews mit externen Anbietern bräuchten eine eigene Entscheidung des Betreibers (Datenabfluss, Kosten, Verträge) und eine Änderung von SECURITY.md.


### ADR-014: Signierte Images, absturzsichere Ablage, Brotli, Worker-Pool; CDN und Multi-Node nur vorbereitet
- **Datum:** 2027-01-01
- **Kontext:** Nach dem Härtungsdurchgang (ADR-011/012) blieben Lücken bei Lieferkette, Datenintegrität, Effizienz und Redundanz: Der Deploy prüfte nicht, *wer* das Image gebaut hat; `FsStorage.put` konnte bei Stromausfall leere/halbe Dateien hinterlassen und folgte Symlinks; Snapshots wurden nur gzip-komprimiert; die Propagation lief in genau einem Worker; `cities.json` wurde ungeprüft per Cast übernommen; ein einzelner VPS bleibt ein Single Point of Failure.
- **Entscheidung:**
  1. **cosign keyless:** `deploy-staging.yml`/`release.yml` signieren den Image-Digest (Sigstore, OIDC-Identität des Workflows) und verifizieren ihn vor `helm upgrade` gegen genau diese Identität samt Commit-SHA (Staging: `refs/heads/master`, Release: der auslösende Tag). Bei privatem Repository nur mit Variable `SIGN_IMAGES=true`, weil der öffentliche Rekor-Log Repo- und Workflow-Namen enthält; ohne Signatur bricht Production ab (Ausnahme nur per `ALLOW_UNSIGNED_DEPLOY=true`). Manuelle Deploys prüft das nicht – eine Admission-Prüfung im Cluster (policy-controller/Kyverno) ist offen.
  2. **Ablage:** temporäre Datei mit `O_EXCL`, `fsync` von Datei und Verzeichnis, `O_NOFOLLOW` beim Lesen/Anhängen, `list()` ignoriert Symlinks.
  3. **Brotli:** Server berechnet Brotli (Qualität 11) einmal pro Hash, **nur** für `current`/`previous` des Manifests (kein CPU-DoS über alte Snapshots), liefert es nach RFC-9110-Aushandlung (`q=0` wird respektiert) und streamt die unkomprimierte Variante.
  4. **Worker-Pool:** 1–4 Worker (Kerne − 1, ≥ 2000 Objekte je Worker), zusammenhängende Shards, keine `SharedArrayBuffer` (bräuchten COOP/COEP).
  5. **UI:** `app.ts` in `cities.ts` (zod-strikt, ≤ 5000 Einträge, keine Steuerzeichen), `notify.ts`, `icons.ts`, `views/passes.ts`, `views/about.ts` aufgeteilt, ohne Verhaltensänderung.
  6. **CDN vorbereitet, nicht aktiv:** `deploy/aws/cloudfront.yaml` (Cache-Key ohne Cookies/Query/Header, Cache-Dauer nur vom Ursprung, keine Zugriffslogs), HTML mit `stale-if-error=86400` (nicht `sw.js`). Origin-Schutz per geheimem Header `X-Origin-Verify` (Server prüft in konstanter Zeit, Token nur aus Kubernetes-Secret), damit `X-Forwarded-For` nicht am CDN vorbei gefälscht werden kann; Traefik-Rate-Limit mit `ipStrategy.depth` und `trustedIPs` nur für CloudFront; der Chart verweigert `trustProxyHops > 1`/`ipStrategyDepth > 0` ohne Origin-Schutz. CSP-Reports ohne Viewer-Header. Beispiele: `deploy/helm/values-cdn.example.yaml`, `deploy/aws/traefik-cloudfront.example.yaml`.
  7. **Multi-Node vorbereitet, nicht aktiv:** `deploy/helm/values-ha.example.yaml` (3 Replikas über Zonen, PDB `minAvailable: 2`, RWX-Volume über EFS).
- **Konsequenzen:** Ein kompromittiertes GHCR-Token allein reicht nicht mehr, um über die Pipeline ein fremdes Image auszurollen. Aktivierung von CDN, WAF, EFS und zusätzlichen Nodes verursacht Kosten und ändert Production-Ressourcen (DNS, Security Groups): nur nach Freigabe eines Menschen (CLAUDE.md). Trivy 0.76.2 (rendert jetzt auch das Helm-Chart) – neue, begründete Ausnahmen A-8 bis A-10 in SECURITY.md.

### ADR-015: Sicherheit über den Cluster hinaus – Laufzeit, Browser, Lieferkette, Repo, Entwicklung
- **Datum:** 2027-01-01
- **Kontext:** Die bisherige Härtung lag vor allem auf Container-, Kubernetes- und Pipeline-Ebene. Offen waren: Code im Node-Prozess durfte alles, was der Container erlaubt (Dateien lesen, Prozesse starten, `eval`); DOM-XSS war nur durch CSP und Lint-Regeln begrenzt, nicht durch den Browser selbst; pnpm hätte frisch veröffentlichte (ggf. gekaperte) Versionen sofort übernommen; ein Secret-Fund fiel erst in der CI-History auf (Commit `461f4ca`, A-12).
- **Entscheidung:**
  1. **Node-Permission-Model** für den Server im Image-`ENTRYPOINT` und explizit im Helm-`command` (`NODE_OPTIONS` in `extraEnv` verboten) (`--permission`, Lesen nur `/app` und `/data`) plus `--disallow-code-generation-from-strings`. Der Ingest startet per eigenem `command` ohne `--permission`: Node 24 sperrt darunter `fsync` vollständig, und die absturzsichere Ablage (ADR-014) ist für Datenintegrität wichtiger als die Zusatzbegrenzung in einem Prozess ohne eingehenden Port im `scratch`-Image. Probe im Image-Check.
  2. **Trusted Types** erzwungen (`require-trusted-types-for 'script'; trusted-types default dompurify`) mit Default-Policy (DOMPurify für HTML, Skript-URLs nur eigene Origin, kein Skript-Quelltext, Wiedereintrittsschutz). DOMPurify 3.5.2 wird direkt eingebunden (war transitiv über Cesium schon im Bundle, eine Instanz, MPL-2.0/Apache-2.0); initiales JS +13 KB gzip, Cesium-Chunk −1 %.
  3. **Permissions-Policy** sperrt alle ungenutzten Gerätefunktionen; `Origin-Agent-Cluster: ?1`. COEP bewusst nicht (kein Nutzen ohne `SharedArrayBuffer`, Kompatibilitätsrisiko).
  4. **pnpm:** `minimumReleaseAge` 3 Tage, `trustPolicy: no-downgrade`, `blockExoticSubdeps`, `strictDepBuilds`.
  5. **Repo/Prozess:** `.github/CODEOWNERS` für sicherheitsrelevante Pfade; gitleaks prüft vor dem Commit den Staging-Bereich (`/verify`, `docker-checks.sh gitleaks`).
  6. **Entwicklung:** Vite-Dev-/Preview-Server nur auf `127.0.0.1`, ohne CORS, mit erweiterter `fs.deny`-Liste.
- **Konsequenzen:** Eine Pfad-Lücke oder fehlgeleitete Abhängigkeit im Server kann weder Dateien außerhalb von `/app`/`/data` lesen noch etwas schreiben, Prozesse starten oder `eval`/`new Function` nutzen. Das Permission-Model ist keine Sandbox gegen gezielt bösartigen Code (Symlinks, `vm`), es verkleinert die Angriffsfläche. Eine DOM-XSS-Lücke (auch in Cesium) führt in Browsern mit Trusted Types (Chromium, Firefox, Safari 26+) keinen eingeschleusten Code über String-Sinks aus; ältere Browser ignorieren die Direktive, dort gilt nur die übrige CSP. Die Policy gibt Ablehnungen als `null` zurück, damit Verstöße gemeldet werden und Report-Only auf Staging möglich bleibt. Neue Abhängigkeitsversionen kommen frühestens nach 3 Tagen. Offen (Mensch): Branch-Schutz mit Code-Owner-Review, signierte Commits, Admission-Prüfung der Image-Signatur im Cluster.

