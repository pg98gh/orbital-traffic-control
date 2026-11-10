#!/usr/bin/env bash
# Betriebswerkzeuge für Orbital Traffic Control im Kubernetes-Cluster (OPERATIONS.md).
#
#   deploy/scripts/otc-ops.sh <namespace> <release> rollback-data   # RB-3: Manifest auf previous
#   deploy/scripts/otc-ops.sh <namespace> <release> clear-halt      # RB-1: Halt nach 403/404/301 aufheben
#   deploy/scripts/otc-ops.sh <namespace> <release> ingest-now      # Ingest manuell starten (Usage-Policy!)
#   deploy/scripts/otc-ops.sh <namespace> <release> kill-switch on|off  # RB-1: CronJob anhalten/fortsetzen
#   deploy/scripts/otc-ops.sh <namespace> <release> status
#
# Production-Eingriffe nur nach Freigabe durch einen Menschen (CLAUDE.md).
set -euo pipefail

NS=${1:?Namespace fehlt}
REL=${2:?Release fehlt}
CMD=${3:?Befehl fehlt}
FULL="${REL}-otc"
[[ "$REL" == *otc* ]] && FULL="$REL"

run_job() {
  local name="$1"; shift
  local args_json="$1"
  kubectl -n "$NS" create job "$name" --from="cronjob/${FULL}-ingest" --dry-run=client -o json \
    | jq --argjson a "$args_json" '.spec.template.spec.containers[0].args = $a' \
    | kubectl -n "$NS" apply -f -
  kubectl -n "$NS" wait --for=condition=complete --timeout=300s "job/$name" || true
  kubectl -n "$NS" logs "job/$name"
}

case "$CMD" in
  rollback-data)
    run_job "${FULL}-rollback-$(date +%s)" '["/app/ingest/rollback.js","data","--confirm"]' ;;
  clear-halt)
    run_job "${FULL}-clearhalt-$(date +%s)" '["/app/ingest/rollback.js","clear-halt","--confirm"]' ;;
  ingest-now)
    run_job "${FULL}-ingest-manual-$(date +%s)" '["/app/ingest/cli.js"]' ;;
  kill-switch)
    STATE=${4:?on|off}
    [[ "$STATE" == on ]] && S=true || S=false
    kubectl -n "$NS" patch cronjob "${FULL}-ingest" -p "{\"spec\":{\"suspend\":${S}}}"
    echo "Hinweis: dauerhaft über values (ingest.suspend) setzen, sonst überschreibt das nächste helm upgrade den Zustand." ;;
  status)
    kubectl -n "$NS" get deploy,cronjob,jobs,pods,pvc -l "app.kubernetes.io/instance=${REL}"
    kubectl -n "$NS" run "otc-status-$(date +%s)" --rm -i --restart=Never --image=curlimages/curl:8.17.0 \
      --labels="app.kubernetes.io/name=otc,app.kubernetes.io/instance=${REL},app.kubernetes.io/component=test" \
      -- curl -fsS "http://${FULL}/api/health" ;;
  *)
    echo "Unbekannter Befehl: $CMD" >&2; exit 2 ;;
esac
