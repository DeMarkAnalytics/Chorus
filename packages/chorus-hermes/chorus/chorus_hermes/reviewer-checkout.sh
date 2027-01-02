#!/usr/bin/env bash
# Task and code reviewers use this limited interface where the host restricts shell commands.
# The helper never installs into, switches, or deletes the project checkout.
set -euo pipefail

fail() { printf '%s\n' "Reviewer checkout: $*" >&2; exit 1; }
# The working folder can hold files of the reviewed change. One that looks like a bare repository
# must not bring its own Git settings, because they can name programs.
git() { command git -c safe.bareRepository=explicit "$@"; }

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

    # These files can make an install run programs or change other folders, also with scripts
    # switched off. So they must be the same as on the default branch, which was reviewed.
    default=$(git ls-remote --symref origin HEAD | sed -n 's|^ref: refs/heads/\(.*\)[[:space:]]HEAD$|\1|p')
    [ -n "$default" ] || fail "could not read the default branch"
    head=$(git -C "$worktree" rev-parse HEAD)
    base=$(git merge-base "refs/remotes/origin/$default" "$head") || fail "no common commit with the default branch"
    git rev-list --first-parent "refs/remotes/origin/$default" | grep -x "$base" >/dev/null ||
      fail "the change starts from a commit that was never the newest of the default branch. Use exact-head check evidence"
    changed=$(git diff-tree -r --no-renames --name-only "$base" "$head" -- \
      ':(top,icase,glob)**/package.json' ':(top,icase,glob)**/package.json5' ':(top,icase,glob)**/package.yaml' ':(top,icase,glob)**/package-lock.json' ':(top,icase,glob)**/npm-shrinkwrap.json' \
      ':(top,icase,glob)**/pnpm-*' ':(top,icase,glob)**/.pnpm*' ':(top,icase,glob)**/bun.lock*' ':(top,icase,glob)**/bunfig.toml' \
      ':(top,icase,glob)**/.npmrc' ':(top,icase,glob)**/.env*' ':(top,icase,glob)**/.corepack.env' ':(top,icase,glob)**/*.patch' \
      ':(top,icase,glob)**/patches/**' ':(top,icase,glob)**/node_modules/**' \
      ':(top,icase,glob)**/.tool-versions' ':(top,icase,glob)**/.nvmrc' ':(top,icase,glob)**/.node-version' \
      ':(top,icase,glob)**/mise*.toml' ':(top,icase,glob)**/.mise*' ':(top,icase,glob)**/.mise*/**' ':(top,icase,glob)**/mise/**') || fail "could not compare the package files"
    links=$(git diff-tree -r --no-renames "$base" "$head" | awk '$2 == "120000" || $2 == "160000"') || fail "could not compare the links"
    [ -z "$changed$links" ] || fail "the change touches package files, package manager settings or links. Use exact-head check evidence"

    # A Mac can take another character for a letter of a name above, like the Kelvin sign for "k".
    odd=$(git diff-tree -r -z --no-renames --diff-filter=d --name-only "$base" "$head" | LC_ALL=C tr -d '\000 -~' | wc -c) || fail "could not compare the file names"
    [ "$odd" -eq 0 ] || fail "the change has a file name that is not plain ASCII. Use exact-head check evidence"

    # An install would follow an older folder link too, and could change files outside the checkout.
    root=$(cd -P -- "$worktree" && pwd)
    tab=$(printf '\t')
    git -C "$worktree" ls-tree -r -z HEAD | {
      LC_ALL=C # In a UTF-8 locale a cut-off character in a name hides the end of its entry.
      while IFS= read -r -d '' entry; do
        case "$entry" in 120000\ *) ;; *) continue ;; esac
        link=${entry#*$tab}
        target=$(cd -P -- "$worktree/$link" 2>/dev/null && pwd) || continue
        case "$target/" in "$root"/*) ;; *) fail "the checkout has a link that leads out of the checkout. Use exact-head check evidence" ;; esac
      done
    } || exit 1

    # Without relative entries, so that no file of the checkout stands in for a program.
    path=""
    while IFS= read -r -d : entry; do
      case "$entry" in /*) path="${path:+$path:}$entry" ;; esac
    done <<< "$PATH:"
    export PATH="$path" CI=true
    cd -P -- "$worktree"
    if [ -f pnpm-lock.yaml ]; then
      pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile
    elif [ -f yarn.lock ]; then
      fail "Yarn configuration may load project plugins. Use exact-head check evidence"
    elif [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then
      npm ci --ignore-scripts
    elif [ -f bun.lock ] || [ -f bun.lockb ]; then
      bun install --frozen-lockfile --ignore-scripts
    else
      fail "no supported lockfile, so dependencies could not be checked"
    fi
    ;;
esac
