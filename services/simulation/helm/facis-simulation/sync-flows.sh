#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copy ORCE flow JSON files into the chart's files/ directory so Helm can
# bundle them into the orce-flows ConfigMap at render time.
#
# Run before `helm install/upgrade` whenever the flow JSON changes.
#
# Usage:
#   cd services/simulation/helm/facis-simulation
#   ./sync-flows.sh
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ORCE_DIR="${SCRIPT_DIR}/../../orce"
DEST="${SCRIPT_DIR}/files/orce-flows"

if [[ ! -d "${ORCE_DIR}/flows" ]]; then
    echo "error: ${ORCE_DIR}/flows not found" >&2
    exit 1
fi

mkdir -p "${DEST}"

# Wipe stale copies first so removed flows don't linger in the ConfigMap.
find "${DEST}" -maxdepth 1 -type f \( -name '*.json' -o -name '*.subflow.json' \) -delete

# The legacy flows (orce/DEPRECATED.md) run only with compatibilityMode=legacy, which
# renders no flow ConfigMap; in orce mode they would take over node ids of the live tabs.
LEGACY=(facis-simulation.json facis-simulation-cluster.json)
for flow in "${ORCE_DIR}"/flows/*.json; do
    [[ " ${LEGACY[*]} " == *" $(basename "${flow}") "* ]] && continue
    cp -v "${flow}" "${DEST}/"
done
if [[ -d "${ORCE_DIR}/subflows" ]]; then
    cp -v "${ORCE_DIR}"/subflows/*.subflow.json "${DEST}/" 2>/dev/null || true
fi

echo
echo "Synced flows to ${DEST}"
ls -1 "${DEST}"/*.json | sed 's|.*/|  |'
