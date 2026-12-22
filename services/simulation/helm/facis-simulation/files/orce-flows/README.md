<!-- SPDX-License-Identifier: Apache-2.0 -->
# Chart-bundled ORCE flows

This directory is the source for the `facis-simulation-orce-flows` ConfigMap
rendered by `templates/orce-flows-configmap.yaml`. It holds copies of the
flow JSON files under `services/simulation/orce/{flows,subflows}/`.

The copies are committed, so the chart renders from a clean checkout (an operator's `helm install`,
or a GitOps tool that can't run scripts). Never edit them here: edit the source flows, then run

```bash
services/simulation/helm/facis-simulation/sync-flows.sh
```

and commit both. CI fails when the copies and the sources differ (`ops/helm/check-chart-flows.sh`).
