#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Tests of version.sh.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
sha=0123456789abcdef0123456789abcdef01234567
fail=0
is() { # expected, type, ref
    got="$("${here}/version.sh" "$2" "$3" "${sha}" 2>/dev/null)" || got=refused
    if [ "${got}" = "$1" ]; then echo "ok    $2 $3 -> ${got}"; else echo "FAIL  $2 $3 -> ${got}, expected $1"; fail=1; fi
}
is 1.2.3 tag v1.2.3
is 1.2.3 tag 1.2.3
is 1.2.3-rc.1 tag v1.2.3-rc.1
is 0.0.0-sha.g0123456789ab branch main
is 0.0.0-sha.g0123456789ab branch feature/x
is refused tag qa-ready-2026-05-08
is refused tag v1.2
is refused tag v01.2.3
is refused tag v1.2.3-01
is refused tag v1.2.3+build.5
is refused tag 'v1.2.3;id'
exit "${fail}"
