#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Lints and packages every chart (services/*/helm/* and infrastructure/*/chart)
# at one version, which is also its appVersion: the default tag of the images
# built with it.
# Usage: package-charts.sh <version> <output directory>
set -euo pipefail
version="${1:?usage: package-charts.sh <version> <output directory>}"
out="${2:?output directory}"
mkdir -p "${out}"
out="$(cd "${out}" && pwd)"
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

n=0
for manifest in services/*/helm/*/Chart.yaml infrastructure/*/chart/Chart.yaml; do
    chart="$(dirname "${manifest}")"
    # a chart whose flow copies aren't committed would be published without them
    if [ -x "${chart}/sync-flows.sh" ]; then "${chart}/sync-flows.sh" >/dev/null; fi
    # values the chart refuses to render without (placeholders, for the lint)
    values=()
    case "${chart}" in
        *facis-dsp-connector) values=(--set dsp.hmacSecret=x --set dsp.pg.password=x --set dedicatedOrce.adminToken=x) ;;
        *facis-guard) values=(-f services/guard/local/values-local.yaml --set hydra.systemSecret=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx --set postgres.password=x) ;;
    esac
    helm lint --quiet "${chart}" "${values[@]}" >&2
    helm package "${chart}" --version "${version}" --app-version "${version}" --destination "${out}" >&2
    n=$((n + 1))
done
echo "${n} charts packaged at ${version} in ${out}" >&2
[ "${n}" -gt 0 ]
