#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# check-chart-flows.sh: the charts carry the ORCE flows of the sources, so that
# they install from a clean checkout (an operator's `helm install`, or a GitOps
# tool that can't run scripts). For each chart with a sync-flows.sh:
#   1. the copies in its files/ match the sources (sync-flows.sh changes nothing);
#   2. the copies are committed, not only on disk (an ignored copy counts as missing);
#   3. no two copies of a chart share a node id (the flow deploy merges by id, so one
#      would take the other's node over);
#   4. the rendered flow ConfigMap has every copy.
# The guard's chart is checked by its own workflow (build-flow.py --check).
#
# It runs sync-flows.sh, so on a mismatch the working tree already holds the
# fix: commit it. Copies that are right but not committed yet count as a
# mismatch too; --allow-uncommitted compares with the files instead.
#
# Usage: ops/helm/check-chart-flows.sh [--allow-uncommitted]   (needs git and helm)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

uncommitted=0
case "${1:-}" in
    "") ;;
    --allow-uncommitted) uncommitted=1 ;;
    *) echo "usage: check-chart-flows.sh [--allow-uncommitted]" >&2; exit 2 ;;
esac

# The values a chart refuses to render without (placeholders, never deployed). The
# service login's (dsp.serviceIdentity) are ignored where the chart has no such setting.
required() {
    case "$1" in
        *facis-dsp-connector)
            echo "--set dsp.hmacSecret=x --set dsp.pg.password=x --set dedicatedOrce.adminToken=x"
            echo "--set dsp.serviceIdentity.tokenUrl=x --set dsp.serviceIdentity.credentialSecret=x"
            echo "--set dsp.serviceIdentity.openbao.address=x --set dsp.serviceIdentity.openbao.role=x --set dsp.serviceIdentity.openbao.key=x" ;;
    esac
}

# the state of a chart's copies: file names and checksums, or what git reports
state() {
    if [ "${uncommitted}" = 1 ]; then
        find "$1/files" -type f -name '*.json' -exec git hash-object --no-filters {} \; -print | paste - - | sort
    else
        git status --porcelain --ignored -- "$1/files"
    fi
}

work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
fail=0
bad() { echo "FAIL  $1" >&2; fail=1; }

for sync in services/*/helm/*/sync-flows.sh; do
    chart="$(dirname "${sync}")"
    case "${chart}" in *facis-guard) continue ;; esac

    before=""
    if [ "${uncommitted}" = 1 ]; then before="$(state "${chart}")"; fi
    bash "${sync}" >/dev/null
    after="$(state "${chart}")"
    if [ "${before}" != "${after}" ]; then
        bad "${chart}: the flow copies differ from the sources; run ${sync} and commit both"
        diff <(echo "${before}") <(echo "${after}") >&2 || true
    fi

    # shellcheck disable=SC2046 # the values are words on purpose
    if ! helm template r "${chart}" $(required "${chart}") -s templates/orce-flows-configmap.yaml > "${work}/flows.yaml"; then
        bad "${chart}: the flow ConfigMap does not render"
        continue
    fi
    dup="$(find "${chart}/files/orce-flows" -type f -name '*.json' -exec jq -r 'if type == "array" then .[] else ., (.flow // [])[] end
        | objects | .id // empty' {} + | sort | uniq -d | head -5 | tr '\n' ' ')"
    [ -z "${dup}" ] || bad "${chart}: node ids in more than one flow copy: ${dup}"
    n=0
    missing=""
    while IFS= read -r flow; do
        n=$((n + 1))
        name="$(basename "${flow}")"
        grep -qE "^  \"?${name//./\\.}\"?: " "${work}/flows.yaml" || missing="${missing} ${name}"
    done < <(find "${chart}/files/orce-flows" -type f -name '*.json' | sort)
    if [ -n "${missing}" ]; then bad "${chart}: not in the rendered ConfigMap:${missing}"; else echo "ok    ${chart}: ${n} flow copies rendered"; fi
done
exit "${fail}"
