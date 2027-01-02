#!/bin/bash
# usage: start.sh — starts the built app of the worktree on port 8778 (throwaway), for the screen check of task 7ca6779f.
# Needs the database container marvin-coltasks-pg. Stop the server with: kill $(cat /home/dev/design-gen/coltasks/app/server.pid)
DIR=/home/dev/design-gen/coltasks/app
WT=/home/dev/worktrees/colors-tasks-graphs
cd "$WT" || exit 1
ulimit -c 0
export SWC_NATIVE_BINDING_CACHE=/home/dev/.swc-native-cache
setsid nohup node node_modules/next/dist/bin/next start --port 8778 > /tmp/coltasks-app-server.log 2>&1 &
sleep 10
for p in $(pgrep -f "next-server|next/dist/bin/next start --port 8778"); do [ "$(readlink /proc/$p/cwd)" = "$WT" ] && echo $p; done > "$DIR/server.pid"
cat "$DIR/server.pid"; tail -3 /tmp/coltasks-app-server.log
