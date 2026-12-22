#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Sets up a Keycloak realm to issue the web applications' tokens with the guard
# as its identity provider (the wallet login): Keycloak mode, see
# services/guard/docs/keycloak-broker.md. Idempotent: run it again after a
# change; it creates what is missing and repairs or updates what exists.
#
# One run per application (APP_*). The services' accounts: setup-services.sh.
#
# The realm is for wallet logins only (default facis-wallet): every login of
# every client in it goes to the guard, and nobody in it can have a password.
# It refuses a realm where a user has a password (a realm shared with password
# logins: use another one).
#
# What it sets up in the realm:
#   - wallet logins only: the realm's browser flow is the identity provider
#     redirector (no password form, no reuse of a Keycloak session), the
#     password grant is denied, registration, password reset and "remember me"
#     are off, the "update password", "update profile", "verify profile" and
#     "update e-mail" actions are disabled, and the default roles give no
#     account management (no password, no profile change) and no offline token;
#   - the user profile: the username is the holder DID (Keycloak's username
#     rule, which refuses ":", replaced by one for DIDs), e-mail, first and last
#     name optional (a credential without them never brings up a profile form),
#     e-mails not unique, and the attributes org_did, purpose and holder_did,
#     visible and editable by administrators only;
#   - the identity provider "facis-guard" (OpenID Connect, confidential client of
#     the guard, PKCE, signature checked against the guard's JWKS, sync mode
#     FORCE: every login rewrites the imported claims and roles). No prompt
#     parameter: the guard decides whether the wallet is asked again (always,
#     unless its remembered login is on: single sign-on, each login checked
#     again against the status list and the login policy);
#   - its mappers: the username from the holder DID (sub); org_did, purpose and
#     the holder DID into user attributes; one mapper per FAP role, from the
#     credential's roles claim to the realm role of the same name (granted when
#     the claim has it, removed when it no longer does);
#   - a first login flow that only creates a new user: no account is ever linked
#     on an e-mail address or a username;
#   - which roles and organisations may log in to the application
#     (APP_ALLOWED_ROLES, APP_ALLOWED_ORGS): a flow that
#     runs after every wallet login, since the guard only sees Keycloak as its
#     client. Needed where the application itself gives everybody who is let in
#     the same rights (NiFi);
#   - the application's client (public, or confidential with
#     APP_CLIENT_SECRET_FILE; PKCE): roles (the five FAP roles only),
#     org_did, purpose and holder_did at the top level of its tokens, its API
#     audience, 5-minute tokens, no refresh or offline token;
#   - the five FAP realm roles.
#
# Usage: services/guard/keycloak/setup-broker.sh
# Settings (environment):
#   KC_URL                     Keycloak base URL, e.g. https://keycloak.example.org
#   KC_REALM                   realm (default facis-wallet): for wallet logins only
#   CREATE_REALM=1             create the realm when it doesn't exist
#   Admin access, one of:
#     KC_ADMIN_USER + KC_ADMIN_PASSWORD_FILE         (admin-cli, password grant)
#     KC_ADMIN_CLIENT_ID + KC_ADMIN_CLIENT_SECRET_FILE (client credentials; the
#                                service account needs realm-management manage-realm,
#                                manage-clients, manage-identity-providers, manage-users)
#   KC_ADMIN_REALM             realm of that admin (default master)
#   GUARD_ISSUER               the guard's issuer, exactly as in its tokens,
#                              e.g. https://login.example.org/ (trailing slash)
#   GUARD_BACKCHANNEL_URL      base URL Keycloak itself uses for the guard's token
#                              endpoint and JWKS (default GUARD_ISSUER), e.g. an
#                              in-cluster address (the guard chart's
#                              networkPolicy.publicFrom must then admit Keycloak)
#   GUARD_CLIENT_ID            the guard's client for Keycloak (default facis-keycloak-broker)
#   GUARD_CLIENT_SECRET_FILE   file holding its secret (the guard chart's
#                              existingSecrets.clients, key = client id)
#   GUARD_CLIENT_AUTH          client_secret_basic (default) or client_secret_post,
#                              as registered at the guard
#   IDP_ALIAS                  identity provider alias (default facis-guard)
#   APP_CLIENT_ID              the application's client (default facis-ai-insight-ui)
#   APP_REDIRECT_URIS          comma-separated redirect URIs (required)
#   APP_WEB_ORIGINS            comma-separated origins allowed to call the token
#                              endpoint from a browser (default: those of the redirect URIs)
#   APP_POST_LOGOUT_URIS       comma-separated (default: the redirect URIs)
#   APP_AUDIENCE               comma-separated API audiences added to the access token
#                              (default facis-ai-insight; empty string: none)
#   APP_CLIENT_SECRET_FILE     makes the client confidential, with the secret in this file
#   APP_PUBLIC=1               turns a client that has a secret into a public one (refused
#                              otherwise)
#   APP_ALLOWED_ROLES          comma-separated: only these roles may log in to this
#                              application; "any": every role the guard lets through (the
#                              default for a new application). A rule that is set is only
#                              removed by "any", never by leaving the variable out
#   APP_ALLOWED_ORGS           comma-separated organisation DIDs: only their people may log
#                              in; "any" as above: every organisation the guard trusts. Set
#                              it for an application that belongs to one participant
#   APP_PKCE=off               for an application that sends no PKCE challenge (Trino); only
#                              with APP_CLIENT_SECRET_FILE
#   ADOPT_CLIENT=1             take over an existing client of that id that this
#                              script did not create (refused otherwise)
#   TOKEN_LIFESPAN_SECONDS     the client's access token and session lifespan
#                              (default 300: a revoked credential stops working
#                              within 5 minutes)
# Needs: curl, jq.
set -euo pipefail

