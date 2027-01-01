#!/usr/bin/env bash
# Alle Qualitäts- und Sicherheitsprüfungen in Containern – lokal und in CI identisch.
# Voraussetzung: nur Docker (Buildx). Werkzeug-Images sind per Digest gepinnt.
#
#   scripts/docker-checks.sh [all|app|image|trivy|gitleaks|helm|lint-infra]...
#
#   app         lint, typecheck, test, build, size im Build-Container (Dockerfile-Target "check")
#   image       Runtime-Image bauen (otc:local) und Smoke-Test
#   trivy       Trivy: Lockfile/Konfiguration (fs) + Runtime-Image, MEDIUM+ mit verfügbarem Fix
#   osv         OSV-Scanner: Lockfile gegen die OSV-Datenbank (zweite Quelle neben Trivy/pnpm audit)
#   gitleaks    Secret-Scan über die Git-History und vorhandene Build-Artefakte (dist/)
#   helm        helm lint + template | kubeconform (Kubernetes 1.36)
#   lint-infra  hadolint (Dockerfile), shellcheck (Skripte), actionlint + zizmor (Workflow-Sicherheit)
#
# Hinter TLS-Proxys: DOCKER_BUILD_ARGS="--build-arg APT_HTTPS=true --secret id=extra_ca,src=/pfad/ca.crt"
#                    EXTRA_CA_FILE=/pfad/ca.crt (CA für Werkzeug-Container, z. B. kubeconform-Schemas)
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"

# Werkzeug-Images (Tag + Digest) aus scripts/tools/Dockerfile – dort pflegt Dependabot die Versionen
tool() {
  local ref
  ref="$(awk -v n="$1" 'toupper($1) == "FROM" && $3 == "AS" && $4 == n { print $2 }' scripts/tools/Dockerfile)"
  [ -n "$ref" ] || { echo "Werkzeug $1 fehlt in scripts/tools/Dockerfile" >&2; exit 2; }
  printf '%s' "$ref"
}
TRIVY_IMAGE="$(tool trivy)"
GITLEAKS_IMAGE="$(tool gitleaks)"
OSV_IMAGE="$(tool osv-scanner)"
HELM_IMAGE="$(tool helm)"
KUBECONFORM_IMAGE="$(tool kubeconform)"
HADOLINT_IMAGE="$(tool hadolint)"
SHELLCHECK_IMAGE="$(tool shellcheck)"
ACTIONLINT_IMAGE="$(tool actionlint)"
ZIZMOR_IMAGE="$(tool zizmor)"

IMAGE_TAG="${OTC_IMAGE:-otc:local}"
K8S_VERSION="${K8S_VERSION:-1.36.0}"
# Werkzeug-Container: ohne Rechte, nur Lesezugriff aufs Repo
RUN=(docker run --rm --cap-drop ALL --security-opt no-new-privileges -u "$(id -u):$(id -g)")
# Hinter einem Proxy auf dem Host (nur lokal) brauchen die Werkzeug-Container das Host-Netz, um ihn zu erreichen
if [ -n "${HTTPS_PROXY:-}" ]; then RUN+=(--network host -e HTTPS_PROXY -e "https_proxy=$HTTPS_PROXY" -e NO_PROXY); fi
if [ -n "${EXTRA_CA_FILE:-}" ]; then
  RUN+=(-v "$EXTRA_CA_FILE:/etc/ssl/certs/ca-certificates.crt:ro" -e SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt)
fi
read -r -a BUILD_ARGS <<<"${DOCKER_BUILD_ARGS:-}"

step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

check_app() {
  step 'App: lint, typecheck, test, build, size (Container)'
  docker build "${BUILD_ARGS[@]}" --target check --progress plain -t otc:check .
}

