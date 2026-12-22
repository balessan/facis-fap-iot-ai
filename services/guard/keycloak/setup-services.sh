#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# The services' accounts in the Keycloak realm that issues the FAP's tokens (FR-IAM-008):
# one client per service, named after the service's DID, with a service account and no
# secret. Only the guard can open them: it signs the client assertion (private_key_jwt)
# with a key that stays in OpenBao, after it has checked the service's
# FapServiceCredential (POST /guard/service/token). Idempotent; a service that is no
# longer in the file is disabled.
#
# One audience per service: an account always gives all it has, whichever is asked for.
# The roles must be those of the credential, no more and no less: the guard compares.
#
# The tokens: azp = the service's DID, roles, org_did and purpose at the top level, the
# audiences of the file, 5 minutes, no refresh token.
#
# Usage: services/guard/keycloak/setup-services.sh
# Settings (environment):
#   KC_URL, KC_REALM (default facis-wallet), KC_ADMIN_*   as setup-broker.sh
#   SERVICES_FILE           JSON, the register of the guard's policy data:
#                           {"<service DID>": {"type": ..., "allowed_roles": [...],
#                            "audiences": [...], "purposes": [...]}}
#   GUARD_SERVICE_JWK_FILE  the guard's public key for these logins (JWK, EC P-256)
#   TOKEN_LIFESPAN_SECONDS  default 300
# Needs: curl, jq.
set -euo pipefail

KC_URL="${KC_URL:?set KC_URL to the Keycloak base URL}"; KC_URL="${KC_URL%/}"
REALM="${KC_REALM:-facis-wallet}"
ADMIN_REALM="${KC_ADMIN_REALM:-master}"
LIFESPAN="${TOKEN_LIFESPAN_SECONDS:-300}"
MARK="facis.setup-services"
FAP_ROLES='["administrator","data_engineer","data_scientist","data_analyst","operator"]'
for t in curl jq; do command -v "$t" >/dev/null || { echo "missing: $t" >&2; exit 2; }; done
[[ "${REALM}" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "KC_REALM: letters, digits, dashes and underscores only" >&2; exit 2; }
[[ "${LIFESPAN}" =~ ^[0-9]+$ ]] && [ "${LIFESPAN}" -ge 60 ] || { echo "TOKEN_LIFESPAN_SECONDS must be an integer of at least 60" >&2; exit 2; }
jq -e --argjson roles "${FAP_ROLES}" 'type == "object" and length > 0 and all(to_entries[];
    (.key | test("^did:web:[A-Za-z0-9._:%-]+:services:[A-Za-z0-9_-]+$"))
    and (.value.allowed_roles | type == "array" and length > 0 and all(.[]; . as $r | $roles | index($r) != null))
    and (.value.audiences | type == "array" and length == 1 and (.[0] | type == "string"))
    and (.value.purposes | type == "array" and length > 0 and all(.[]; type == "string" and test("^[a-z_]+$"))))' "${SERVICES_FILE:?set SERVICES_FILE}" >/dev/null \
    || { echo "SERVICES_FILE: a service DID, FAP roles, purposes and one audience are required for each service" >&2; exit 2; }
jq -e '.kty == "EC" and .crv == "P-256" and (.kid | type == "string") and (has("d") | not)' "${GUARD_SERVICE_JWK_FILE:?set GUARD_SERVICE_JWK_FILE}" >/dev/null \
    || { echo "GUARD_SERVICE_JWK_FILE: a public EC P-256 JWK with a kid is required" >&2; exit 2; }

work="$(mktemp -d)"; chmod 700 "${work}"; trap 'rm -rf "${work}"' EXIT
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
kc_login
R="/${REALM}"
JWKS="$(jq -c '{keys: [. + {use: "sig", alg: "ES256"}]}' "${GUARD_SERVICE_JWK_FILE}")"

find_client() { must 200 GET "${R}/clients?clientId=$(jq -rn --arg c "$1" '$c|@uri')"; jq '.[0] // {}' "${work}/out" > "${work}/existing"; CID="$(jq -r '.id // empty' "${work}/existing")"; }
mapper() { # NAME TYPE CONFIG_JSON
    local id
    must 200 GET "${R}/clients/${CID}/protocol-mappers/models"
    id="$(jq -r --arg n "$1" '.[] | select(.name == $n) | .id' "${work}/out")"
    jq -n --arg n "$1" --arg t "$2" --argjson c "$3" --arg id "${id}" \
        '{name: $n, protocol: "openid-connect", protocolMapper: $t, config: $c} + (if $id == "" then {} else {id: $id} end)' > "${work}/b"
    if [ -n "${id}" ]; then must "200 204" PUT "${R}/clients/${CID}/protocol-mappers/models/${id}" "${work}/b"
    else must 201 POST "${R}/clients/${CID}/protocol-mappers/models" "${work}/b"; fi
}
fixed() { jq -cn --arg n "$1" --arg v "$2" --arg t "$3" '{"claim.name": $n, "claim.value": $v, "jsonType.label": $t, "access.token.claim": "true", "id.token.claim": "false", "userinfo.token.claim": "false"}'; }
# same_roles PATH WANTED_JSON: the realm roles at PATH become exactly the wanted ones
same_roles() {
    must 200 GET "${R}/roles"; jq --argjson w "$2" '[.[] | select(.name as $n | $w | index($n))]' "${work}/out" > "${work}/want"
    [ "$(jq length "${work}/want")" = "$(jq length <<<"$2")" ] || { echo "FAIL: the realm has not all of the roles $2 (setup-broker.sh creates them)" >&2; exit 1; }
    must 200 GET "$1"; jq --argjson w "$2" '[.[] | select(.name as $n | $w | index($n) | not)]' "${work}/out" > "${work}/b"
    [ "$(jq length "${work}/b")" = 0 ] || must 204 DELETE "$1" "${work}/b"
    must 204 POST "$1" "${work}/want"
}