KC_URL="${KC_URL:?set KC_URL to the Keycloak base URL}"
KC_URL="${KC_URL%/}"
REALM="${KC_REALM:-facis-wallet}"
ADMIN_REALM="${KC_ADMIN_REALM:-master}"
GUARD_ISSUER="${GUARD_ISSUER:?set GUARD_ISSUER to the guard issuer, as in its tokens}"
BACK="${GUARD_BACKCHANNEL_URL:-${GUARD_ISSUER}}"
BACK="${BACK%/}/"
GUARD_CLIENT_ID="${GUARD_CLIENT_ID:-facis-keycloak-broker}"
GUARD_CLIENT_AUTH="${GUARD_CLIENT_AUTH:-client_secret_basic}"
ALIAS="${IDP_ALIAS:-facis-guard}"
APP="${APP_CLIENT_ID:-facis-ai-insight-ui}"
AUDIENCE="${APP_AUDIENCE-facis-ai-insight}"
APP_ALLOWED_ROLES="${APP_ALLOWED_ROLES:-}"; APP_ALLOWED_ORGS="${APP_ALLOWED_ORGS:-}"
LIFESPAN="${TOKEN_LIFESPAN_SECONDS:-300}"
ROLES=(administrator data_engineer data_scientist data_analyst operator)
MARK="facis.setup-broker"      # client attribute: this script manages the client

