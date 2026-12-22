<!-- SPDX-License-Identifier: Apache-2.0 -->
# CI/CD Pipeline Configuration

## Overview

The FACIS FAP IoT & AI project uses **GitHub Actions** for continuous integration and delivery.
All workflows are defined in `.github/workflows/`.

## Pipelines

### CI Pipeline (`ci.yml`)

Triggered on pushes to `main`/`develop` and pull requests to `main`.

| Job | Service | Steps |
|-----|---------|-------|
| `lint-simulation`, `test-simulation` | Simulation | ruff, black, mypy; unit, integration and BDD tests, Codecov |
| `lint-sftp-ingestion`, `test-sftp-ingestion` | SFTP ingestion | ruff, black; tests, Codecov |
| `test-orce-flows` | DSP connector, simulation, industrial and SFTP ingestion, AI Insight UI | ORCE flow specs |
| `test-ai-insight-orce` | AI Insight Service | ORCE flow tests |
| `build` | Simulation, SFTP ingestion | Docker image build (main branch only, not pushed) |

Other workflows check the credential schemas, the policy bundle and the W-Stack baseline when their
files change.

### Publish Pipeline (`publish.yml`)

Builds every image and packages every chart of the repository.

| Trigger | Version | Pushed |
|---|---|---|
| Pull request that touches an image's sources, a chart or the release scripts | `0.0.0-sha.g<commit>` | No: build and package only |
| Manual run (`workflow_dispatch`), on any branch or tag | `0.0.0-sha.g<commit>` | Yes, a development version |
| Published GitHub release | The tag without its `v`. It must be SemVer (`v1.2.3`, `v1.2.3-rc.1`) | Yes |

| Image | Built from |
|---|---|
| `simulation-service` | `services/simulation` |
| `simulation-orce` | `services/simulation/orce` |
| `sftp-ingestion-service` | `services/sftp-ingestion-service` |
| `ai-insight-orce` | `services/ai-insight-service/orce` |
| `ai-insight-ui` | `services/ai-insight-ui` (local development and the chart's standalone variant only: its nginx proxies the simulation's control API without a login, so never put it behind a public route) |

Images are `linux/amd64`. The run's summary lists each image with its digest: deploy by digest.
Charts (`services/*/helm/*` and `infrastructure/*/chart`) are pushed to
`<registry>/<namespace>/charts` as OCI artefacts, with the run's version as chart version and
appVersion.

### Chart Flows (`chart-flows.yml`)

Triggered on changes under `services/*/helm/` and `services/*/orce/`. Runs
`ops/helm/check-chart-flows.sh`: the ORCE flows committed in each chart match their sources, and all of
them are in the rendered ConfigMap. After a flow changes, run the chart's `sync-flows.sh` and commit
both.

### Helm Charts (`helm-charts.yml`)

Triggered on changes under `services/*/helm/`, `infrastructure/*/chart/`,
`infrastructure/*/values-*.yaml` and `ops/helm/`. Runs `ops/helm/check-charts.sh`: `helm lint`
and `helm template` for every chart; for the charts that can take their secrets from an external
store, also in that mode and with their `values-icam.example.yaml`, with the refusals they must
make. It fails on a chart the script does not know.

### Dependency & License Checks

| Workflow | Purpose |
|----------|---------|
| `eclipse-dash.yml` | Eclipse dependency license compliance check |
| `sbom.yml` | Software Bill of Materials (SBOM) generation |

### Dependabot

Configured in `.github/dependabot.yml` for weekly updates to:
- GitHub Actions versions
- pip (Python) dependencies

## Deployment

### Development

Local development runs services under **Helm + Kubernetes** the same way
production does (see Production below). Docker Compose is **not** part of
any FACIS deliverable per TDR §9.1.1; the simulation service no longer
ships any `docker-compose*.yml`. For background on the migration see
[`services/simulation/docs/orce-runtime/migration-guide.md`](../services/simulation/docs/orce-runtime/migration-guide.md).

### Production (Kubernetes)

Production deployments use **Helm** on **Kubernetes v1.29+** (IONOS Cloud):

```bash
# Install simulation service
helm install facis-simulation services/simulation/helm/facis-simulation/ \
  --namespace facis --create-namespace \
  -f values-production.yaml

# Install AI insight service
helm install facis-ai-insight services/ai-insight-service/helm/facis-ai-insight/ \
  --namespace facis \
  -f values-production.yaml

# Install AI insight UI (ConfigMaps + Secrets for ORCE)
helm install facis-ai-insight-ui services/ai-insight-ui/helm/facis-ai-insight-ui/ \
  --namespace facis \
  -f values-production.yaml
```

### ORCE-Based Deployment

The XFSC ORCE (Orchestration Engine) handles service orchestration, including:
- Deploy/redeploy/uninstall with zero manual intervention
- Builder Node orchestration for deployment workflows
- Integration with Keycloak for credential management

## Release Artifacts

Each release produces OCI images and Helm charts in the configured registry.

## Registry Configuration

By default everything goes to GHCR, under `ghcr.io/eclipse-xfsc/facis-fap-iot-ai`, with the job's own
token: no secret to configure. A new GHCR package is private until an administrator of the
organisation makes it public; until then, a cluster needs an image pull Secret.

To publish elsewhere (for example a Harbor project), a repository administrator sets:

| Kind | Name | Value |
|---|---|---|
| Variable | `PUBLISH_REGISTRY` | Registry host |
| Variable | `PUBLISH_NAMESPACE` | Project or path in it |
| Secret | `PUBLISH_USERNAME`, `PUBLISH_PASSWORD` | An account that can push there |

The charts' default image repositories name GHCR: with another registry, set `image.repository` when
installing.

## Security

- All CI runs include security checks
- Dependencies are scanned for license compliance (Eclipse Dash)
- SBOM generation for supply chain security
- Secrets managed via GitHub repository secrets
