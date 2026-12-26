#!/usr/bin/env bash
set +x
set -euo pipefail

test_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
chart=${1:-"$test_dir/../chorus"}
helm=${HELM:-helm}
kubeconform=${KUBECONFORM:-kubeconform}
cache=${KUBECONFORM_CACHE:-"${XDG_CACHE_HOME:-$HOME/.cache}/chorus-kubeconform"}
# Oldest and newest supported minors with images in kind v0.33.0.
versions=(1.36.4 1.37.0)
long_release=chorus-abcdefghijklmnopqrsuvwxyz-abcdefghijklmnopqrs

umask 077
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p -- "$cache"

if ! "$helm" lint --strict "$chart" >"$tmp/helm.log" 2>&1; then
  echo 'FAIL Helm strict lint'
  exit 1
fi
echo 'PASS Helm strict lint'

validate() {
  local variant=$1 version=$2 attempt
  for attempt in 1 2 3; do
    if "$kubeconform" -strict -summary -output json -cache "$cache" \
        -kubernetes-version "$version" "$tmp/rendered.yaml" >"$tmp/schema.json" 2>"$tmp/schema.log" &&
        jq -e '.summary | .valid > 0 and .skipped == 0' "$tmp/schema.json" >/dev/null; then
      echo "PASS strict schema: $variant / Kubernetes $version"
      return
    fi
    if jq -e '.summary.invalid > 0 or any(.resources[]?; .status == "INVALID")' \
        "$tmp/schema.json" >/dev/null 2>&1; then
      echo "FAIL strict schema: $variant / Kubernetes $version (invalid object)"
      return 1
    fi
    if ! jq -e 'any(.resources[]?; (.status == "ERROR" or .status == "statusError") and
        (.msg | test("could not find schema|could not download|failed downloading"; "i")))' \
        "$tmp/schema.json" >/dev/null 2>&1; then
      echo "FAIL strict schema: $variant / Kubernetes $version (validator error)"
      return 1
    fi
    if (( attempt < 3 )); then
      echo "RETRY schema download: $variant / Kubernetes $version ($attempt/3)"
      sleep "$attempt"
    fi
  done
  echo "FAIL schema download: $variant / Kubernetes $version (unavailable after 3 attempts)"
  return 1
}

render() {
  local variant=$1 release=$2 version
  shift 2
  for version in "${versions[@]}"; do
    if ! "$helm" template "$release" "$chart" --kube-version "$version" "$@" \
        >"$tmp/rendered.yaml" 2>"$tmp/helm.log"; then
      echo "FAIL Helm render: $variant / Kubernetes $version"
      return 1
    fi
    echo "PASS Helm render: $variant / Kubernetes $version"
    validate "$variant" "$version"
    if [[ $variant == longest-release* ]]; then
      if ! awk '/^kind: StatefulSet$/ { statefulset = 1; next }
        statefulset && /^  name: / { found = (length($2) <= 52); exit }
        END { exit !found }' "$tmp/rendered.yaml"; then
        echo "FAIL PostgreSQL StatefulSet name limit: $variant"
        return 1
      fi
      echo "PASS PostgreSQL StatefulSet name limit: $variant"
    fi
  done
}

reject() {
  local expected=$1 release=$2
  shift 2
  if "$helm" template "$release" "$chart" "$@" >"$tmp/rendered.yaml" 2>"$tmp/helm.log" ||
      ! grep -Fq -- "$expected" "$tmp/helm.log"; then
    echo "FAIL chart guard: $expected"
    return 1
  fi
  echo "PASS chart guard: $expected"
}

render default chorus
for values in "$test_dir"/values/*.yaml; do
  render "$(basename "$values" .yaml)" chorus -f "$values"
done
render longest-release "$long_release"
render longest-release-with-suffix "otherx${long_release:6}"
reject 'ingress.host is required when ingress.enabled is true' chorus --set ingress.enabled=true
reject 'superAdmin.existingSecret is required when superAdmin.email is set' chorus \
  --set superAdmin.email=super-admin@example.com
reject 'cookieSecure must be empty, true, or false' chorus --set-string cookieSecure=invalid
reject 'extraEnv cannot redefine DEFAULT_PASSWORD' chorus --set 'extraEnv[0].name=DEFAULT_PASSWORD'
reject 'extraEnv cannot redefine FEATURE_FLAG' chorus \
  --set 'extraEnv[0].name=FEATURE_FLAG,extraEnv[1].name=FEATURE_FLAG'
reject 'The release name must start with a lowercase letter' 1chorus
