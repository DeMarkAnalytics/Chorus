#!/bin/bash
# usage: start.sh — starts the built app of the worktree on port 8779 (throwaway), for the screen check of task 04d6c555.
# Needs the database container marvin-cpd-pg. Stop the server with: kill $(cat /home/dev/design-gen/cpd/app/server.pid)
DIR=/home/dev/design-gen/cpd/app
WT=/home/dev/worktrees/colors-proposals-docs
cd "$WT" || exit 1
ulimit -c 0
export SWC_NATIVE_BINDING_CACHE=/home/dev/.swc-native-cache
setsid nohup node node_modules/next/dist/bin/next start --port 8779 > /tmp/cpd-app-server.log 2>&1 &
sleep 10
for p in $(pgrep -f "next-server|next/dist/bin/next start --port 8779"); do [ "$(readlink /proc/$p/cwd)" = "$WT" ] && echo $p; done > "$DIR/server.pid"
cat "$DIR/server.pid"; tail -3 /tmp/cpd-app-server.log