for t in curl jq; do command -v "$t" >/dev/null || { echo "missing: $t" >&2; exit 2; }; done
[ -z "${APP_WALLET_ONLY:-}" ] || { echo "APP_WALLET_ONLY is gone: every login of the realm goes to the wallet (a realm for wallet logins only)" >&2; exit 2; }
[ -n "${APP_REDIRECT_URIS:-}" ] || { echo "set APP_REDIRECT_URIS (comma-separated)" >&2; exit 2; }
[ -r "${GUARD_CLIENT_SECRET_FILE:-}" ] || { echo "set GUARD_CLIENT_SECRET_FILE to a readable file holding the guard client secret" >&2; exit 2; }
case "${GUARD_CLIENT_AUTH}" in client_secret_basic|client_secret_post) ;; *) echo "GUARD_CLIENT_AUTH must be client_secret_basic or client_secret_post" >&2; exit 2 ;; esac
[[ "${LIFESPAN}" =~ ^[0-9]+$ ]] && [ "${LIFESPAN}" -ge 60 ] || { echo "TOKEN_LIFESPAN_SECONDS must be an integer of at least 60" >&2; exit 2; }
[ -z "${APP_CLIENT_SECRET_FILE:-}" ] || { [ -r "${APP_CLIENT_SECRET_FILE}" ] && grep -q '[^[:space:]]' "${APP_CLIENT_SECRET_FILE}"; } || { echo "APP_CLIENT_SECRET_FILE is not readable, or empty" >&2; exit 2; }
[ "${APP_PKCE:-on}" = on ] || { [ "${APP_PKCE}" = off ] && [ -n "${APP_CLIENT_SECRET_FILE:-}" ]; } || { echo "APP_PKCE: on, or off with APP_CLIENT_SECRET_FILE" >&2; exit 2; }
[ "${APP_ALLOWED_ROLES}" = any ] || for x in ${APP_ALLOWED_ROLES//,/ }; do [[ " ${ROLES[*]} " == *" ${x} "* ]] || { echo "APP_ALLOWED_ROLES: ${x} is not a FAP role" >&2; exit 2; }; done
[ "${APP_ALLOWED_ORGS}" = any ] || for x in ${APP_ALLOWED_ORGS//,/ }; do [[ "${x}" =~ ^did:web:[A-Za-z0-9._:%-]+$ ]] || { echo "APP_ALLOWED_ORGS: ${x} is not a did:web" >&2; exit 2; }; done
[[ "${ALIAS}" =~ ^[a-z0-9-]+$ ]] || { echo "IDP_ALIAS: lower-case letters, digits and dashes only" >&2; exit 2; }
[[ "${REALM}" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "KC_REALM: letters, digits, dashes and underscores only" >&2; exit 2; }

work="$(mktemp -d)"; chmod 700 "${work}"; trap 'rm -rf "${work}"' EXIT
csv() { jq -Rc 'split(",") | map(gsub("^\\s+|\\s+$"; "")) | map(select(length > 0))' <<<"$1"; }
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"   # oneline, kc_login, kc, must
kc_login
R="/${REALM}"

echo "== realm ${REALM} on ${KC_URL}"
code="$(kc GET "${R}")"
if [ "${code}" = 404 ]; then
    [ "${CREATE_REALM:-0}" = 1 ] || { echo "realm ${REALM} does not exist (CREATE_REALM=1 creates it)" >&2; exit 1; }
    jq -n --arg r "${REALM}" '{realm: $r, enabled: true}' > "${work}/b"
    curl -s --max-time 30 -o "${work}/out" -w '%{http_code}' -X POST -H @"${work}/auth" -H 'content-type: application/json' \
        --data @"${work}/b" "${KC_URL}/admin/realms" | grep -q 201 || { echo "FAIL: realm creation: $(head -c 300 "${work}/out")" >&2; exit 1; }
    echo "   realm created"
elif [ "${code}" != 200 ]; then
    echo "FAIL: GET realm answered HTTP ${code} (admin rights on ${REALM}?)" >&2; exit 1
fi

echo "== before any change: the application's client, other identity providers"
find_app() {   # -> ${work}/existing, CID
    must 200 GET "${R}/clients?clientId=$(jq -rn --arg c "${APP}" '$c|@uri')"
    jq '.[0] // {}' "${work}/out" > "${work}/existing"
    CID="$(jq -r '.id // empty' "${work}/existing")"
}
find_app
if [ -n "${CID}" ] && ! jq -e --arg m "${MARK}" '.attributes[$m] == "managed"' "${work}/existing" >/dev/null; then
    [ "${ADOPT_CLIENT:-0}" = 1 ] || { echo "FAIL: client ${APP} exists in ${REALM} and was not set up by this script: ADOPT_CLIENT=1 takes it over (its redirect URIs, origins and login settings are replaced)" >&2; exit 1; }
fi
if [ -n "${CID}" ] && [ -z "${APP_CLIENT_SECRET_FILE:-}" ] && [ "${APP_PUBLIC:-0}" != 1 ] && jq -e '.publicClient == false' "${work}/existing" >/dev/null; then
    echo "FAIL: client ${APP} has a secret: give it (APP_CLIENT_SECRET_FILE), or APP_PUBLIC=1 to make the client public" >&2; exit 1
fi
# the rules below run after a login at this identity provider: another one would go round them
must 200 GET "${R}/identity-provider/instances"
others="$(jq -r --arg a "${ALIAS}" '[.[] | select(.alias != $a and .enabled) | .alias] | join(", ")' "${work}/out")"
[ -z "${others}" ] || { echo "FAIL: realm ${REALM} has other identity providers enabled (${others}): the rules per application would not apply to their logins" >&2; exit 1; }

echo "== no user with a password (a realm for wallet logins only)"
first=0
while :; do
    must 200 GET "${R}/users?briefRepresentation=true&first=${first}&max=200"
    ids="$(jq -r '.[].id' "${work}/out")"
    [ -n "${ids}" ] || break
    for id in ${ids}; do
        must 200 GET "${R}/users/${id}/credentials"
        if jq -e 'any(.[]; .type == "password")' "${work}/out" >/dev/null; then
            must 200 GET "${R}/users/${id}"
            echo "FAIL: user $(jq -r .username "${work}/out") of realm ${REALM} has a password. Wallet logins need a realm of their own" \
                 "(KC_REALM, default facis-wallet): a password would let a person in without the wallet." >&2
            exit 1
        fi
    done
    first=$((first + 200))
done

echo "== realm roles"
for r in "${ROLES[@]}"; do
    code="$(kc GET "${R}/roles/${r}")"
    if [ "${code}" = 404 ]; then
        jq -n --arg r "${r}" '{name: $r, description: "FAP IoT & AI role, from the role credential (wallet login)"}' > "${work}/b"
        must 201 POST "${R}/roles" "${work}/b"
        echo "   created ${r}"
    elif [ "${code}" != 200 ]; then
        echo "FAIL: GET role ${r} answered HTTP ${code}" >&2; exit 1
    fi
done

# flow ALIAS PROVIDER [CONFIG_JSON] -> makes the top-level flow hold exactly one
# REQUIRED execution of PROVIDER (with CONFIG when given): created when missing,
# repaired when it differs; prints the flow id
flow() {
    local alias="$1" provider="$2" config="${3:-}" enc id ex
    enc="$(jq -rn --arg a "${alias}" '$a|@uri')"
    must 200 GET "${R}/authentication/flows"
    id="$(jq -r --arg a "${alias}" '.[] | select(.alias == $a) | .id' "${work}/out")"
    if [ -z "${id}" ]; then
        jq -n --arg a "${alias}" '{alias: $a, providerId: "basic-flow", topLevel: true, builtIn: false,
            description: "Wallet logins only (setup-broker.sh)"}' > "${work}/b"
        must 201 POST "${R}/authentication/flows" "${work}/b"
        must 200 GET "${R}/authentication/flows"
        id="$(jq -r --arg a "${alias}" '.[] | select(.alias == $a) | .id' "${work}/out")"
        echo "   flow created: ${alias}" >&2
    fi
    # other executions out, the one wanted in. Top level only: deleting a sub-flow
    # deletes its children, which would then answer 404
    must 200 GET "${R}/authentication/flows/${enc}/executions"
    for x in $(jq -r --arg p "${provider}" '.[] | select(.level == 0 and .providerId != $p) | .id' "${work}/out"); do
        must 204 DELETE "${R}/authentication/executions/${x}"
        echo "   flow ${alias}: removed an execution" >&2
    done
    must 200 GET "${R}/authentication/flows/${enc}/executions"
    if ! jq -e --arg p "${provider}" 'any(.[]; .level == 0 and .providerId == $p)' "${work}/out" >/dev/null; then
        jq -n --arg p "${provider}" '{provider: $p}' > "${work}/b"
        must 201 POST "${R}/authentication/flows/${enc}/executions/execution" "${work}/b"
        must 200 GET "${R}/authentication/flows/${enc}/executions"
    fi
    jq --arg p "${provider}" '[.[] | select(.level == 0 and .providerId == $p)][0]' "${work}/out" > "${work}/ex"
    ex="$(jq -r .id "${work}/ex")"
    if [ "$(jq -r .requirement "${work}/ex")" != REQUIRED ]; then
        jq '.requirement = "REQUIRED"' "${work}/ex" > "${work}/b"
        must "202 204" PUT "${R}/authentication/flows/${enc}/executions" "${work}/b"
    fi
    if [ -n "${config}" ]; then
        local cid; cid="$(jq -r '.authenticationConfig // empty' "${work}/ex")"
        printf '%s' "${config}" > "${work}/b"
        if [ -z "${cid}" ]; then
            must 201 POST "${R}/authentication/executions/${ex}/config" "${work}/b"
        else
            jq --arg i "${cid}" '. + {id: $i}' "${work}/b" > "${work}/b2"
            must "200 204" PUT "${R}/authentication/config/${cid}" "${work}/b2"
        fi
    fi
    printf '%s' "${id}"
}

echo "== flows: wallet only, no password grant, first login creates a user"
FIRST_LOGIN="${ALIAS} first login"
BROWSER="${ALIAS} wallet only"
NO_GRANT="${ALIAS} no password grant"
flow "${FIRST_LOGIN}" idp-create-user-if-unique >/dev/null
flow "${BROWSER}" identity-provider-redirector \
    "$(jq -cn --arg a "${ALIAS}" '{alias: ($a + "-redirect"), config: {defaultProvider: $a}}')" >/dev/null
flow "${NO_GRANT}" deny-access-authenticator >/dev/null

# --- roles per application, after every wallet login -------------------------------
# One flow for the realm: "allow", then per restricted application a conditional
# sub-flow: (client has the scope facis-app-<client>) and (none of the allowed roles)
# -> refused. A login can ask for another identity provider or another flow by
# parameter; this one runs whatever it asks.
APP_ROLES="${ALIAS} application roles"
APP_SCOPE="facis-app-${APP}"
APP_RULE="${ALIAS} roles of ${APP}"
enc() { jq -rn --arg a "$1" '$a|@uri'; }
executions() { must 200 GET "${R}/authentication/flows/$(enc "$1")/executions"; }
# add_execution FLOW PROVIDER REQUIREMENT [CONFIG_JSON]
add_execution() {
    local id
    executions "$1"; jq '[.[].id]' "${work}/out" > "${work}/before"
    jq -n --arg p "$2" '{provider: $p}' > "${work}/b"
    must 201 POST "${R}/authentication/flows/$(enc "$1")/executions/execution" "${work}/b"
    executions "$1"
    jq --slurpfile b "${work}/before" --arg q "$3" '[.[] | select(.id as $i | $b[0] | index($i) | not)][0] | .requirement = $q' "${work}/out" > "${work}/ex"
    id="$(jq -r .id "${work}/ex")"
    must "202 204" PUT "${R}/authentication/flows/$(enc "$1")/executions" "${work}/ex"
    [ -z "${4:-}" ] || { printf '%s' "$4" > "${work}/b"; must 201 POST "${R}/authentication/executions/${id}/config" "${work}/b"; }
}
# client_enabled true|false: nobody logs in to the application while its rule changes
client_enabled() {
    must 200 GET "${R}/clients?clientId=$(enc "${APP}")"
    jq --argjson e "$1" '.[0] // empty | .enabled = $e' "${work}/out" > "${work}/b"
    [ ! -s "${work}/b" ] || must "200 204" PUT "${R}/clients/$(jq -r .id "${work}/b")" "${work}/b"
}
echo "== who may log in to ${APP}: roles ${APP_ALLOWED_ROLES:-any the guard lets through}; organisations ${APP_ALLOWED_ORGS:-any the guard trusts}"
must 200 GET "${R}/authentication/flows"
if ! jq -e --arg a "${APP_ROLES}" 'any(.[]; .alias == $a)' "${work}/out" >/dev/null; then
    jq -n --arg a "${APP_ROLES}" '{alias: $a, providerId: "basic-flow", topLevel: true, builtIn: false,
        description: "Which roles may log in to which application (setup-broker.sh)"}' > "${work}/b"
    must 201 POST "${R}/authentication/flows" "${work}/b"
fi
executions "${APP_ROLES}"
jq -e 'any(.[]; .level == 0 and .providerId == "allow-access-authenticator")' "${work}/out" >/dev/null \
    || add_execution "${APP_ROLES}" allow-access-authenticator REQUIRED
must 200 GET "${R}/client-scopes"
SCOPE_ID="$(jq -r --arg n "${APP_SCOPE}" '.[] | select(.name == $n) | .id' "${work}/out")"
if [ -z "${SCOPE_ID}" ]; then
    jq -n --arg n "${APP_SCOPE}" '{name: $n, protocol: "openid-connect", description: "Marks the application for its role rule; adds nothing to tokens",
        attributes: {"include.in.token.scope": "false", "display.on.consent.screen": "false"}}' > "${work}/b"
    must 201 POST "${R}/client-scopes" "${work}/b"
    must 200 GET "${R}/client-scopes"
    SCOPE_ID="$(jq -r --arg n "${APP_SCOPE}" '.[] | select(.name == $n) | .id' "${work}/out")"
