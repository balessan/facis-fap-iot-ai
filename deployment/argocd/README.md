# Deploying the charts with Argo CD

Example Argo CD resources for the charts of this repository, for the team that operates Argo CD. They
are a handoff: applying them, reviewing each diff and syncing are that team's decisions. The charts
install the same way with `helm install`.

| File | Content |
|---|---|
| `project.yaml` | AppProject `facis-iot-ai`: this repository only, namespaces `orce` and `guard` only, no cluster-scoped resource, no Secret |
| `applications/*.yaml` | One Application per chart |
| `check.py` | The checks CI runs on these files |

The AI Insight UI has no Application: its bundle is deployed to the ORCE by
`services/ai-insight-ui/scripts/deploy.sh`, not by its chart. Neither do the W-Stack and PCM Cloud,
which are deployed by the Easy Stack Builder.

## Before installing Argo CD: the Easy Stack Builder installs its own

The Builder's OCM W-Stack node (checked: 12.6.4) installs a pinned Argo CD in the namespace
`argocd`. Its first run stops with `NOT_FRESH` when one of the namespaces `observability`,
`security`, `argocd`, `infrastructure` or `ocm-wstack` already exists. **Don't install Argo CD by hand
on a cluster that will receive the W-Stack from the Builder:** let the Builder install it, then add
these resources. The schema CI checks against is the one of the Argo CD that node installs (3.5.3).

## How it works

Argo CD pulls from Git; GitHub holds no cluster credential. A change goes:

1. merge to `main`; publish the images and charts (`docs/ci-cd.md`);
2. set `targetRevision` to the reviewed commit, and the image by digest in `helm.values`;
3. refresh, review the diff, sync by hand.

## Rules these files follow

- **Manual sync.** No automated sync, prune or self-heal, no cascading deletion.
- **A commit, never a branch.** `targetRevision` is a placeholder to replace with a reviewed commit
  SHA. Following `main` would deploy breaking changes as soon as they're merged.
- **No Secret from Git.** The values turn off every Secret the charts can render, and the project
  refuses them. The header of each file lists the Secrets to create first.
- **One owner per release.** Don't run `helm upgrade` on a release Argo CD manages.

## Before the first sync

1. Create the namespace and the Secrets and ConfigMaps each Application lists.
2. Set Argo CD's resource tracking to annotations (`application.resourceTrackingMethod: annotation`,
   the default since Argo CD 3.0). The charts use `app.kubernetes.io/instance` in their selectors, and
   label tracking would rewrite it.
3. Replace the placeholders, then apply the project and one Application:

   ```bash
   kubectl apply -f deployment/argocd/project.yaml
   kubectl apply -f deployment/argocd/applications/facis-guard.yaml
   ```

4. Read the diff before syncing: `argocd app diff facis-guard`.

## What a sync does beyond applying manifests

The flow-deploy Jobs and the guard's client registration are Helm `post-install,post-upgrade` hooks.
Argo CD runs them after **every** sync. The flow Jobs of the simulation, SFTP and industrial charts
write into the ORCE other services share: they merge by node id and leave the other tabs alone, but
removing an Application doesn't remove its flows from the ORCE.

## Adopting a release installed with Helm

Expect differences, and take a backup of the volumes first.

- Compare before anything else: create the Application, don't sync, read the diff.
- Immutable fields (StatefulSet `volumeClaimTemplates`, selectors, PVC labels) can't be adopted in
  place when they differ. The connector needed a reinstall that preserved its volumes when it moved
  to a Helm release (`docs/qa-self-assessment.md`, NF-10); plan for the same.
- The release history stays in Helm's Secrets; rollbacks are then done in Argo CD.

What isn't covered: the resources under `infrastructure/` that patch objects other parties own (the
shared ORCE, the ingress controller). Argo CD can't adopt a patch; they stay manual.
