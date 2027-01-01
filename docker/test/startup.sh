#!/usr/bin/env bash
# Exercise an already-built production image. Requires a Linux Docker engine.
set +x
set -euo pipefail

if [[ $# != 1 ]]; then
  echo "Usage: $0 IMAGE" >&2
  exit 2
fi

image=$1
prefix="chorus-startup-$$-$RANDOM"
label="chorus.startup-test=$prefix"
owner_pid=$BASHPID
network="$prefix-net"
test_email="startup-test@example.com"
test_password="local-startup-test-password"
test_secret="local-startup-test-explicit-secret"
guide="docs/DOCKER.md#the-user-chorus-runs-as"

cleanup() {
  [[ $BASHPID == "$owner_pid" ]] || return 0
  local resource
  while read -r resource; do
    docker rm -fv "$resource" >/dev/null || true
  done < <(docker ps -aq --filter "label=$label")
  while read -r resource; do
    docker volume rm "$resource" >/dev/null || true
  done < <(docker volume ls -q --filter "label=$label")
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fail() {
  echo "FAIL $case_name: $*" >&2
  exit 1
}

volume() {
  docker volume create --label "$label" "$prefix-$1" >/dev/null || fail "create volume"
}

with_volume() {
  local name=$1
  shift
  docker run --rm --label "$label" --entrypoint sh --user 0:0 \
    --mount "type=volume,source=$prefix-$name,target=/app/data" "$image" -ec "$@"
}

start() {
  local name=$1
  shift
  docker run -d --label "$label" --name "$prefix-$name" \
    -e DEFAULT_USER="$test_email" -e DEFAULT_PASSWORD="$test_password" \
    -e COOKIE_SECURE=false "$@" "$image" >/dev/null || fail "start $name"
}

remove() {
  docker rm -fv "$prefix-$1" >/dev/null || fail "remove $1"
}

ready() {
  local name=$1 attempt
  for ((attempt=0; attempt<120; attempt++)); do
    if [[ $(docker inspect -f '{{.State.Running}}' "$prefix-$name") != true ]]; then
      fail "$name exited before reaching health (exit $(docker inspect -f '{{.State.ExitCode}}' "$prefix-$name"))"
    fi
    if docker exec "$prefix-$name" node -e '
      fetch("http://127.0.0.1:8637/api/health", { signal: AbortSignal.timeout(2000) })
        .then(async response => {
          if (!response.ok || (await response.json()).database !== "connected") process.exitCode = 1;
        }).catch(() => { process.exitCode = 1; });
    ' 2>/dev/null; then
      return
    fi
    sleep 2
  done
  fail "$name failed to reach health"
}

processes() {
  local name=$1 uid=$2 database=${3:-embedded} listing
  listing=$(docker top "$prefix-$name" -eo uid,pid,args) || fail "read processes from $name"
  if ! awk -v uid="$uid" -v database="$database" '
    NR == 1 { next }
    { count++; if ($1 != uid) wrong++; if (/pglite-socket/) embedded++ }
    END { exit !(count && !wrong && (database == "embedded" ? embedded == 1 : embedded == 0)) }
  ' <<< "$listing"; then
    fail "$name: expected all processes at UID $uid and database mode $database (UIDs: $(awk 'NR>1 {print $1}' <<< "$listing" | sort -u | paste -sd, -))"
  fi
}

warned() {
  local logs
  logs=$(docker logs "$prefix-$1" 2>&1) || fail "read logs"
  [[ $logs == *"$2"* && $logs == *"$guide"* ]] || fail "$1 did not log the documented warning"
}

secret_hash() {
  docker exec "$prefix-$1" sha256sum /app/data/.secret | awk '{print $1}'
}

# Keep the signed cookie and signing key out of the logs.
project() {
  local name=$1 id=${2:-}
  docker exec "$prefix-$name" node -e '
    async function main() {
      const [id] = process.argv.slice(1);
      const request = (path, options) => fetch("http://127.0.0.1:8637" + path, {
        signal: AbortSignal.timeout(5000), ...options,
      });
      const login = await request("/api/auth/default-login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: process.env.DEFAULT_USER, password: process.env.DEFAULT_PASSWORD }),
      });
      const cookie = login.headers.getSetCookie().find(value => value.startsWith("user_session="))?.split(";")[0];
      if (!login.ok || !cookie) throw new Error();
      const path = id ? "/api/projects/" + encodeURIComponent(id) : "/api/projects";
      const result = await request(path, {
        method: id ? "GET" : "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: id ? undefined : JSON.stringify({ name: "Docker startup test" }),
      });
      const { data } = await result.json();
      if (!result.ok || data?.name !== "Docker startup test" || !/^[a-f0-9-]{36}$/.test(data.uuid)) throw new Error();
      if (!id) process.stdout.write(data.uuid);
    }
    main().catch(() => { process.exitCode = 1; });
  ' "$id"
}

persistent() {
  local mount="type=volume,source=$prefix-persistent,target=/app/data" original project_id
  volume persistent
  start persistent --mount "$mount"
  ready persistent
  processes persistent 1000
  original=$(secret_hash persistent) || fail "hash stored secret"
  [[ $original =~ ^[a-f0-9]{64}$ ]] || fail "missing stored secret"
  project_id=$(project persistent) || fail "create project"

  docker restart "$prefix-persistent" >/dev/null || fail "restart"
  ready persistent
  processes persistent 1000
  [[ $(secret_hash persistent) == "$original" ]] || fail "secret changed on restart"
  project persistent "$project_id" || fail "project missing after restart"
  remove persistent

  # Seed both old root ownership and a file with the right UID but wrong GID.
  with_volume persistent '
    chown -Rh 0:0 /app/data
    chown -h 1000:0 /app/data/.secret
    chmod 444 /app/data/pglite/PG_VERSION
  ' || fail "prepare root-owned volume with a read-only database version marker"
  start persistent --mount "$mount"
  ready persistent
  processes persistent 1000
  [[ $(secret_hash persistent) == "$original" ]] || fail "secret changed on handover"
  project persistent "$project_id" || fail "project missing after handover"
  [[ $(docker exec "$prefix-persistent" stat -c '%u:%g' /app/data/.secret) == 1000:1000 ]] \
    || fail "the stored secret kept its old group"
  [[ $(docker exec "$prefix-persistent" stat -c '%a' /app/data/pglite/PG_VERSION) == 444 ]] \
    || fail "the database version marker lost its read-only mode"
}

unmounted() {
  start unmounted --security-opt no-new-privileges:true
  ready unmounted
  processes unmounted 1000
}

host_folder() {
  local folder
  # Use a disposable directory on the Docker host even when the CLI connects
  # to a daemon outside its own filesystem.
  volume host-folder
  with_volume host-folder 'chmod 755 /app/data; echo fixture > /app/data/old-file' || fail "prepare host folder"
  folder=$(docker volume inspect -f '{{.Mountpoint}}' "$prefix-host-folder") || fail "locate host folder"
  start host-folder --mount "type=bind,source=$folder,target=/app/data"
  ready host-folder
  processes host-folder 1000
  [[ $(with_volume host-folder 'stat -c "%u:%g" /app/data/old-file') == 1000:1000 ]] || fail "host file ownership did not change"
}

postgres() {
  local name="$prefix-postgres"
  docker run -d --label "$label" --name "$name" --network "$network" \
    -e POSTGRES_PASSWORD=test-password postgres:17-alpine >/dev/null || fail "start PostgreSQL"
  volume external
  with_volume external 'mkdir -m 700 /app/data/pglite' || fail "prepare root-only inactive PGlite directory"
  start external --network "$network" --cap-drop CHOWN \
    --mount "type=volume,source=$prefix-external,target=/app/data" \
    -e "DATABASE_URL=postgresql://postgres:test-password@$name:5432/postgres?sslmode=disable"
  ready external
  processes external 1000 external

  volume external-unused
  # A populated volume keeps its root-only mode when Docker mounts it again.
  with_volume external-unused 'touch /app/data/fixture; chmod 700 /app/data' \
    || fail "prepare unused root-only data directory"
  start external-unused --network "$network" --cap-drop CHOWN -e NEXTAUTH_SECRET="$test_secret" \
    --mount "type=volume,source=$prefix-external-unused,target=/app/data" \
    -e "DATABASE_URL=postgresql://postgres:test-password@$name:5432/postgres?sslmode=disable"
  ready external-unused
  processes external-unused 1000 external
  [[ $(docker exec "$prefix-external-unused" stat -c '%u:%g %a' /app/data) == "0:0 700" ]] \
    || fail "the unused data directory did not stay root-only"

  start external-readonly --network "$network" -e "DATABASE_URL=postgresql://postgres:test-password@$name:5432/postgres" \
    -e NEXTAUTH_SECRET="$test_secret" --read-only --tmpfs /tmp
  ready external-readonly
  processes external-readonly 1000 external
}

readonly_user() {
  volume readonly
  start readonly --user 1000:1000 --cap-drop ALL --read-only \
    --tmpfs /tmp --tmpfs /app/.next/cache \
    --mount "type=volume,source=$prefix-readonly,target=/app/data"
  ready readonly
  processes readonly 1000
}

fallback() {
  local state=$1 name="fallback-$1"
  local -a mounts=()
  if [[ $state != unmounted ]]; then
    volume "$name"
    mounts=(--mount "type=volume,source=$prefix-$name,target=/app/data")
  fi

  if [[ $state == old* ]]; then
    # Seed and stop a real database before returning ownership to root.
    start "$name" "${mounts[@]}"
    ready "$name"
    remove "$name"
    if [[ $state == old-partial ]]; then
      with_volume "$name" 'chown 0:0 /app/data/pglite/global/pg_control; chmod 600 /app/data/pglite/global/pg_control' \
        || fail "prepare partially handed-over database"
    else
      with_volume "$name" 'chown -Rh 0:0 /app/data; chmod 755 /app/data' || fail "prepare old volume"
    fi
  fi

  case $state in
    old-setuid) start "$name" --cap-drop SETUID "${mounts[@]}" ;;
    old-chown|old-partial) start "$name" --cap-drop CHOWN "${mounts[@]}" ;;
    *) start "$name" --cap-drop ALL "${mounts[@]}" ;;
  esac
  ready "$name"
  processes "$name" 0
  warned "$name" "Chorus keeps running as root"
}

