#!/usr/bin/env bash
set +x
set -euo pipefail

test_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
chart=${1:-"$test_dir/../chorus"}
helm=${HELM:-helm}
kubeconform=${KUBECONFORM:-kubeconform}
cache=${KUBECONFORM_CACHE:-"${XDG_CACHE_HOME:-$HOME/.cache}/chorus-kubeconform"}
# Oldest and newest supported minors with images in kind v0.33.0.
versions=(1.35.8 1.37.0)
schema_revision=d1c4696e4196b30341bd6831f1eaead0585ce936
schema_path='{{.NormalizedKubernetesVersion}}-standalone{{.StrictSuffix}}/{{.ResourceKind}}{{.KindSuffix}}.json'
schema_sources=(
  "https://cdn.jsdelivr.net/gh/yannh/kubernetes-json-schema@$schema_revision"
  "https://raw.githubusercontent.com/yannh/kubernetes-json-schema/$schema_revision"
)
long_release=chorus-abcdefghijklmnopqrsuvwxyz-abcdefghijklmnopqrs

umask 077
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p -- "$cache"

print_diagnostics() {
  # Offline chart renders generate 32- and 64-character credentials. Scrub
  # those and their base64 forms in case an error quotes rendered data.
  sed -E -e ':again' \
    -e 's#(^|[^[:alnum:]])([[:alnum:]]{32}|[[:alnum:]]{64})([^[:alnum:]]|$)#\1[redacted]\3#g' \
    -e 's#(^|[^[:alnum:]+/])([[:alnum:]+/]{43}=|[[:alnum:]+/]{86}==)([^[:alnum:]+/=]|$)#\1[redacted]\3#g' \
    -e 't again' "$@" >&2
}

print_schema_diagnostics() {
  jq -r '.resources[]?.msg // empty' "$tmp/schema.json" >"$tmp/schema-messages.log" 2>/dev/null || true
  # At this stage we have the rendered manifest, so use the actual generated
  # values to redact messages without stripping field names of the same length.
  python3 - "$tmp/rendered.yaml" "$tmp/schema-messages.log" "$tmp/schema.log" >&2 <<'PYTHON'
import base64
import re
import sys
from pathlib import Path

try:
    import yaml
except ImportError:
    sys.exit("Install PyYAML to display redacted schema diagnostics.")

credentials = set()
try:
    for document in yaml.load_all(Path(sys.argv[1]).read_text(), Loader=yaml.BaseLoader):
        if document is None:
            continue
        if not isinstance(document, dict):
            raise ValueError("Expected a Kubernetes object")
        if document.get("kind") != "Secret":
            continue
        for value in document.get("data", {}).values():
            credentials.add(value)
            decoded = base64.b64decode(value, validate=True)
            try:
                credentials.add(decoded.decode())
            except UnicodeDecodeError:
                pass
        credentials.update(document.get("stringData", {}).values())
except (AttributeError, TypeError, ValueError, yaml.YAMLError):
    sys.exit("Schema details withheld because the rendered manifest could not be safely redacted.")

credentials.discard("")
pattern = "|".join(map(re.escape, sorted(credentials, key=len, reverse=True)))
for path in sys.argv[2:]:
    message = Path(path).read_text()
    sys.stdout.write(re.sub(pattern, "[redacted]", message) if pattern else message)
PYTHON
}

if ! "$helm" lint --strict "$chart" >"$tmp/helm.log" 2>&1; then
  echo 'FAIL Helm strict lint'
  print_diagnostics "$tmp/helm.log"
  exit 1
fi
echo 'PASS Helm strict lint'

validate() {
  local variant=$1 version=$2 attempt source
  for attempt in 1 2 3 4 5 6; do
    source=${schema_sources[$(((attempt - 1) % 2))]}
    if "$kubeconform" -strict -summary -output json -cache "$cache" \
        -schema-location "$source/$schema_path" -kubernetes-version "$version" "$tmp/rendered.yaml" >"$tmp/schema.json" 2>"$tmp/schema.log" &&
        jq -e '.summary | .valid > 0 and .skipped == 0' "$tmp/schema.json" >/dev/null; then
      echo "PASS strict schema: $variant / Kubernetes $version"
      return
    fi
    if jq -e '.summary.invalid > 0 or any(.resources[]?; .status == "INVALID")' \
        "$tmp/schema.json" >/dev/null 2>&1; then
      echo "FAIL strict schema: $variant / Kubernetes $version (invalid object)"
      print_schema_diagnostics
      return 1
    fi
    if ! jq -e 'any(.resources[]?; (.status == "ERROR" or .status == "statusError") and
        (.msg | test("could not find schema|could not download|failed downloading"; "i")))' \
        "$tmp/schema.json" >/dev/null 2>&1; then
      echo "FAIL strict schema: $variant / Kubernetes $version (validator error)"
      print_schema_diagnostics
      return 1
    fi
    if (( attempt < 6 )); then
      echo "RETRY schema download: $variant / Kubernetes $version ($attempt/6)"
      sleep "$((2 ** attempt))"
    fi
  done
  echo "FAIL schema unavailable: $variant / Kubernetes $version (after 6 attempts, the resource kind or API version may not exist)"
  print_schema_diagnostics
  return 1
}

