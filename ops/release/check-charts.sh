#!/usr/bin/env bash
# Checks that the service charts install from a clean checkout:
#   1. the flow copies in each chart's files/ match their sources (sync-flows.sh
#      changes nothing);
#   2. helm lint --strict;
#   3. the rendered flow ConfigMap carries every source flow.
# Run from anywhere; needs git, helm and jq. It runs sync-flows.sh, so on a
# mismatch the working tree already holds the fix: commit it.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

# The values a chart refuses to render without (placeholders, never deployed).
required() {
    case "$1" in
        *facis-dsp-connector) echo "--set dsp.hmacSecret=x --set dsp.pg.password=x --set dedicatedOrce.adminToken=x" ;;
    esac
}

fail=0
bad() { echo "FAIL  $1" >&2; fail=1; }

for sync in services/*/helm/*/sync-flows.sh; do
    chart="$(dirname "${sync}")"
    # charts with settings of their own are checked by their own workflow
    case "${chart}" in *facis-guard) continue ;; esac
    bash "${sync}" >/dev/null
    drift="$(git status --porcelain -- "${chart}/files")"
    if [ -n "${drift}" ]; then bad "${chart}: flow copies differ from the sources"; echo "${drift}" >&2; fi
    # shellcheck disable=SC2046 # the values are words on purpose
    keys="$(helm template r "${chart}" $(required "${chart}") -s templates/orce-flows-configmap.yaml \
        | grep -cE '^  "?[A-Za-z0-9._-]+\.json"?: \|' || true)"
    want="$(find "${chart}/files/orce-flows" -maxdepth 1 -name '*.json' | wc -l | tr -d ' ')"
    src="$(find "${chart}/../../orce/flows" -maxdepth 1 -name '*.json' | wc -l | tr -d ' ')"
    if [ "${want}" -lt "${src}" ] || [ "${keys}" != "${want}" ]; then
        bad "${chart}: ${src} source flows, ${want} in the chart, ${keys} in the rendered ConfigMap"
    else
        echo "ok    ${chart}: ${keys} flows rendered"
    fi
done

for manifest in services/*/helm/*/Chart.yaml; do
    chart="$(dirname "${manifest}")"
    # charts with settings of their own are checked by their own workflow
    case "${chart}" in *facis-guard) continue ;; esac
    # shellcheck disable=SC2046
    if helm lint --strict --quiet "${chart}" $(required "${chart}") >/dev/null; then
        echo "ok    ${chart}: helm lint"
    else
        bad "${chart}: helm lint"
    fi
done
exit "${fail}"