handed_over() {
  local name="handed-over-$1" status
  local -a settings=()
  if [[ $1 == explicit ]]; then
    settings=(-e NEXTAUTH_SECRET="$test_secret")
  fi
  volume "$name"
  local mount="type=volume,source=$prefix-$name,target=/app/data"
  start "$name" --mount "$mount" "${settings[@]}"
  ready "$name"
  processes "$name" 1000
  remove "$name"

  start "$name" --mount "$mount" --cap-drop ALL "${settings[@]}"
  status=$(timeout 45 docker wait "$prefix-$name") || fail "root did not exit"
  [[ $status =~ ^[1-9][0-9]*$ ]] || fail "expected a nonzero exit status"
  warned "$name" "Start the container as user 1000:1000"
  remove "$name"

  start "$name" --mount "$mount" --cap-drop ALL --user 1000:1000 "${settings[@]}"
  ready "$name"
  processes "$name" 1000
}

restored_caps() {
  local mount="type=volume,source=$prefix-restored-caps,target=/app/data"
  volume restored-caps
  with_volume restored-caps 'chmod 755 /app/data; echo fixture > /app/data/old-file' || fail "prepare root-owned volume"
  start restored-caps --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID --mount "$mount"
  ready restored-caps
  processes restored-caps 1000
  docker restart "$prefix-restored-caps" >/dev/null || fail "restart"
  ready restored-caps
  processes restored-caps 1000
}

