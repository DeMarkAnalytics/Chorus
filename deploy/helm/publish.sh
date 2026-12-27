#!/usr/bin/env bash
set +x
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=deploy/helm/registry-errors.sh
source "$script_dir/registry-errors.sh"

usage() {
  echo "Usage: $0 [--first] [--plain-http] oci://registry/folder"
  echo 'Requires Helm, Python 3 with PyYAML, and SOURCE_REPOSITORY and SOURCE_REVISION.'
}

fail() {
  printf 'FAIL %s\n' "$*" >&2
  exit 1
}

first=false
transport=()
while (( $# )); do
  case "$1" in
    --first) first=true ;;
    --plain-http) transport=(--plain-http) ;;
    -h|--help) usage; exit 0 ;;
    *) break ;;
  esac
  shift
done
if (( $# != 1 )) || [[ ! $1 =~ ^oci://[a-z0-9.-]+(:[0-9]+)?(/[a-z0-9._-]+)+/?$ ]]; then
  usage >&2
  exit 2
fi
registry=${1%/}
helm=${HELM:-helm}
chart=$script_dir/chorus

metadata=$(python3 - "$chart/Chart.yaml" <<'PY'
import re
import sys
from pathlib import Path

import yaml

chart = yaml.safe_load(Path(sys.argv[1]).read_text())
name, version = chart["name"], chart["version"]
number = r"(?:0|[1-9][0-9]*)"
identifier = rf"(?:{number}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)"
if not isinstance(version, str) or not re.fullmatch(
    rf"{number}\.{number}\.{number}(?:-{identifier}(?:\.{identifier})*)?", version
):
    sys.exit("FAIL Chart version must be a full SemVer without +build metadata")
if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9]+(?:[._-][a-z0-9]+)*", name):
    sys.exit("FAIL Chart name must be a valid OCI name")
print(name, version)
PY
)
read -r name version <<<"$metadata"
address=$registry/$name

if $first && [[ $version == *-* ]]; then
  fail '--first requires a stable chart version. Remove the pre-release suffix.'
fi

latest_read_denied=false
if error=$("$helm" show chart "$address" "${transport[@]}" 2>&1 >/dev/null); then
  echo "PASS Found a published version of $address"
  bootstrap=false
elif registry_no_published_version_from_latest "$error"; then
  $first || fail 'No published version is readable. Use --first only for the initial publication.'
  bootstrap=true
  if registry_read_denied "$error"; then
    latest_read_denied=true
  fi
else
  fail "Cannot check the newest published version: $error"
fi

if error=$("$helm" show chart "$address" --version "$version" "${transport[@]}" 2>&1 >/dev/null); then
  echo "::notice::$address version $version already exists. Nothing published."
  exit 0
elif ! registry_version_missing "$error" &&
    { ! $bootstrap ||
      { registry_read_denied "$error" && ! $latest_read_denied; } ||
      ! registry_no_published_version "$error"; }; then
  fail "Cannot check whether version $version exists: $error"
fi

: "${SOURCE_REPOSITORY:?Set SOURCE_REPOSITORY to the source repository URL}"
: "${SOURCE_REVISION:?Set SOURCE_REVISION to the source commit}"
umask 077
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cp -R -- "$chart" "$tmp/$name"
python3 - "$tmp/$name/Chart.yaml" <<'PY'
import os
import sys
from pathlib import Path

import yaml

path = Path(sys.argv[1])
chart = yaml.safe_load(path.read_text())
chart["sources"] = [os.environ["SOURCE_REPOSITORY"], *(
    source for source in chart.get("sources", []) if source != os.environ["SOURCE_REPOSITORY"]
)]
chart.setdefault("annotations", {})["org.opencontainers.image.revision"] = os.environ["SOURCE_REVISION"]
path.write_text(yaml.safe_dump(chart, sort_keys=False))
PY

archive=$name-$version.tgz
"$helm" package "$tmp/$name" --destination "$tmp"
"$helm" push "$tmp/$archive" "$registry" "${transport[@]}"
mkdir "$tmp/download"
"$helm" pull "$address" --version "$version" --destination "$tmp/download" "${transport[@]}"
digest=$(python3 - "$tmp/$archive" "$tmp/download/$archive" <<'PY'
import hashlib
import sys
from pathlib import Path

sent, received = (hashlib.sha256(Path(path).read_bytes()).hexdigest() for path in sys.argv[1:])
if sent != received:
    sys.exit(f"FAIL Package SHA-256 mismatch: pushed {sent}, downloaded {received}")
print(sent)
PY
)

summary="Published and verified $address version $version (package SHA-256: $digest)"
echo "$summary"
if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
  printf '%s\n' "$summary" >>"$GITHUB_STEP_SUMMARY"
fi
