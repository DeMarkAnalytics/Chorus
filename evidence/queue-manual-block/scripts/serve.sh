#!/bin/bash
# usage: serve.sh [admin-user-uuid]   -> (re)starts next start on :8773 for the task worktree
wt=/home/dev/worktrees/queue-manual-block
for p in $(pgrep -f "next-server|next start"); do [ "$(readlink /proc/$p/cwd 2>/dev/null)" = "$wt" ] && kill $p; done
sleep 1
cd $wt && CHORUS_AGENT_DASHBOARD_ADMINS="$1" SWC_NATIVE_BINDING_CACHE=/home/dev/.swc-native-cache setsid nohup npx next start --port 8773 > /home/dev/design-gen/qmb/serve.log 2>&1 &
sleep 8; tail -5 /home/dev/design-gen/qmb/serve.log