explicit_secret() {
  local mount="type=volume,source=$prefix-explicit-secret,target=/app/data"
  volume explicit-secret
  with_volume explicit-secret 'umask 077; openssl rand -hex 32 > /app/data/.secret' \
    || fail "prepare root-only persisted secret"
  start explicit-secret --mount "$mount" --cap-drop CHOWN -e NEXTAUTH_SECRET="$test_secret"
  ready explicit-secret
  processes explicit-secret 1000
  [[ $(docker exec "$prefix-explicit-secret" stat -c '%u:%g %a' /app/data/.secret) == "0:0 600" ]] \
    || fail "startup changed the ignored persisted secret"
}

nonregular_secret() {
  local mount="type=volume,source=$prefix-nonregular-secret,target=/app/data" status logs
  volume nonregular-secret
  with_volume nonregular-secret 'mkfifo /app/data/.secret' || fail "prepare non-regular secret"
  start nonregular-secret --mount "$mount" --cap-drop SETUID
  status=$(timeout 20 docker wait "$prefix-nonregular-secret") || fail "startup did not reject the non-regular file"
  [[ $status =~ ^[1-9][0-9]*$ ]] || fail "expected a nonzero exit status"
  logs=$(docker logs "$prefix-nonregular-secret" 2>&1) || fail "read logs"
  [[ $logs == *"exists but is not a regular file"* ]] || fail "missing non-regular file diagnostic"
}