check_image() {
  step "Runtime-Image bauen ($IMAGE_TAG) und Fixtures-Image"
  docker build "${BUILD_ARGS[@]}" --target runtime -t "$IMAGE_TAG" .
  docker build "${BUILD_ARGS[@]}" --target fixtures -t otc:fixtures .
  step 'Compose-Stack starten (Fixtures → Ingest → Server, gehärtet)'
  export OTC_IMAGE="$IMAGE_TAG" OTC_PORT="${OTC_PORT:-18080}"
  docker compose down -v --remove-orphans >/dev/null 2>&1 || true
  trap 'docker compose logs --no-color server ingest | tail -50; docker compose down -v >/dev/null 2>&1' RETURN
  docker compose up -d --no-build --wait --wait-timeout 90 server
  step 'Smoke-Test gegen den Container (aus dem Compose-Netz)'
  docker run --rm --network otc_web --cap-drop ALL --security-opt no-new-privileges \
    --entrypoint node otc:fixtures scripts/smoke.mjs http://server:8080
  step 'Laufzeit-Härtung im Image (Permission-Model): Schreiben, Prozesse, Worker, eval müssen scheitern'
  "$ROOT/scripts/runtime-probe.sh" "$IMAGE_TAG"
}

check_trivy() {
  step 'Trivy: Abhängigkeiten, Secrets, Fehlkonfiguration (Dateisystem)'
  "${RUN[@]}" -e TRIVY_CACHE_DIR=/tmp/trivy -v "$ROOT:/repo:ro" -w /repo "$TRIVY_IMAGE" \
    fs --exit-code 1 --ignore-unfixed --ignorefile .trivyignore.yaml --severity MEDIUM,HIGH,CRITICAL \
    --scanners vuln,secret,misconfig --skip-dirs node_modules --skip-dirs e2e \
    `# e2e: Test-Code; full-values.yaml: absichtlich alle Optionen an, inkl. Platzhalter-Werten` \
    --skip-files deploy/helm/otc/ci/full-values.yaml \
    `# scripts/tools/Dockerfile: nur Pinliste der Werkzeug-Images für Dependabot, wird nie gebaut` \
    --skip-files scripts/tools/Dockerfile .
  if docker image inspect "$IMAGE_TAG" >/dev/null 2>&1; then
    step "Trivy: Runtime-Image $IMAGE_TAG"
    docker save "$IMAGE_TAG" -o "$ROOT/.data/otc-image.tar"
    "${RUN[@]}" -e TRIVY_CACHE_DIR=/tmp/trivy -v "$ROOT/.data:/in:ro" "$TRIVY_IMAGE" \
      image --exit-code 1 --ignore-unfixed --severity MEDIUM,HIGH,CRITICAL --input /in/otc-image.tar
    rm -f "$ROOT/.data/otc-image.tar"
  else
    echo "(Image $IMAGE_TAG nicht vorhanden – zuerst: $0 image)"
  fi
}

check_gitleaks() {
  # Vor dem Commit: was gestaged ist, landet sonst unwiderruflich in der History (die nie umgeschrieben wird)
  step 'gitleaks: gestagte Änderungen (vor dem Commit)'
  "${RUN[@]}" -v "$ROOT:/repo:ro" -w /repo "$GITLEAKS_IMAGE" \
    git --pre-commit --staged --redact -v --config .gitleaks.toml .
  step 'gitleaks: Secrets in der Git-History'
  "${RUN[@]}" -v "$ROOT:/repo:ro" -w /repo "$GITLEAKS_IMAGE" \
    git --redact -v --config .gitleaks.toml .
  for d in apps/web/dist apps/server/dist apps/ingest/dist; do
    [ -d "$d" ] || continue
    step "gitleaks: Build-Artefakte $d"
    "${RUN[@]}" -v "$ROOT:/repo:ro" -w /repo "$GITLEAKS_IMAGE" dir --redact -v --config .gitleaks.toml "$d"
  done
}

check_osv() {
  step 'OSV-Scanner: pnpm-lock.yaml'
  "${RUN[@]}" -v "$ROOT:/repo:ro" -w /repo "$OSV_IMAGE" scan source --lockfile pnpm-lock.yaml
}