fi
# A rule is a list of lines "provider requirement config"; it is rebuilt only when it
# differs from the wanted one. All conditions hold -> the login is refused.
rule_now() { # ALIAS
    executions "${APP_ROLES}"
    jq -e --arg a "$1" 'any(.[]; .displayName == $a and .requirement == "CONDITIONAL")' "${work}/out" >/dev/null || return 0
    executions "$1"
    local x q c; jq -r '.[] | [.providerId, .requirement, (.authenticationConfig // "-")] | @tsv' "${work}/out" > "${work}/rule"
    while IFS=$'\t' read -r x q c; do
        if [ "${c}" = - ]; then echo "${x} ${q}"; else must 200 GET "${R}/authentication/config/${c}"; echo "${x} ${q} $(jq -cS .config "${work}/out")"; fi
    done < "${work}/rule"
}
# rule_want LIST CONDITION CONFIG_FILTER MESSAGE: refuse when no value of the list matches
rule_want() {
    [ -n "$1" ] && [ "$1" != any ] || return 0
    local x
    echo "conditional-client-scope REQUIRED $(jq -cnS --arg s "${APP_SCOPE}" '{client_scope: $s, negate: "false"}')"
    for x in ${1//,/ }; do echo "$2 REQUIRED $(jq -cnS --arg v "${x}" "$3")"; done
    echo "deny-access-authenticator REQUIRED $(jq -cnS --arg m "$4" '{denyErrorMessage: $m}')"
}
set_rule() { # ALIAS WANTED VARIABLE
    local old n=0 x q c now
    # assigned on its own line: a failed admin call inside rule_now then ends the script
    now="$(rule_now "$1")"
    if [ -z "${!3}" ] && [ -n "${now}" ]; then
        echo "FAIL: \"$1\" is set and $3 is not given: give the list, or $3=any to open the application" >&2; exit 1
    fi
    [ "${now}" != "$2" ] || return 0
    client_enabled false
    executions "${APP_ROLES}"
    old="$(jq -r --arg a "$1" '.[] | select(.displayName == $a) | .id' "${work}/out")"
    [ -z "${old}" ] || must 204 DELETE "${R}/authentication/executions/${old}"
    if [ -n "$2" ]; then
        jq -n --arg a "$1" '{alias: $a, type: "basic-flow", provider: "", description: "Who is refused (setup-broker.sh)"}' > "${work}/b"
        must 201 POST "${R}/authentication/flows/$(enc "${APP_ROLES}")/executions/flow" "${work}/b"
        printf '%s\n' "$2" > "${work}/lines"
        while read -r x q c <&3; do
            n=$((n + 1))
            add_execution "$1" "${x}" "${q}" "$(jq -n --arg a "$1 ${n}" --argjson c "${c}" '{alias: $a, config: $c}')"
        done 3< "${work}/lines"
        executions "${APP_ROLES}"
        jq --arg a "$1" '.[] | select(.displayName == $a) | .requirement = "CONDITIONAL"' "${work}/out" > "${work}/ex"
        must "202 204" PUT "${R}/authentication/flows/$(enc "${APP_ROLES}")/executions" "${work}/ex"
    fi
    # the application's client stays disabled if the rule is not exactly the wanted one
    now="$(rule_now "$1")"
    [ "${now}" = "$2" ] || { echo "FAIL: \"$1\" is not as wanted; the client ${APP} stays disabled" >&2; exit 1; }
    echo "   set: $1"
}
set_rule "${APP_RULE}" "$(rule_want "${APP_ALLOWED_ROLES:-}" conditional-user-role \
    '{condUserRole: $v, negate: "true"}' "Your role does not give access to this application.")" APP_ALLOWED_ROLES
set_rule "${ALIAS} organisations of ${APP}" "$(rule_want "${APP_ALLOWED_ORGS:-}" conditional-user-attribute \
    '{attribute_name: "org_did", attribute_expected_value: $v, not: "true", regex: "false", include_group_attributes: "false"}' \
    "Your organisation does not have access to this application.")" APP_ALLOWED_ORGS

echo "== identity provider ${ALIAS} -> ${GUARD_ISSUER}"
oneline "${GUARD_CLIENT_SECRET_FILE}" > "${work}/gs"
jq -n --arg alias "${ALIAS}" --arg iss "${GUARD_ISSUER}" --arg back "${BACK}" --arg cid "${GUARD_CLIENT_ID}" \
      --rawfile sec "${work}/gs" --arg auth "${GUARD_CLIENT_AUTH}" --arg first "${FIRST_LOGIN}" --arg post "${APP_ROLES}" '{
    alias: $alias, displayName: "Wallet login", providerId: "oidc", enabled: true,
    trustEmail: false, storeToken: false, addReadTokenRoleOnCreate: false, linkOnly: false,
    hideOnLogin: false, firstBrokerLoginFlowAlias: $first, postBrokerLoginFlowAlias: $post,
    config: {
        issuer: $iss,
        authorizationUrl: ($iss + "oauth2/auth"),
        tokenUrl: ($back + "oauth2/token"),
        jwksUrl: ($back + ".well-known/jwks.json"),
        useJwksUrl: "true", validateSignature: "true",
        disableUserInfo: "true",
        clientId: $cid, clientSecret: $sec,
        clientAuthMethod: $auth,
        defaultScope: "openid",
        pkceEnabled: "true", pkceMethod: "S256",
        syncMode: "FORCE",
        backchannelSupported: "false",
        guiOrder: "0"
    }}' > "${work}/b"