render() {
  local variant=$1 release=$2 version
  shift 2
  for version in "${versions[@]}"; do
    if ! "$helm" template "$release" "$chart" --kube-version "$version" "$@" \
        >"$tmp/rendered.yaml" 2>"$tmp/helm.log"; then
      echo "FAIL Helm render: $variant / Kubernetes $version"
      print_diagnostics "$tmp/helm.log"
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
    print_diagnostics "$tmp/helm.log"
    return 1
  fi
  echo "PASS chart guard: $expected"
}

render default chorus
for values in "$test_dir"/values/*.yaml; do
  render "$(basename "$values" .yaml)" chorus -f "$values"
done
render uppercase-https chorus --set-string publicUrl=HTTPS://chorus.example.com
if ! python3 - "$tmp/rendered.yaml" <<'PYTHON'
import sys
from pathlib import Path

import yaml

for document in yaml.safe_load_all(Path(sys.argv[1]).read_text()):
    if document and document.get("kind") == "Deployment":
        for container in document["spec"]["template"]["spec"]["containers"]:
            if any(env["name"] == "COOKIE_SECURE" and env.get("value") == "true"
                   for env in container.get("env", [])):
                sys.exit(0)
sys.exit(1)
PYTHON
then
  echo 'FAIL uppercase HTTPS enables secure cookies'
  exit 1
fi
echo 'PASS uppercase HTTPS enables secure cookies'

check_copies() {
  local count=$1
  shift
  "$helm" template chorus "$chart" --show-only templates/deployment.yaml "$@" >"$tmp/rendered.yaml"
  if ! python3 - "$tmp/rendered.yaml" "$count" <<'PYTHON'
import sys
from pathlib import Path

import yaml

spec = yaml.safe_load(Path(sys.argv[1]).read_text())["spec"]
pod = spec["template"]["spec"]
container = pod["containers"][0]
if sys.argv[2] == "1":
    passed = (spec["strategy"] == {"type": "Recreate"}
              and "topologySpreadConstraints" not in pod and "lifecycle" not in container)
else:
    spread = pod["topologySpreadConstraints"]
    passed = (spec["strategy"] == {"type": "RollingUpdate",
                                   "rollingUpdate": {"maxSurge": 1, "maxUnavailable": 0}}
              and [(item["topologyKey"], item["whenUnsatisfiable"], item.get("matchLabelKeys")) for item in spread]
              == [("kubernetes.io/hostname", "ScheduleAnyway", ["pod-template-hash"])]
              and spread[0]["labelSelector"] == spec["selector"]
              and container["lifecycle"] == {"preStop": {"sleep": {"seconds": 5}}})
sys.exit(not passed)
PYTHON
  then
    echo "FAIL upgrade behavior with replicaCount=$count"
    exit 1
  fi
  echo "PASS upgrade behavior with replicaCount=$count"
}
check_copies 1
check_copies 2 -f "$test_dir/values/several-copies.yaml"

"$helm" template chorus "$chart" --show-only templates/deployment.yaml --set redis.enabled=true \
  --set caCertificates.existingSecret=ca,resources.limits.memory=1Gi >"$tmp/rendered.yaml"
if ! python3 - "$tmp/rendered.yaml" <<'PYTHON'
import sys
from pathlib import Path

import yaml

pod = yaml.safe_load(Path(sys.argv[1]).read_text())["spec"]["template"]["spec"]
containers = pod["initContainers"] + pod["containers"]
trust = [{"name": name, "value": "/etc/chorus-ca/ca.crt"} for name in ("NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE")]
passed = len(containers) == 2 and all(
    item.get("resources") == {"limits": {"memory": "1Gi"}} and all(env in item["env"] for env in trust)
    for item in containers)
sys.exit(not passed)
PYTHON
then
  echo 'FAIL Redis startup check has the resources and certificates of Chorus'
  exit 1
fi
echo 'PASS Redis startup check has the resources and certificates of Chorus'

check_security() {
  local label=$1 expected=()
  shift
  while [[ $1 != -- ]]; do
    expected+=("$1")
    shift
  done
  shift
  if ! "$helm" template chorus "$chart" "$@" >"$tmp/rendered.yaml" 2>"$tmp/helm.log" ||
      ! python3 -B "$test_dir/security_settings.py" "$tmp/rendered.yaml" "${expected[@]}" 2>>"$tmp/helm.log"; then
    echo "FAIL security settings: $label"
    print_diagnostics "$tmp/helm.log"
    exit 1
  fi
  echo "PASS security settings: $label"
}
# Part=user:group:storage group policy:root file system, or "off". "-" means that the cluster assigns the number.
chorus=chorus=1000:1000:Always:ro
postgresql=postgresql=70:70:OnRootMismatch:ro
redis=redis=999:1000:OnRootMismatch:ro
check_security 'default, with auto for the Alpine postgres image' "$chorus" "$postgresql" --
check_security 'auto for the Debian postgres image' "$chorus" postgresql=999:999:OnRootMismatch:ro -- \
  -f "$test_dir/values/debian-postgres.yaml"
check_security 'Redis and its startup check' "$chorus" "$postgresql" "$redis" -- --set redis.enabled=true
check_security 'protection off for every part' chorus=off postgresql=off redis=off -- \
  -f "$test_dir/values/protection-off.yaml" --set redis.enabled=true
check_security 'protection off for Chorus only' chorus=off "$postgresql" "$redis" -- \
  --set redis.enabled=true,nonRoot.enabled=false
check_security 'protection off for PostgreSQL only' "$chorus" postgresql=off "$redis" -- \
  --set redis.enabled=true,postgresql.nonRoot.enabled=false
check_security 'protection off for Redis only' "$chorus" "$postgresql" redis=off -- \
  --set redis.enabled=true,redis.nonRoot.enabled=false
check_security 'writable file system for Chorus only' chorus=1000:1000:Always:rw "$postgresql" "$redis" -- \
  --set redis.enabled=true,nonRoot.readOnlyFilesystem=false
check_security 'writable file system for PostgreSQL only' "$chorus" postgresql=70:70:OnRootMismatch:rw "$redis" -- \
  --set redis.enabled=true,postgresql.nonRoot.readOnlyFilesystem=false
check_security 'writable file system for Redis only' "$chorus" "$postgresql" redis=999:1000:OnRootMismatch:rw -- \
  --set redis.enabled=true,redis.nonRoot.readOnlyFilesystem=false
check_security 'own numbers from a file, one above 1,000,000' chorus=1000660000:1000670000:Always:ro \
  postgresql=12345:12346:OnRootMismatch:ro redis=2000:0:OnRootMismatch:ro -- -f "$test_dir/values/own-numbers.yaml"
check_security 'own numbers from the command line' chorus=1000660000:1000670000:Always:ro "$postgresql" -- \
  --set nonRoot.user=1000660000 --set-string nonRoot.group=1000670000
check_security 'numbers left to the cluster, written both ways' chorus=-:-:Always:ro \
  postgresql=-:-:OnRootMismatch:ro redis=-:-:OnRootMismatch:ro -- -f "$test_dir/values/empty-numbers.yaml"

render longest-release "$long_release"
render longest-release-with-suffix "otherx${long_release:6}"
render longest-release-existing-secret "$long_release" \
  --set auth.existingSecret=chorus-credentials,allowShortenedName=true
reject 'set allowShortenedName=true' "$long_release" --set auth.existingSecret=chorus-credentials
reject 'set allowShortenedName=true' "$long_release" \
  --set auth.existingSecret=chorus-credentials --set-string allowShortenedName=false
reject 'ingress.host is required when ingress.enabled is true' chorus --set ingress.enabled=true
reject 'superAdmin.existingSecret is required when superAdmin.email is set' chorus \
  --set superAdmin.email=super-admin@example.com
reject 'cookieSecure must be empty, true, or false' chorus --set-string cookieSecure=invalid
reject 'extraEnv cannot redefine DEFAULT_PASSWORD' chorus --set 'extraEnv[0].name=DEFAULT_PASSWORD'
reject 'extraEnv cannot redefine REDIS_HOST. For your own Redis, set externalRedis.existingSecret.' chorus \
  --set 'extraEnv[0].name=REDIS_HOST'
reject 'extraEnv cannot redefine SSL_CERT_FILE' chorus \
  --set 'caCertificates.existingSecret=ca,extraEnv[0].name=SSL_CERT_FILE'
reject 'extraEnv cannot redefine FEATURE_FLAG' chorus \
  --set 'extraEnv[0].name=FEATURE_FLAG,extraEnv[1].name=FEATURE_FLAG'
reject 'extraEnv cannot redefine REDIS_TIMEOUT' chorus \
  --set 'extraEnv[0].name=REDIS_TIMEOUT,extraEnv[1].name=REDIS_TIMEOUT'
if grep -Fq 'For your own Redis' "$tmp/helm.log"; then
  echo 'FAIL the hint about your own Redis appears only for the names that the chart sets'
  exit 1
fi
echo 'PASS the hint about your own Redis appears only for the names that the chart sets'
# An error in the notes stops the whole install. A lookup fails for an account that may not read that object.
if grep -Fq lookup "$chart/templates/NOTES.txt"; then
  echo 'FAIL the Helm notes ask the cluster for nothing'
  exit 1
fi
echo 'PASS the Helm notes ask the cluster for nothing'
reject 'The release name must start with a lowercase letter' 1chorus
# --reuse-values keeps the values of the installed chart. Deleting a setting gives the same values.
reject 'The values have no settings for nonRoot, postgresql.nonRoot, redis.nonRoot. `helm upgrade --reuse-values` from an older chart causes this, because it ignores the new default settings. Upgrade with your settings file (-f), or with --reset-then-reuse-values.' \
  chorus --set nonRoot=null,postgresql.nonRoot=null,redis.nonRoot=null
reject 'The values have no settings for redis.nonRoot. `helm upgrade --reuse-values`' chorus --set redis=null
reject 'nonRoot.user is 0, which is root. To run as root, set nonRoot.enabled=false.' chorus --set nonRoot.user=0
reject 'redis.nonRoot.user: auto works for postgresql.nonRoot only.' chorus \
  --set redis.enabled=true,redis.nonRoot.user=auto
reject 'postgresql.nonRoot.group must be a whole number, or empty to let the cluster assign it.' chorus \
  --set postgresql.nonRoot.group=postgres
# Helm would read the text 0100 as the octal number 64.
reject 'nonRoot.user must be a whole number, or empty to let the cluster assign it.' chorus \
  --set-string nonRoot.user=0100
# Helm would read true as 1.
reject 'nonRoot.group must be a whole number, or empty to let the cluster assign it.' chorus \
  --set nonRoot.group=true

needs_redis='replicaCount > 1 requires Redis. Enable redis.enabled, set externalRedis.existingSecret, or reduce replicaCount.'
needs_shared_storage='Disable persistence, or use shared storage. For an existing claim, back up the files, stop Chorus with replicaCount=0, delete the claim, then upgrade with ReadWriteMany.'
two_redis='Both Redis sources are configured. Set redis.enabled=false or clear externalRedis.existingSecret.'
two_databases='Both database sources are configured. Set postgresql.enabled=false or clear externalDatabase.existingSecret.'
no_database='No database is configured. Set postgresql.enabled=true or set externalDatabase.existingSecret.'
reject "$needs_redis" chorus --set replicaCount=2
reject "$needs_shared_storage" chorus --set replicaCount=2,redis.enabled=true,persistence.enabled=true
reject "$two_redis" chorus --set redis.enabled=true,externalRedis.existingSecret=redis-url
reject "$two_databases" chorus --set externalDatabase.existingSecret=database-url
reject "$no_database" chorus --set postgresql.enabled=false
reject "$needs_redis" chorus --set replicaCount=2,persistence.enabled=true,postgresql.enabled=false
for expected in "$needs_shared_storage" "$no_database"; do
  if ! grep -Fq -- "$expected" "$tmp/helm.log"; then
    echo "FAIL combined chart guards: $expected"
    exit 1
  fi
done
echo 'PASS combined chart guards report all problems'

node "$test_dir/redis-wait.mjs" "$chart/files/wait-for-redis.cjs"

# shellcheck source=deploy/helm/registry-errors.sh
source "$test_dir/../registry-errors.sh"
tags='GET "https://registry.example/v2/charts/chorus/tags/list"'
manifest='GET "https://registry.example/v2/charts/chorus/manifests/0.1.0"'
root_token='POST "https://auth.example/?scope=repository:charts/chorus:pull"'
token='"https://auth.example/token?scope=repository:charts/chorus:pull"'
if ! registry_version_missing "Error: $manifest: 404 Not Found" ||
    ! registry_no_published_version_from_latest "Error: $tags: response status code 403: denied" ||
    registry_no_published_version_from_latest "Error: $tags: GET $token: response status code 404: Not Found" ||
    registry_no_published_version_from_latest "Error: $tags: POST $token: response status code 403: denied" ||
    registry_no_published_version_from_latest "Error: $tags: POST $token: response status code 404: Not Found" ||
    registry_no_published_version_from_latest "Error: $tags: $root_token: response status code 404: Not Found" ||
    registry_no_published_version_from_latest "Error: $tags: POST $tags: response status code 404: Not Found" ||
    registry_no_published_version_from_latest "Error: $tags: POST $tags: response status code 403: denied" ||
    registry_no_published_version "Error: $manifest: GET $token: response status code 403: denied" ||
    registry_version_missing "Error: $manifest: $manifest: response status code 404: Not Found" ||
    registry_version_missing "Error: failed to perform \"FetchReference\" on source: $manifest: GET $token: response status code 404: Not Found"; then
  echo 'FAIL registry error classification'
  exit 1
fi
echo 'PASS registry lookup errors stay distinct from authentication failures'
