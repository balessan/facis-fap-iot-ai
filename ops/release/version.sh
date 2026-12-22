#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# The version a run of the publish workflow builds. Prints one line.
#   release / tag:      the tag without its leading v; it must be SemVer
#                       (v1.2.3, 1.2.3-rc.1), without build metadata: image tags
#                       can't hold a "+"
#   anything else:      0.0.0-sha.g<first 12 characters of the commit> (the g keeps the
#                       identifier SemVer when those 12 characters are all digits)
# Usage: version.sh <branch|tag> <ref name> <commit sha>
set -euo pipefail
type="${1:?usage: version.sh <branch|tag> <ref name> <commit sha>}"
ref="${2:?ref name}"
sha="${3:?commit sha}"
if [ "${type}" != tag ]; then
    echo "0.0.0-sha.g${sha:0:12}"
    exit 0
fi
num='(0|[1-9][0-9]*)'
id='(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)'
if [[ "${ref#v}" =~ ^${num}\.${num}\.${num}(-${id}(\.${id})*)?$ ]]; then
    echo "${ref#v}"
else
    echo "the tag '${ref}' is not a SemVer version (v1.2.3 or v1.2.3-rc.1)" >&2
    exit 1
fi
