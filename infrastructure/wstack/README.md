<!-- SPDX-License-Identifier: Apache-2.0 -->
# OCM W-Stack baseline

The identity integration of the FAP uses the OCM W-Stack services of the
federation. This directory pins the version of each of them, so that every
installation and test run targets the same release.

- `wstack-images.lock.tsv` lists every Helm chart and container image of the
  `ocm-wstack` ApplicationSet of
  [eclipse-xfsc/deployment](https://github.com/eclipse-xfsc/deployment), with
  its sha256 digest. The first line records the `deployment` commit it was
  built from.
- `wstack-images.cluster.lock.tsv` is the same for an installation on a cluster,
  with PCM Cloud ([Two locks](#two-locks)).
- `mirror-wstack-images.sh` regenerates the lock from a `deployment` commit,
  and can copy the pinned images and charts to another registry.
  `list-images.py` is its helper that lists the images of rendered charts.
- `check-baseline.py` checks the lock, the registry and a running namespace.
  The tests of both are in `tests/`.

Tags on the XFSC registry can move and the charts pull with
`pullPolicy: Always`, so the digest is what counts, not the tag.

**The lock records and detects; it does not pin an installation.** The
`ocm-wstack` ApplicationSet installs from the `deployment` repository at its
own revision (`tag: main` in its values), so an Argo CD install follows that
branch, not this file. Use the lock to check what runs (`--cluster`), to
notice when the published tags move (`--registry`), and as the list to mirror.

## Two locks

| Lock | `deployment` commit | For |
|---|---|---|
| `wstack-images.lock.tsv` | `55e28aa` | The local W-Stack ([`local/`](local/README.md)), whose scripts are written for that commit's charts |
| `wstack-images.cluster.lock.tsv` | `01f9e93` | An installation on a cluster with Helm, PCM Cloud included. The verifier is 1.4.2, and the status list service is 1.6.0 instead of the chart's 1.5.0 |

The status list service 1.6.0 writes the status bits in the order of the IETF
format, 1.5.0 in the reverse order. The guard and the connectors must be set to
the same order (`statusListBitOrder`: `lsb` with 1.6.0, `msb` with 1.5.0), or a
revoked credential passes.

## Status of this baseline

This section is about `wstack-images.lock.tsv`.

The pinned versions are the latest ones we know of, not a release agreed for a
running installation. They come from `deployment` commit `55e28aa`, the
revision the FAP's presentation flows were tested against. No Easy Stack
Builder (ESB) installation of the W-Stack runs on a FACIS cluster yet, so the
lock has not been checked against one.

The ESB OCM-WStack node may install another revision. The latest public node we
know of, 12.6.4, installs `deployment` commit `c1ba65c`, whose verifier
(`credential-verification-service` 1.2.2-alpha) is below the constraint in the
next section.

Revise the baseline once an ESB installation is available and working:

1. Read the `deployment` revision it installs (the `argoRevision` of the node's
   `upstream-lock.json`, or the revision of its Argo CD applications).
2. Regenerate the lock from that revision (see [Updating](#updating)).
3. Check the installation: `check-baseline.py --cluster <namespace>`.
4. If the verifier is below 1.3.0, either upgrade it in that installation or
   adapt the FAP's presentation client and its constraint below.

## Required components

| Image | Constraint |
|---|---|
| `ocm-wstack/issuance-service` | |
| `ocm-wstack/pre-authorization-bridge` | |
| `ocm-wstack/credential-retrieval-service` | |
| `ocm-wstack/storage-service` | |
| `ocm-wstack/credential-verification-service` | 1.3.0 or later: the release line the FAP's presentation flows were tested with (DCQL queries from the tenant's presentation profiles, `/wallet/authorize`). A pre-release such as `1.3.0-alpha` is below `1.3.0` |
| `ocm-wstack/status-list-service` | |
| `ocm-wstack/well-known-service` | |
| `tsa/signer` | |
| `tsa/crypto-provider-hashicorp-vault-plugin` | |

Also in the lock but not required: `common-services/sd-jwt-service` (SD-JWT
credentials, not used by the FAP today), `tsa/policy`, the dummy content signer
and the offering bootstrap.

Not covered by the lock:

- Keycloak and PCM Cloud, which are not part of the `ocm-wstack` ApplicationSet
  (the cluster lock has PCM Cloud).
- What other ApplicationSets install: the XFSC Kubernetes operator (the pods
  carry `inject.xfsc.io/enabled`), NATS, OpenBao and the External Secrets
  Operator, and the databases (Cassandra, Postgres).
- The DIDComm connector, which the ApplicationSet excludes. The Easy Stack
  Builder OCM-WStack node deploys it, on a `latest` tag.

## Local W-Stack

[`local/`](local/README.md) installs this baseline on a one-node kind cluster, from the
`deployment` commit of the lock, with a tenant and what wallets need locally (a local CA, the
tenant's `did:web` document on 443). It also brings it back after a reboot. Local tests only.

## Checks

```bash
python3 infrastructure/wstack/check-baseline.py                              # lock file only
python3 infrastructure/wstack/check-baseline.py --expect-deployment 55e28aa  # and its deployment commit
python3 infrastructure/wstack/check-baseline.py --registry [--strict]        # tags moved since the lock (skopeo)
python3 infrastructure/wstack/check-baseline.py --cluster <namespace>        # pods run the pinned digests (kubectl)
python3 -m unittest discover -s infrastructure/wstack/tests
```

A moved tag is a warning unless `--strict` is given; the weekly CI run uses
`--strict`, so drift fails the run and notifies. `--strict` only applies with
`--registry`, and `--context` only with `--cluster`.

In `--cluster` mode, images are matched on their repository path, also when a
mirror adds a prefix (`<registry>/<prefix>/ocm-wstack/...`), so pods pulling
from a mirror are checked too. The check fails when a pod runs another digest,
and when a required image has no running container in the namespace. Images
that are not in the lock (NATS, Cassandra...) are only listed.

## Updating

```bash
infrastructure/wstack/mirror-wstack-images.sh --ref <deployment commit>
python3 infrastructure/wstack/check-baseline.py --expect-deployment <deployment commit>
```

The cluster lock (its global values only make PCM Cloud's charts render):

```bash
infrastructure/wstack/mirror-wstack-images.sh --ref <deployment commit> --appset ocm-wstack \
  --path 'PCM Cloud/Account Service' --path 'PCM Cloud/Api Proxy' --path 'PCM Cloud/Web UI' \
  --set global.domain=example.org --set global.tenantId=wallet --set status-list-service.image.tag=1.6.0 \
  --lock infrastructure/wstack/wstack-images.cluster.lock.tsv
python3 infrastructure/wstack/check-baseline.py --lock infrastructure/wstack/wstack-images.cluster.lock.tsv
```

`--registry` and `--cluster` also take `--lock`.

Without `--apply` the script only writes the lock. Review its diff like a
dependency upgrade. If a chart fails to build or render, it stops without
writing the lock. With `--apply --target <registry>/<prefix>` it also copies
the images and charts by their locked digest and checks the digest at the
destination. Cosign signatures are not copied.

The script needs bash, git, helm 3.8 or later, skopeo and python3 with PyYAML
(`pip install -r infrastructure/wstack/requirements.txt`), and runs on Linux
and macOS. The checks only need python3 (plus skopeo or kubectl for the online
modes); the unit tests also need PyYAML.
