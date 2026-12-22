#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Runs the gateway's image with its own configuration and the correlation id plugins of its route
# (no login and no policy engine), and checks which id the connector receives. Needs docker, curl.
set -euo pipefail
manifest="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/apisix.yaml"
run="facis-apisix-test-$$"
work="$(mktemp -d "${TMPDIR:-/tmp}/${run}.XXXXXX")"
cleanup() {
  docker stop "${run}-gateway" "${run}-echo" >/dev/null 2>&1 || true   # started with --rm
  docker network rm "${run}" >/dev/null 2>&1 || true
  rm -f "${work:?}/config.yaml" "${work:?}/apisix.yaml" "${work:?}/echo.conf" && rmdir "${work:?}"
}
trap cleanup EXIT

# the gateway's configuration, as in the ConfigMap
awk '/^  config.yaml: \|/ { on = 1; next } on && /^  [^ ]/ { exit } on { sub(/^    /, ""); print }' "${manifest}" > "${work}/config.yaml"
# one plugin of the route, by its indentation
plugin() { awk -v k="          $1:" '$0 == k { on = 1; print; next } on && /^ {0,10}[^ ]/ { exit } on { print }' "${manifest}" | sed 's/^  //'; }
{
  printf 'routes:\n  - id: test\n    uri: /*\n    plugins:\n'
  plugin serverless-pre-function; plugin request-id
  printf '        opa:\n          host: "http://echo:8080"\n          policy: "test"\n'
  printf '    upstream:\n      type: roundrobin\n      nodes:\n        "echo:8080": 1\n#END\n'
} > "${work}/apisix.yaml"
grep -q 'serverless-pre-function' "${work}/apisix.yaml" && grep -q 'X-Correlation-Id"' "${work}/apisix.yaml"
# shellcheck disable=SC2016  # nginx variables
cat > "${work}/echo.conf" <<'CONF'
# the connector: answers the id it receives; the policy engine: allows, and logs what it was asked
log_format asked escape=none 'asked $request_body';
server {
  listen 8080;
  location / { return 200 "$http_x_correlation_id"; }
  location /v1/ { access_log /dev/stdout asked; proxy_pass http://127.0.0.1:8081; }
}
server { listen 8081; access_log off; default_type application/json; location / { return 200 '{"result":{"allow":true}}'; } }
CONF
chmod 755 "${work}"; chmod 644 "${work}"/*

docker network create "${run}" >/dev/null
docker run -d --rm --name "${run}-echo" --network "${run}" --network-alias echo \
  -v "${work}/echo.conf:/etc/nginx/conf.d/default.conf:ro,z" nginx:1.29.3-alpine >/dev/null
image="$(awk '$1 == "image:" && /apisix/ { gsub(/"/, "", $2); print $2; exit }' "${manifest}")"
docker run -d --rm --name "${run}-gateway" --network "${run}" -p 127.0.0.1::9080 -e APISIX_STAND_ALONE=true \
  -v "${work}/config.yaml:/usr/local/apisix/conf/config.yaml:ro,z" -v "${work}/apisix.yaml:/usr/local/apisix/conf/apisix.yaml:ro,z" "${image}" >/dev/null
gateway="http://$(docker port "${run}-gateway" 9080/tcp | head -1)"
for _ in $(seq 60); do curl -fs -o /dev/null "${gateway}/" && break; sleep 0.5; done
curl -fsS -o /dev/null "${gateway}/" || { docker logs "${run}-gateway" 2>&1 | tail -20; docker logs "${run}-echo" 2>&1 | tail -5; exit 1; }

failed=0
check() { if [[ "$2" =~ $3 ]]; then echo "ok    $1"; else echo "FAIL  $1: got '$2'"; failed=1; fi; }
uuid='^[0-9a-f-]{36}$'
sent() { curl -fsS -H "X-Correlation-Id: $1" "${gateway}/x"; }
check "no id: a new one"                     "$(curl -fsS "${gateway}/x")" "${uuid}"
check "an identifier is kept"                "$(sent 'req_1.a-B')"         '^req_1\.a-B$'
check "a token is replaced"                  "$(sent "eyJ$(printf 'a%.0s' $(seq 80)).b.c")" "${uuid}"
check "other characters: replaced"           "$(sent 'a {"event":"forged"}')" "${uuid}"
check "more than 64 characters: replaced"    "$(sent "$(printf 'a%.0s' $(seq 65))")" "${uuid}"
# the policy engine logs the id too: it must be asked with the one the connector receives,
# under the lower-case name the collector reads
asked() { sleep 0.3; docker logs "${run}-echo" 2>/dev/null | grep '^asked ' | tail -1 | grep -oE '"x-correlation-id":"[^"]*"' | cut -d'"' -f4 | sort -u; }
id="$(curl -fsS "${gateway}/x")"
check "the policy engine gets the new id"    "$(asked)" "^${id}$"
id="$(sent 'a b')"
check "and the one that replaces a bad id"   "$(asked)" "^${id}$"
id="$(sent 'req_2')"
check "and the caller's own"                 "$(asked)" '^req_2$'
[ "${failed}" = 0 ] || { docker logs "${run}-gateway" 2>&1 | tail -20; exit 1; }
