#!/usr/bin/env bash
# daemon.sh start | stop : the real daemon of the checkout for the agent Quinn, with its own HOME
W=/tmp/riker-c3a2d267
pids() { for p in $(pgrep -f 'chorus.mjs daemon --chorus-only --cwd /tmp/riker-c3a2d267/demo'); do [ "$(readlink /proc/$p/cwd)" = $W/demo ] && echo $p; done; }
if [ "$1" = stop ]; then for p in $(pids); do kill $p; done; for i in 1 2 3 4 5 6 7 8; do [ -z "$(pids)" ] && break; sleep 0.5; done; echo "running: $(pids)"; exit; fi
KEY=$(node -p "JSON.parse(require('fs').readFileSync('$W/state.json')).keys.Quinn")
cd $W/demo && env -u CHORUS_AGENT_PROFILE -u CHORUS_DAEMON_HEADLESS -u CLAUDE_CODE_SESSION_ID HOME=$W/home-quinn STUB_WAKES=$W/wakes CHORUS_CLAUDE_PATH=$W/claude-stub.mjs CHORUS_URL=http://localhost:8693 CHORUS_API_KEY="$KEY" setsid node <checkout>/chorus.mjs daemon --chorus-only --cwd $W/demo --browse-root $W/demo >> $W/logs/daemon.log 2>&1 < /dev/null &
for i in $(seq 1 16); do sleep 0.5; tail -2 $W/logs/daemon.log | grep -q 'uploaded (0 active)' && break; done; echo "running: $(pids)"; tail -2 $W/logs/daemon.log