rm -f "${work}/gs"
if [ "$(kc GET "${R}/identity-provider/instances/${ALIAS}")" = 200 ]; then
    must "200 204" PUT "${R}/identity-provider/instances/${ALIAS}" "${work}/b"
else
    must 201 POST "${R}/identity-provider/instances" "${work}/b"
fi
rm -f "${work}/b"

echo "== realm: wallet logins only"
jq -n --arg browser "${BROWSER}" --arg grant "${NO_GRANT}" '{
    browserFlow: $browser, directGrantFlow: $grant,
    registrationAllowed: false, resetPasswordAllowed: false, rememberMe: false,
    editUsernameAllowed: false, loginWithEmailAllowed: false, duplicateEmailsAllowed: true,
    registrationEmailAsUsername: false
}' > "${work}/b"
must "200 204" PUT "${R}" "${work}/b"
for a in UPDATE_PASSWORD UPDATE_PROFILE VERIFY_PROFILE UPDATE_EMAIL; do
    code="$(kc GET "${R}/authentication/required-actions/${a}")"
    [ "${code}" = 404 ] && continue
    [ "${code}" = 200 ] || { echo "FAIL: GET required action ${a} answered HTTP ${code}" >&2; exit 1; }
    if jq -e '.enabled or .defaultAction' "${work}/out" >/dev/null; then
        jq '.enabled = false | .defaultAction = false' "${work}/out" > "${work}/b"
        must "200 204" PUT "${R}/authentication/required-actions/${a}" "${work}/b"
        echo "   required action ${a} disabled"
    fi
