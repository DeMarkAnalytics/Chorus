#!/usr/bin/env bash
# hook.sh <hook script> <tool_input json> : runs a Claude Code hook of the checkout as Author, prints what the agent would read
W=/tmp/riker-c3a2d267; KEY=$(node -p "JSON.parse(require('fs').readFileSync('$W/state.json')).keys['${3:-Author}']")
printf '{"session_id":"test-hook","tool_input":%s,"tool_response":{}}' "$2" | env -u CHORUS_AGENT_PROFILE HOME=$W/home-hook CLAUDE_PROJECT_DIR=$W/demo CHORUS_URL=http://localhost:8693 CHORUS_API_KEY=$KEY bash <checkout>/public/chorus-plugin/bin/$1.sh | jq -r '.hookSpecificOutput.additionalContext // .'
