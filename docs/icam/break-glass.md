<!-- SPDX-License-Identifier: Apache-2.0 -->
# Break-glass login (NFR-ICAM-03)

People log in with a wallet. When that path is down (login page, verifier, PCM Cloud), nobody can log in to
AI Insight, Superset or NiFi. Two administrator accounts work without it. They manage the platform; they give no
access to lakehouse data.

| Account | Where | What it can do |
|---|---|---|
| Administrator of the realm `master` | Keycloak administration console | manage the realms, clients and sessions |
| `admin` | ORCE editor, cluster-internal | see and repair the flows |

When Keycloak itself is down, only the ORCE account and the cluster's own access remain.

## When to use it

Only when the wallet login has failed for several people and cannot be repaired without these accounts. Two people
agree on it: the one who asks and the one who hands out the password.

## Steps

1. Write down the time, the reason and both names in the incident record.
2. Check that the path is down: `https://<login host>/.well-known/openid-configuration` does not answer, or a wallet
   login fails for two people.
3. The keeper of the password hands it over from the password store. Never by chat, e-mail or on a command line.
4. Log in. Keycloak: `https://<keycloak host>/admin/master/console/`. ORCE: `kubectl -n orce port-forward svc/orce 1880`,
   then `http://127.0.0.1:1880/orce/`.
5. Repair the path. Do not create password users in the realm `facis-wallet`, and do not weaken a client there: that
   would open a second way to the data.
6. Check that a wallet login works again.
7. Change both passwords, end the sessions of the administrator in Keycloak, and close the incident record with the
   events of that period (log stack, and Keycloak's administration events when they are switched on).

## Test

At each release, on a test cluster: the wallet path is switched off for 90 seconds, both accounts log in, and the
connectors go on negotiating meanwhile (scenarios "Administrators get in without a wallet" and "The control plane
works while the wallet login does not" in `ops/acceptance/bdd/features/quality.feature`).
