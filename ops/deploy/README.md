<!-- SPDX-License-Identifier: Apache-2.0 -->
# ops/deploy: the deployment steps

The steps that deploy this repository on a cluster, in the order of
[the deployment overview](../../docs/deployment-overview.md). They deploy the artefacts of the
checkout they belong to, with a site configuration kept outside it:

```bash
export FACIS_SITE=/path/to/site     # site.env, services.env, secrets/ (mode 700)
cp ops/deploy/site.env.example "$FACIS_SITE/site.env"            # then fill it in
cp ops/deploy/services.env.example "$FACIS_SITE/services.env"
ops/deploy/45-service-identities.sh check                        # prints, changes nothing
ops/deploy/45-service-identities.sh keys --apply                 # changes the cluster
DIFF=1 ops/deploy/46-trino-login.sh status --apply               # what a run would change
```

Every step refuses to run unless kubectl's current context is `KUBE_CONTEXT`, prints what it would
change unless given `--apply`, never puts a secret on a command line, and keeps a copy of an object
before it patches it (`$FACIS_SITE/backup/`).

| Step | Does |
|---|---|
| `45-service-identities.sh keys\|issue\|keycloak\|check` | each service's key in OpenBao, its FapServiceCredential, its Keycloak account |
| `46-trino-login.sh on\|policy\|policy-off\|passwords-off\|passwords-on\|status` | Trino's login types and its policy engine |
| `47-lakehouse-jobs.sh [test]` | the lakehouse jobs with their own identity |
| `48-trino-proxy.sh sidecar nifi\|superset \| check` | the login sidecar of NiFi and Superset |
| `49-trino-clients.sh nifi\|superset` | NiFi's connection pools and Superset's database through the sidecar |

The other stages of the overview move here one by one.