check_helm() {
  step 'Helm: lint (strict)'
  local chart=deploy/helm/otc
  local -a variants=('' "-f $chart/ci/full-values.yaml" '-f deploy/helm/values-production.yaml' '-f deploy/helm/values-staging.yaml'
    '-f deploy/helm/values-production.yaml -f deploy/helm/values-cdn.example.yaml'
    '-f deploy/helm/values-production.yaml -f deploy/helm/values-ha.example.yaml')
  for v in "${variants[@]}"; do
    # shellcheck disable=SC2086 # Werte-Datei bewusst als zwei Wörter
    "${RUN[@]}" -e HOME=/tmp -v "$ROOT:/repo:ro" -w /repo "$HELM_IMAGE" lint "$chart" --strict $v
  done
  step 'Helm: unsichere Kombinationen müssen abgelehnt werden'
  local -a bad=('--set server.config.trustProxyHops=2'
    '--set ingress.traefikRateLimit.enabled=true --set ingress.traefikRateLimit.ipStrategyDepth=1'
    '--set server.extraEnv[0].name=ORIGIN_VERIFY_TOKEN --set server.extraEnv[0].value=x')
  for v in "${bad[@]}"; do
    # shellcheck disable=SC2086 # Argumente bewusst als mehrere Wörter
    if "${RUN[@]}" -e HOME=/tmp -v "$ROOT:/repo:ro" -w /repo "$HELM_IMAGE" template otc "$chart" $v >/dev/null 2>&1; then
      echo "FEHLER: Chart akzeptiert unsichere Werte: $v" >&2
      return 1
    fi
  done
  step 'Helm: ConfigMaps ohne Zugangsdaten (Begründung für Trivy-Ausnahme A-9)'
  local cms
  cms="$("${RUN[@]}" -e HOME=/tmp -v "$ROOT:/repo:ro" -w /repo "$HELM_IMAGE" template otc "$chart" \
    -f "$chart/ci/full-values.yaml" --show-only templates/configmap.yaml)"
  # *_ALLOWED_HOSTS sind Host-Allowlists (SSRF-Schutz), keine Zugangsdaten
  if grep -Ei '^ +[a-z0-9_]*(token|secret|passw|apikey|api_key|private|credential|webhook)[a-z0-9_]*:' <<<"$cms" |
    grep -Evq '^ +[A-Z0-9_]+_ALLOWED_HOSTS:'; then
    echo 'FEHLER: ConfigMap enthält einen Schlüssel, der nach Zugangsdaten aussieht – gehört in ein Secret' >&2
    return 1
  fi
  step "Helm: template | kubeconform (Kubernetes $K8S_VERSION)"
  for v in "${variants[@]}"; do
    # shellcheck disable=SC2086
    "${RUN[@]}" -e HOME=/tmp -v "$ROOT:/repo:ro" -w /repo "$HELM_IMAGE" template otc "$chart" -n otc $v
    echo '---'
  done | "${RUN[@]}" -i "$KUBECONFORM_IMAGE" -strict -summary -kubernetes-version "$K8S_VERSION" \
    -schema-location default \
    -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/49729e49e8f062933e3716a26540d41b0cd0856c/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' \
    -
}

check_lint_infra() {
  step 'hadolint: Dockerfile'
  "${RUN[@]}" -v "$ROOT:/repo:ro" -w /repo "$HADOLINT_IMAGE" \
    hadolint --config .hadolint.yaml --failure-threshold warning Dockerfile
  step 'shellcheck: Shell-Skripte'
  mapfile -t scripts < <(git ls-files '*.sh')
  "${RUN[@]}" -v "$ROOT:/repo:ro" -w /repo "$SHELLCHECK_IMAGE" -S warning "${scripts[@]}"
  step 'actionlint: GitHub-Workflows'
  "${RUN[@]}" -v "$ROOT:/repo:ro" -w /repo "$ACTIONLINT_IMAGE" -shellcheck= -color
  step 'zizmor: Sicherheitsprobleme in Workflows (Script-Injection, Token-Rechte, ungepinnte Actions …)'
  "${RUN[@]}" -e HOME=/tmp -v "$ROOT:/repo:ro" -w /repo "$ZIZMOR_IMAGE" --offline --min-severity medium .github/workflows
}

mkdir -p "$ROOT/.data"
targets=("$@")
[ ${#targets[@]} -eq 0 ] && targets=(all)
for t in "${targets[@]}"; do
  case "$t" in
    all) check_lint_infra; check_helm; check_gitleaks; check_osv; check_app; check_image; check_trivy ;;
    osv) check_osv ;;
    app) check_app ;;
    image) check_image ;;
    trivy) check_trivy ;;
    gitleaks) check_gitleaks ;;
    helm) check_helm ;;
    lint-infra) check_lint_infra ;;
    *) echo "Unbekanntes Ziel: $t" >&2; exit 2 ;;
  esac
done
step 'Alle angeforderten Prüfungen bestanden'
