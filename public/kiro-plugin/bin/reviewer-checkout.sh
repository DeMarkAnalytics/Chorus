#!/usr/bin/env bash
# Task and code reviewers use this limited interface where the host restricts shell commands.
# The helper never installs into, switches, or deletes the project checkout.
set -euo pipefail

fail() { printf '%s\n' "Reviewer checkout: $*" >&2; exit 1; }
# A folder of the reviewed change that looks like a bare repository can't bring its own Git settings.
git() { command git -c safe.bareRepository=explicit "$@"; }
# The reviewed change can name programs in its settings, so an install gets no credentials.
clean() {
  local name
  local -a kept
  kept=(HOME="$HOME" PATH="$PATH" CI=true npm_config_manage_package_manager_versions=false)
  for name in HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy NODE_EXTRA_CA_CERTS SSL_CERT_FILE; do
    [ -z "${!name:-}" ] || kept+=("$name=${!name}")
  done
  env -i "${kept[@]}" "$@"
}

operation="${1:-}"
case "$operation:$#" in
  fetch:1|checkout:2|install:2|cleanup:2) ;;
  *) fail "expected fetch, checkout <commit>, install <worktree>, or cleanup <worktree>" ;;
esac

export GIT_TERMINAL_PROMPT=0
git_dir=$(git rev-parse --path-format=absolute --git-common-dir) || fail "working directory is not a Git checkout"

case "$operation" in
  fetch)
    git -c core.hooksPath=/dev/null -c protocol.ext.allow=never fetch origin
    ;;
  checkout)
    commit="$2"
    case "$commit" in *[!0-9a-f]*) fail "expected a full Git commit ID" ;; esac
    case "${#commit}" in 40|64) ;; *) fail "expected a full Git commit ID" ;; esac
    [ "$(git cat-file -t "$commit" 2>/dev/null)" = commit ] || fail "commit is not available"
    container=$(mktemp -d /tmp/chorus-review.XXXXXXXX)
    worktree="$container/checkout"
    if ! git -c core.hooksPath=/dev/null worktree add --detach "$worktree" "$commit" >&2; then
      rmdir "$container" 2>/dev/null || true
      fail "could not create a detached checkout"
    fi
    if ! printf '%s\n' "$git_dir" > "$container/project"; then
      git worktree remove --force "$worktree"
      rmdir "$container"
      fail "could not record the checkout owner"
    fi
    printf '%s\n' "$worktree"
    ;;
  install|cleanup)
    worktree="$2"
    [[ "$worktree" =~ ^/tmp/chorus-review\.[A-Za-z0-9]{8}/checkout$ ]] || fail "expected a checkout from this helper"
    container="${worktree%/checkout}"
    [ ! -L "$container" ] && [ ! -L "$worktree" ] && [ -f "$worktree/.git" ] &&
      [ -f "$container/project" ] && [ ! -L "$container/project" ] ||
      fail "checkout is missing or is not owned by the helper"
    [ "$(cat "$container/project")" = "$git_dir" ] &&
      [ "$(git -C "$worktree" rev-parse --path-format=absolute --git-common-dir)" = "$git_dir" ] ||
      fail "checkout belongs to a different Git repository"
    if [ "$operation" = cleanup ]; then
      git worktree remove --force "$worktree"
      rm "$container/project"
      rmdir "$container"
      exit 0
    fi

    cd -P -- "$worktree"
    # An install empties node_modules, also when it is a link to a folder somewhere else.
    outside=$(find . -type l -exec bash -c '
      root=$1; shift
      for link; do
        [ -d "$link" ] || continue
        target=$(cd -P -- "$link" && pwd -P) || target=unreadable
        case "$target/" in "$root"/*) ;; *) printf "%q " "$link" ;; esac
      done' check-links "$(pwd -P)" {} +) || fail "could not check the links in the checkout"
    [ -z "$outside" ] || fail "links point outside the checkout: ${outside% }. Use exact-head check evidence"
    if [ -f pnpm-lock.yaml ]; then
      clean pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile
    elif [ -f yarn.lock ]; then
      fail "Yarn configuration may load project plugins. Use exact-head check evidence"
    elif [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then
      clean npm ci --ignore-scripts --git=git
    elif [ -f bun.lock ] || [ -f bun.lockb ]; then
      clean bun install --frozen-lockfile --ignore-scripts
    else
      fail "no supported lockfile, so dependencies could not be checked"
    fi
    ;;
esac
