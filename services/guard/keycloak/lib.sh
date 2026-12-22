# SPDX-License-Identifier: Apache-2.0
# shellcheck shell=bash
# Admin access to Keycloak, shared by setup-broker.sh and setup-services.sh. Sourced,
# with KC_URL, ADMIN_REALM and work (a private temporary directory) set, and either
# KC_ADMIN_USER + KC_ADMIN_PASSWORD_FILE or KC_ADMIN_CLIENT_ID + KC_ADMIN_CLIENT_SECRET_FILE.

# a secret file's value: one line, without the end of line (LF or CRLF)
oneline() { tr -d '\r\n' < "$1"; }

# kc_login: secrets go through files, the token through a header file
kc_login() {
if [ -n "${KC_ADMIN_CLIENT_ID:-}" ]; then
    [ -r "${KC_ADMIN_CLIENT_SECRET_FILE:-}" ] || { echo "set KC_ADMIN_CLIENT_SECRET_FILE" >&2; exit 2; }
    oneline "${KC_ADMIN_CLIENT_SECRET_FILE}" > "${work}/s"
    curl -sS --max-time 20 -o "${work}/tok.json" "${KC_URL}/realms/${ADMIN_REALM}/protocol/openid-connect/token" \
        -d grant_type=client_credentials --data-urlencode "client_id=${KC_ADMIN_CLIENT_ID}" --data-urlencode "client_secret@${work}/s" \
        || { rm -f "${work}/s"; echo "Keycloak at ${KC_URL} cannot be reached" >&2; exit 1; }
else
    [ -n "${KC_ADMIN_USER:-}" ] && [ -r "${KC_ADMIN_PASSWORD_FILE:-}" ] || { echo "set KC_ADMIN_USER and KC_ADMIN_PASSWORD_FILE (or KC_ADMIN_CLIENT_ID and KC_ADMIN_CLIENT_SECRET_FILE)" >&2; exit 2; }
    oneline "${KC_ADMIN_PASSWORD_FILE}" > "${work}/s"
    curl -sS --max-time 20 -o "${work}/tok.json" "${KC_URL}/realms/${ADMIN_REALM}/protocol/openid-connect/token" \
        -d grant_type=password -d client_id=admin-cli --data-urlencode "username=${KC_ADMIN_USER}" --data-urlencode "password@${work}/s" \
        || { rm -f "${work}/s"; echo "Keycloak at ${KC_URL} cannot be reached" >&2; exit 1; }
fi
rm -f "${work}/s"
jq -e -r '.access_token' "${work}/tok.json" >/dev/null 2>&1 || { echo "no admin token from ${KC_URL} (realm ${ADMIN_REALM}): $(jq -c '{error, error_description}' "${work}/tok.json" 2>/dev/null)" >&2; exit 1; }
printf 'Authorization: Bearer %s\n' "$(jq -r .access_token "${work}/tok.json")" > "${work}/auth"
rm -f "${work}/tok.json"
}

# kc METHOD PATH [BODY_FILE] -> HTTP code on stdout, body in ${work}/out
kc() {
    local data=() code try
    [ -n "${3:-}" ] && data=(-H 'content-type: application/json' --data @"$3")
    for try in 1 2; do
        code="$(curl -s --max-time 30 -o "${work}/out" -w '%{http_code}' -X "$1" -H @"${work}/auth" ${data[@]+"${data[@]}"} "${KC_URL}/admin/realms$2" || true)"
        # an admin token often lives one minute, less than a run on a slow server
        [ "${code}" = 401 ] && [ "${try}" = 1 ] || break
        kc_login
    done
    printf '%s' "${code}"
}
must() { # expected-codes METHOD PATH [BODY_FILE]
    local want="$1" code; shift
    code="$(kc "$@")"
    [[ " ${want} " == *" ${code} "* ]] || { echo "FAIL: $1 $2 answered HTTP ${code}: $(head -c 300 "${work}/out")" >&2; exit 1; }
}