done
# default roles: no account management (password, profile), no offline token
must 200 GET "${R}"
default_role="$(jq -r '.defaultRole.name // empty' "${work}/out")"
if [ -n "${default_role}" ]; then
    must 200 GET "${R}/roles/$(jq -rn --arg r "${default_role}" '$r|@uri')/composites"
    jq '[.[] | select(.name == "manage-account" or .name == "manage-account-links" or .name == "offline_access" or .name == "uma_authorization")]' \
        "${work}/out" > "${work}/b"
    if [ "$(jq length "${work}/b")" != 0 ]; then
        must 204 DELETE "${R}/roles/$(jq -rn --arg r "${default_role}" '$r|@uri')/composites" "${work}/b"
        echo "   default roles: removed $(jq -r '[.[].name] | join(", ")' "${work}/b")"
    fi
fi

echo "== user profile: the username a DID; names and e-mail optional; org_did, purpose, holder_did (administrators only)"
must 200 GET "${R}/users/profile"
# the username is the holder DID: Keycloak's default username rule refuses ":",
# so it is replaced by one that admits the characters of a DID (in lower case) only
jq '(.attributes |= map(if .name == "email" or .name == "firstName" or .name == "lastName" then del(.required) else . end))
    | (.attributes |= map(if .name == "username" then
        .validations = ((.validations // {}) | del(."username-prohibited-characters")
            + {pattern: {pattern: "^did:[a-z0-9]+:[a-z0-9._:%-]+$", "error-message": "The username is the holder DID of the wallet login."}})
        else . end))
    | .attributes as $a
    | reduce (["org_did", false], ["purpose", true], ["holder_did", false], ["lakehouse_user", false]) as [$n, $multi] (.;
        if any($a[]; .name == $n) then .
        else .attributes += [{name: $n, displayName: $n, multivalued: $multi,
                              permissions: {view: ["admin"], edit: ["admin"]}}] end)' "${work}/out" > "${work}/b"
must "200 204" PUT "${R}/users/profile" "${work}/b"

echo "== identity provider mappers"
idp_mapper() { # NAME TYPE CONFIG_JSON
    local id
    must 200 GET "${R}/identity-provider/instances/${ALIAS}/mappers"
    id="$(jq -r --arg n "$1" '.[] | select(.name == $n) | .id' "${work}/out")"
    jq -n --arg n "$1" --arg t "$2" --arg a "${ALIAS}" --argjson c "$3" --arg id "${id}" \
        '{name: $n, identityProviderAlias: $a, identityProviderMapper: $t, config: ({syncMode: "FORCE"} + $c)}
         + (if $id == "" then {} else {id: $id} end)' > "${work}/b"
    if [ -n "${id}" ]; then must "200 204" PUT "${R}/identity-provider/instances/${ALIAS}/mappers/${id}" "${work}/b"
    else must 201 POST "${R}/identity-provider/instances/${ALIAS}/mappers" "${work}/b"; fi
}
# the username is the holder DID: one Keycloak user per wallet key, whatever the e-mail
idp_mapper username oidc-username-idp-mapper '{"template": "${CLAIM.sub}", "syncMode": "IMPORT"}'
idp_mapper org_did oidc-user-attribute-idp-mapper '{"claim": "org_did", "user.attribute": "org_did"}'
idp_mapper purpose oidc-user-attribute-idp-mapper '{"claim": "purpose", "user.attribute": "purpose"}'
idp_mapper holder_did oidc-user-attribute-idp-mapper '{"claim": "sub", "user.attribute": "holder_did"}'
idp_mapper lakehouse_user oidc-user-attribute-idp-mapper '{"claim": "lakehouse_user", "user.attribute": "lakehouse_user"}'
for r in "${ROLES[@]}"; do
    idp_mapper "role ${r}" oidc-role-idp-mapper "$(jq -cn --arg r "${r}" '{"claim": "roles", "claim.value": $r, "role": $r}')"
done

echo "== client ${APP}"
redirects="$(csv "${APP_REDIRECT_URIS}")"
origins="$(csv "${APP_WEB_ORIGINS:-}")"
[ "${origins}" != '[]' ] || origins="$(jq -c '[.[] | capture("^(?<o>[a-z]+://[^/]+)").o] | unique' <<<"${redirects}")"
logout="$(csv "${APP_POST_LOGOUT_URIS:-${APP_REDIRECT_URIS}}")"
find_app
: > "${work}/cs"; chmod 600 "${work}/cs"
[ -z "${APP_CLIENT_SECRET_FILE:-}" ] || oneline "${APP_CLIENT_SECRET_FILE}" > "${work}/cs"
# The rule only applies to a client that carries its mark (the scope below). So a client
# without it is written disabled, and the last step of this script enables it.
marked=false
if [ -n "${CID}" ]; then
    must 200 GET "${R}/clients/${CID}/default-client-scopes"
    marked="$(jq --arg i "${SCOPE_ID}" 'any(.[]; .id == $i)' "${work}/out")"
fi
# this script's settings over the existing client's: what it doesn't set is kept
jq --argjson marked "${marked}" --arg pkce "${APP_PKCE:-on}" --arg c "${APP}" --argjson ru "${redirects}" --argjson wo "${origins}" --argjson lo "${logout}" \
      --arg life "${LIFESPAN}" --arg mark "${MARK}" --rawfile cs "${work}/cs" '. + {
    clientId: $c, name: (.name // $c), enabled: (.enabled == true and $marked), protocol: "openid-connect",
    publicClient: ($cs == ""), standardFlowEnabled: true, directAccessGrantsEnabled: false,
    implicitFlowEnabled: false, serviceAccountsEnabled: false, frontchannelLogout: true,
    fullScopeAllowed: false,
    redirectUris: $ru, webOrigins: $wo,
    attributes: ((.attributes // {}) + {
        ($mark): "managed",
        "pkce.code.challenge.method": (if $pkce == "off" then "" else "S256" end),
        "post.logout.redirect.uris": ($lo | join("##")),
        "access.token.lifespan": $life,
        "client.session.idle.timeout": $life,
        "client.session.max.lifespan": $life,
        "use.refresh.tokens": "false",
        "client_credentials.use_refresh_token": "false"
    }),
    authenticationFlowBindingOverrides: {browser: ""}
} + (if $cs == "" then {} else {clientAuthenticatorType: "client-secret", secret: $cs} end)' "${work}/existing" > "${work}/b"
if [ -n "${CID}" ]; then
    must "200 204" PUT "${R}/clients/${CID}" "${work}/b"
else
    jq 'del(.authenticationFlowBindingOverrides)' "${work}/b" > "${work}/b2"
    must 201 POST "${R}/clients" "${work}/b2"
    must 200 GET "${R}/clients?clientId=$(jq -rn --arg c "${APP}" '$c|@uri')"
    CID="$(jq -r '.[0].id' "${work}/out")"
fi
rm -f "${work}/cs" "${work}/b2"
must "200 204" PUT "${R}/clients/${CID}/default-client-scopes/${SCOPE_ID}"   # the mark of its role rule
# no offline token: it would outlive a revoked credential
must 200 GET "${R}/clients/${CID}/optional-client-scopes"
off="$(jq -r '.[] | select(.name == "offline_access") | .id' "${work}/out")"
[ -z "${off}" ] || must 204 DELETE "${R}/clients/${CID}/optional-client-scopes/${off}"
# the client's role scope: the five FAP roles, none of Keycloak's defaults
must 200 GET "${R}/roles"
jq --argjson want "$(printf '%s\n' "${ROLES[@]}" | jq -Rsc 'split("\n") | map(select(length > 0))')" \
    '[.[] | select(.name as $n | $want | index($n))]' "${work}/out" > "${work}/b"
must 204 POST "${R}/clients/${CID}/scope-mappings/realm" "${work}/b"
must 200 GET "${R}/clients/${CID}/scope-mappings/realm"
jq --argjson want "$(printf '%s\n' "${ROLES[@]}" | jq -Rsc 'split("\n") | map(select(length > 0))')" \
    '[.[] | select(.name as $n | $want | index($n) | not)]' "${work}/out" > "${work}/b"
[ "$(jq length "${work}/b")" = 0 ] || must 204 DELETE "${R}/clients/${CID}/scope-mappings/realm" "${work}/b"

echo "== client mappers: roles, org_did, purpose, holder_did at the top level; audience ${AUDIENCE:-none}"
client_mapper() { # NAME TYPE CONFIG_JSON
    local id
    must 200 GET "${R}/clients/${CID}/protocol-mappers/models"
    id="$(jq -r --arg n "$1" '.[] | select(.name == $n) | .id' "${work}/out")"
    jq -n --arg n "$1" --arg t "$2" --argjson c "$3" --arg id "${id}" \
        '{name: $n, protocol: "openid-connect", protocolMapper: $t, config: $c} + (if $id == "" then {} else {id: $id} end)' > "${work}/b"
    if [ -n "${id}" ]; then must "200 204" PUT "${R}/clients/${CID}/protocol-mappers/models/${id}" "${work}/b"
    else must 201 POST "${R}/clients/${CID}/protocol-mappers/models" "${work}/b"; fi
}
claim() { # attribute multivalued
    jq -cn --arg a "$1" --arg m "$2" '{"user.attribute": $a, "claim.name": $a, "jsonType.label": "String", "multivalued": $m,
        "id.token.claim": "true", "access.token.claim": "true", "userinfo.token.claim": "true", "introspection.token.claim": "true"}'
}
# exactly the audiences asked for
must 200 GET "${R}/clients/${CID}/protocol-mappers/models"
# (the list goes through a file: a jq error then ends the script instead of deleting nothing)
jq -r --arg a ",${AUDIENCE// /}," '.[] | select(.protocolMapper == "oidc-audience-mapper"
    and ((("," + (.config["included.custom.audience"] // "") + ",") as $v | $a | contains($v)) | not)) | .id' "${work}/out" > "${work}/stale"
while read -r x; do must 204 DELETE "${R}/clients/${CID}/protocol-mappers/models/${x}"; done < "${work}/stale"
for a in ${AUDIENCE//,/ }; do client_mapper "audience ${a}" oidc-audience-mapper "$(jq -cn --arg a "${a}" '{"included.custom.audience": $a,
    "access.token.claim": "true", "id.token.claim": "false", "introspection.token.claim": "true"}')"; done
client_mapper org_did oidc-usermodel-attribute-mapper "$(claim org_did false)"
client_mapper purpose oidc-usermodel-attribute-mapper "$(claim purpose true)"
client_mapper holder_did oidc-usermodel-attribute-mapper "$(claim holder_did false)"
client_mapper lakehouse_user oidc-usermodel-attribute-mapper "$(claim lakehouse_user false)"
client_mapper roles oidc-usermodel-realm-role-mapper '{"claim.name": "roles", "jsonType.label": "String", "multivalued": "true",
    "id.token.claim": "true", "access.token.claim": "true", "userinfo.token.claim": "true", "introspection.token.claim": "true"}'

client_enabled true

echo
echo "done. The applications use the realm as their token issuer:"
echo "   issuer   ${KC_URL}/realms/${REALM}"
echo "   JWKS     ${KC_URL}/realms/${REALM}/protocol/openid-connect/certs"
echo "   client   ${APP} (PKCE), audience ${AUDIENCE:-none}, roles claim: roles"
echo "The guard must list ${GUARD_CLIENT_ID} among its clients (confidential, redirect URI"
echo "   ${KC_URL}/realms/${REALM}/broker/${ALIAS}/endpoint) and in its login policy data."
