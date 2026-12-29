#!/bin/bash
# Starts the local test server from the built worktree, with the stand-in for GitHub loaded before it.
# The Git host connection is on when /tmp/sets-e2e/company holds the company's UUID.
set -euo pipefail
WT=${WT:-/home/dev/worktrees/task-sets}
WORK=${WORK:-/tmp/sets-e2e}
PORT=${PORT:-8772}
DIR=$(cd "$(dirname "$0")" && pwd)
[ -f "$WORK/github.json" ] || echo '{}' > "$WORK/github.json"
if [ ! -f "$WORK/token" ]; then (umask 077; echo "github_pat_$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')" > "$WORK/token"); fi
cd "$WT"
ulimit -c 0
export SWC_NATIVE_BINDING_CACHE=/home/dev/.swc-native-cache
export NODE_OPTIONS="--import $DIR/fake-github.mjs"
export FAKE_GITHUB_STATE="$WORK/github.json" FAKE_GITHUB_LOG="${FAKE_GITHUB_LOG:-$WORK/github.log}"
if [ -f "$WORK/company" ] && [ -z "${NO_HOST:-}" ]; then
  export GIT_HOST_GITHUB_TOKEN="$(cat "$WORK/token")" GIT_HOST_COMPANY_UUID="$(cat "$WORK/company")"
fi
setsid nohup node node_modules/next/dist/bin/next start --port "$PORT" > "$WORK/server.log" 2>&1 &
echo $! > "$WORK/server.pid"
echo "started, pid $(cat "$WORK/server.pid")"