certificate() {
  local folder
  volume certificate
  with_volume certificate 'umask 077; echo fixture > /app/data/ca.pem' || fail "prepare root-only certificate"
  folder=$(docker volume inspect -f '{{.Mountpoint}}' "$prefix-certificate") || fail "locate certificate"
  start certificate --mount "type=bind,source=$folder/ca.pem,target=/test-ca.pem,readonly" \
    -e NODE_EXTRA_CA_CERTS=/test-ca.pem
  ready certificate
  processes certificate 1000
  warned certificate "user 1000 cannot read NODE_EXTRA_CA_CERTS"
}

notices() {
  docker run --rm --label "$label" --entrypoint sh "$image" -ec '
    for file in LICENSE.txt NOTICE.md THIRD_PARTY_NOTICES.md; do
      test -s "/app/$file" || { echo "/app/$file is missing or empty" >&2; exit 1; }
    done
  ' || fail "the image lost its license or a notice"
}

pids=()
run() {
  local case_name=$1
  shift
  (
    "$@"
    echo "PASS $case_name"
  ) &
  pids+=("$!")
}

wait_for_cases() {
  local failed=0 pid
  for pid in "${pids[@]}"; do
    wait "$pid" || failed=1
  done
  pids=()
  return "$failed"
}

docker network create --label "$label" "$network" >/dev/null
result=0
run "license and notices" notices
run "new volume, restart, and old root-owned data" persistent
run "no volume and no-new-privileges" unmounted
run "host bind mount" host_folder
run "external PostgreSQL with and without a read-only filesystem" postgres
run "explicit UID, no capabilities, read-only filesystem" readonly_user
wait_for_cases || result=1

run "old volume with no capabilities" fallback old
run "new volume with no capabilities" fallback new
run "no volume with no capabilities" fallback unmounted
run "old volume without SETUID" fallback old-setuid
run "old volume without CHOWN" fallback old-chown
run "partially handed-over database without CHOWN" fallback old-partial
wait_for_cases || result=1

run "already handed over with a stored secret" handed_over stored
run "already handed over with an explicit secret" handed_over explicit
run "restore required capabilities and restart" restored_caps
run "explicit secret with a root-only persisted file" explicit_secret
run "non-regular persisted secret fails promptly" nonregular_secret
run "root-only extra CA certificate" certificate
wait_for_cases || result=1
exit "$result"
