#!/bin/sh

CHORUS_RUN_USER=node

data_usable() {
  su-exec "$CHORUS_RUN_USER" sh -c '
    data=$1
    [ -r "$data" ] && [ -w "$data" ] && [ -x "$data" ] || exit 1
    [ "$2" = no ] || [ ! -e "$data/.secret" ] || [ -r "$data/.secret" ] || exit 1
    if [ "$3" = yes ] && [ -e "$data/pglite" ]; then
      [ -r "$data/pglite" ] && [ -w "$data/pglite" ] && [ -x "$data/pglite" ] &&
      { [ ! -e "$data/pglite/PG_VERSION" ] || [ -r "$data/pglite/PG_VERSION" ]; }
    fi
  ' sh "$CHORUS_DATA_DIR" "$check_persisted_secret" "$check_embedded_data" 2>/dev/null
}

can_write_data() {
  probe=$(mktemp "$1/.check.XXXXXX" 2>/dev/null) && rm -f "$probe"
}

root_can_use_data() {
  data=$CHORUS_DATA_DIR
  # An actual write is required: BusyBox test -w reports success as root
  # even when the kernel denies the write.
  can_write_data "$data" || return 1
  [ "$check_persisted_secret" = no ] || [ ! -e "$data/.secret" ] || cat "$data/.secret" >/dev/null 2>&1 || return 1
  [ "$check_embedded_data" = no ] || [ ! -e "$data/pglite" ] || can_write_data "$data/pglite"
}

warn_root() {
  echo "WARNING: Chorus keeps running as root: $1 See docs/DOCKER.md#the-user-chorus-runs-as." >&2
  if ! root_can_use_data; then
    echo "WARNING: root cannot use /app/data either. Start the container as user 1000:1000. See docs/DOCKER.md#the-user-chorus-runs-as." >&2
  fi
}

drop_root() {
  [ "$(id -u)" = 0 ] || return 0
  check_persisted_secret=yes
  if has_explicit_nextauth_secret; then
    check_persisted_secret=no
  fi

  check_embedded_data=yes
  if [ -n "$DATABASE_URL$DB_HOST" ]; then
    check_embedded_data=no
  fi

  # Confirm the switch before handing over any existing files.
  if ! su-exec "$CHORUS_RUN_USER" true 2>/dev/null; then
    warn_root "the container could not switch users (requires SETUID and SETGID)."
    return 0
  fi

  mkdir -p "$CHORUS_DATA_DIR" 2>/dev/null || true
  # Some filesystems refuse chown even when node can already write there.
  find "$CHORUS_DATA_DIR" \( ! -user "$CHORUS_RUN_USER" -o ! -group "$CHORUS_RUN_USER" \) \
    -exec chown -h "$CHORUS_RUN_USER:$CHORUS_RUN_USER" {} + 2>/dev/null || true
  if ! data_usable; then
    warn_root "/app/data could not be handed over to user 1000 (check CHOWN and the volume permissions)."
    return 0
  fi

  if [ -n "$NODE_EXTRA_CA_CERTS" ] && ! su-exec "$CHORUS_RUN_USER" test -r "$NODE_EXTRA_CA_CERTS"; then
    echo "WARNING: user 1000 cannot read NODE_EXTRA_CA_CERTS ($NODE_EXTRA_CA_CERTS). See docs/DOCKER.md#the-user-chorus-runs-as." >&2
  fi
  exec su-exec "$CHORUS_RUN_USER" "$0" "$@"
}