echo "== services no longer registered"
must 200 GET "${R}/clients?max=1000"; cp "${work}/out" "${work}/all"
for x in $(jq -r --arg m "${MARK}" --slurpfile s "${SERVICES_FILE}" '.[] | select(.attributes[$m] == "managed" and .enabled and (.clientId as $c | $s[0] | has($c) | not)) | .id' "${work}/all"); do
    jq --arg i "$x" '.[] | select(.id == $i) | .enabled = false' "${work}/all" > "${work}/body"
    must "200 204" PUT "${R}/clients/${x}" "${work}/body"; echo "   disabled $(jq -r .clientId "${work}/body")"
done

while read -r s; do
    did="$(jq -r .key <<<"$s")"; roles="$(jq -c .value.allowed_roles <<<"$s")"
    echo "== ${did}: ${roles}"
    find_client "${did}"
    if [ -n "${CID}" ] && ! jq -e --arg m "${MARK}" '.attributes[$m] == "managed"' "${work}/existing" >/dev/null; then
        echo "FAIL: client ${did} exists and was not set up by this script" >&2; exit 1
    fi
    # disabled until its claims are in place
    jq --arg c "${did}" --arg m "${MARK}" --arg l "${LIFESPAN}" --arg k "${JWKS}" '. + {clientId: $c, enabled: false, protocol: "openid-connect",
        name: ("Service " + ($c | split(":") | last)), publicClient: false, clientAuthenticatorType: "client-jwt", serviceAccountsEnabled: true,
        standardFlowEnabled: false, implicitFlowEnabled: false, directAccessGrantsEnabled: false, fullScopeAllowed: false, redirectUris: [], webOrigins: [],
        attributes: ((.attributes // {}) + {($m): "managed", "use.jwks.string": "true", "jwks.string": $k, "use.jwks.url": "false",
            "token.endpoint.auth.signing.alg": "ES256", "access.token.lifespan": $l,
            "use.refresh.tokens": "false", "client_credentials.use_refresh_token": "false"})}' "${work}/existing" > "${work}/body"
    if [ -n "${CID}" ]; then must "200 204" PUT "${R}/clients/${CID}" "${work}/body"
    else must 201 POST "${R}/clients" "${work}/body"; find_client "${did}"; fi
    must 200 GET "${R}/clients/${CID}/optional-client-scopes"
    for x in $(jq -r '.[] | select(.name == "offline_access") | .id' "${work}/out"); do must 204 DELETE "${R}/clients/${CID}/optional-client-scopes/${x}"; done
    same_roles "${R}/clients/${CID}/scope-mappings/realm" "${roles}"
    must 200 GET "${R}/clients/${CID}/service-account-user"
    uid="$(jq -r .id "${work}/out")"
    same_roles "${R}/users/${uid}/role-mappings/realm" "${roles}"
    mapper org_did oidc-hardcoded-claim-mapper "$(fixed org_did "${did%%:services:*}" String)"
    mapper purpose oidc-hardcoded-claim-mapper "$(fixed purpose "$(jq -c '.value.purposes // []' <<<"$s")" JSON)"
    # Trino's user name: its policy reads who asks from it alone
    mapper lakehouse_user oidc-hardcoded-claim-mapper "$(fixed lakehouse_user "$(jq -r '.key + "|" + (.key | split(":services:")[0]) + "|" + (.value.allowed_roles | join(",")) + "|" + (.value.purposes | join(","))' <<<"$s")" String)"
    mapper roles oidc-usermodel-realm-role-mapper '{"claim.name": "roles", "jsonType.label": "String", "multivalued": "true", "access.token.claim": "true", "id.token.claim": "false"}'
    # exactly the audiences of the file
    must 200 GET "${R}/clients/${CID}/protocol-mappers/models"
    for x in $(jq -r --argjson a "$(jq -c .value.audiences <<<"$s")" '.[] | select(.protocolMapper == "oidc-audience-mapper" and (.config["included.custom.audience"] as $v | $a | index($v) | not)) | .id' "${work}/out"); do
        must 204 DELETE "${R}/clients/${CID}/protocol-mappers/models/${x}"; done
    for a in $(jq -r '.value.audiences[]' <<<"$s"); do
        mapper "audience ${a}" oidc-audience-mapper "$(jq -cn --arg a "$a" '{"included.custom.audience": $a, "access.token.claim": "true", "id.token.claim": "false"}')"; done
    find_client "${did}"; jq '.enabled = true' "${work}/existing" > "${work}/body"
    must "200 204" PUT "${R}/clients/${CID}" "${work}/body"
done < <(jq -c 'to_entries[]' "${SERVICES_FILE}")

echo "done. Issuer of the services' tokens: ${KC_URL}/realms/${REALM}"
