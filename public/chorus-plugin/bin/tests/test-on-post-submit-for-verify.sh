#!/usr/bin/env bash
# test-on-post-submit-for-verify.sh — the task reminder after chorus_submit_for_verify
# in the Claude, Codex / TRAE and Kiro hooks. (Antigravity: scripts/test-syntax.sh;
# Hermes, Pi and dsh: their own test suites.)
#
# A design task is verified only after its proposal is approved:
#   design-draft, design-pending     -> says to check the design and wait, never to verify
#   design-approved, build-*, quick  -> the usual reminder, without a word about design
#   no-task, no-proposal             -> a read failed: the usual reminder plus the exception
#   hang (Codex / TRAE)              -> the same, before hooks.json's 10 s limit
#
# Each hook runs in a sandbox beside a fake Chorus caller; CHORUS_FIXTURE picks the answers.
# Bash 3.2 compatible.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
SANDBOX=$(mktemp -d)
trap 'rm -rf "$SANDBOX"' EXIT
mkdir -p "$SANDBOX/claude" "$SANDBOX/codex" "$SANDBOX/kiro"
NAME=on-post-submit-for-verify.sh
cp "$REPO_ROOT/public/chorus-plugin/bin/$NAME" "$SANDBOX/claude/"
cp "$REPO_ROOT/public/kiro-plugin/bin/$NAME" "$SANDBOX/kiro/"
cp "$REPO_ROOT/plugins/chorus/hooks/$NAME" "$REPO_ROOT/plugins/chorus/hooks/hook-output.sh" \
  "$REPO_ROOT/plugins/chorus/hooks/hook-runtime.sh" "$SANDBOX/codex/"

# Codex shape: chorus-mcp-call.sh <tool> <json>.
cat > "$SANDBOX/codex/chorus-mcp-call.sh" <<'SHIM'
#!/usr/bin/env bash
printf '%s\n' "$1" >> "$CHORUS_CALLS"
case "$CHORUS_FIXTURE:$1" in
  hang:*) exec sleep 30 ;;
  no-task:*|no-proposal:chorus_get_proposal) echo "Chorus is down"; exit 1 ;;
  design-*:chorus_get_task|no-proposal:chorus_get_task) echo '{"uuid":"task-1","isDesign":true,"proposalUuid":"prop-1"}' ;;
  build-*:chorus_get_task) echo '{"uuid":"task-1","isDesign":false,"proposalUuid":"prop-1"}' ;;
  quick:chorus_get_task) echo '{"uuid":"task-1","proposalUuid":null}' ;;
  *:chorus_get_proposal) printf '{"uuid":"prop-1","status":"%s"}' "${CHORUS_FIXTURE#*-}" ;;
  *) exit 1 ;;
esac
SHIM
# Claude and Kiro shape: chorus-api.sh mcp-tool <tool> <json> | hook-output "" <context> <event>.
cat > "$SANDBOX/claude/chorus-api.sh" <<'SHIM'
#!/usr/bin/env bash
cmd="$1"; shift
case "$cmd" in
  mcp-tool) exec "$(dirname "$0")/../codex/chorus-mcp-call.sh" "$@" ;;
  hook-output) jq -n --arg ac "$2" --arg hen "$3" '{hookSpecificOutput:{hookEventName:$hen, additionalContext:$ac}}' ;;
esac
SHIM
cp "$SANDBOX/claude/chorus-api.sh" "$SANDBOX/kiro/"
chmod +x "$SANDBOX"/*/*.sh

PASS=0
FAIL=0
same() { # <label> <expected> <actual>
  if [ "$2" = "$3" ]; then
    PASS=$((PASS + 1)); echo "  PASS  $1"
  else
    FAIL=$((FAIL + 1)); echo "  FAIL  $1: expected '$2', got '$3'"
  fi
}
check() { # <label> <has|lacks> <text> <reminder>
  local found=lacks
  case "$4" in *"$3"*) found=has ;; esac
  same "$1 ('$3')" "$2" "$found"
}

EVENT='{"session_id":"s1","tool_name":"chorus_submit_for_verify","tool_input":{"taskUuid":"task-1"},"tool_response":{"title":"Task 1"}}'
reminder() { # <variant> <fixture> -> the text the agent sees
  local dir="$1" runtime=codex out
  if [ "$dir" = trae ]; then dir=codex; runtime=trae; fi
  : > "$SANDBOX/calls"
  out=$(printf '%s' "$EVENT" | env -i HOME="$SANDBOX" PATH="$PATH" CHORUS_FIXTURE="$2" CHORUS_CALLS="$SANDBOX/calls" \
    CLAUDE_PLUGIN_OPTION_MAXTASKREVIEWROUNDS="${3:-3}" CHORUS_MAX_TASK_REVIEW_ROUNDS="${3:-3}" \
    CHORUS_HOOK_RUNTIME="$runtime" "$BASH" "$SANDBOX/$dir/$NAME")
  if [ "$dir" = kiro ]; then printf '%s' "$out"; else printf '%s' "$out" | jq -r '.hookSpecificOutput.additionalContext'; fi
}

for v in claude codex trae kiro; do
  for f in design-draft design-pending; do
    text=$(reminder "$v" "$f")
    check "$f [$v]: asks for the review" has "task-reviewer" "$text"
    check "$f [$v]: says not to verify now" has "Do NOT verify the task now" "$text"
    check "$f [$v]: says to check the design" has "Check the design against the task" "$text"
    check "$f [$v]: says to wait for the approval" has "wait for the proposal's approval" "$text"
    check "$f [$v]: never names the verify call" lacks "chorus_admin_verify_task" "$text"
    check "$f [$v]: never says to proceed" lacks "roceed to" "$text"
    check "$f [$v]: a FAIL is still reopened" has "chorus_admin_reopen_task" "$text"
  done
  usual=$(reminder "$v" build-approved)
  check "build-approved [$v]: requests review through Chorus" has "chorus_request_review" "$usual"
  check "build-approved [$v]: routed cap is separate" has 'Chorus requests are capped at three rounds' "$usual"
  if [ "$v" = claude ] || [ "$v" = kiro ]; then
    unlimited=$(reminder "$v" build-approved 0)
    check "unlimited [$v]: preserves zero for local fallback" has 'Local round setting: 0 (0 means unlimited for local fallback)' "$unlimited"
    check "unlimited [$v]: keeps the Chorus cap" has 'Chorus requests are capped at three rounds' "$unlimited"
  fi
  check "build-approved [$v]: ends the turn after remote delivery" has 'On `requested`, end the turn' "$usual"
  check "build-approved [$v]: documents older-server fallback" has 'older server requires `reviewerUuid`' "$usual"
  check "build-approved [$v]: names the verify call" has "chorus_admin_verify_task" "$usual"
  check "build-approved [$v]: no word about design" lacks "design" "$usual"
  check "build-approved [$v]: does not read the proposal" lacks "chorus_get_proposal" "$(cat "$SANDBOX/calls")"
  for f in build-draft design-approved quick; do
    same "$f [$v]: the usual reminder" "$usual" "$(reminder "$v" "$f")"
  done
  for f in no-task no-proposal; do
    text=$(reminder "$v" "$f")
    check "$f [$v]: names the verify call" has "chorus_admin_verify_task" "$text"
    check "$f [$v]: states the exception" has "whose proposal is not approved yet, do NOT verify it after a PASS" "$text"
  done
done

# Codex waits until stdout and stderr both close, so the pipe here holds both.
started=$SECONDS
text=$(reminder codex hang 2>&1)
check "hang [codex]: states the exception" has "whose proposal is not approved yet, do NOT verify it after a PASS" "$text"
same "hang [codex]: answers within 9 s" yes "$([ $((SECONDS - started)) -le 9 ] && echo yes || echo no)"

# The real Codex caller over a fake curl, on a server that returns no session id (Bash 3.2 crashed here).
mkdir -p "$SANDBOX/curl"
cat > "$SANDBOX/curl/curl" <<'SHIM'
#!/usr/bin/env bash
case "$*" in
  *chorus_get_task*) echo '{"result":{"content":[{"text":"{\"uuid\":\"task-1\",\"isDesign\":true,\"proposalUuid\":\"prop-1\"}"}]}}' ;;
  *chorus_get_proposal*) echo '{"result":{"content":[{"text":"{\"status\":\"draft\"}"}]}}' ;;
esac
SHIM
chmod +x "$SANDBOX/curl/curl"
cp "$REPO_ROOT/plugins/chorus/hooks/chorus-mcp-call.sh" "$SANDBOX/codex/"
text=$(printf '%s' "$EVENT" | env -i HOME="$SANDBOX" PATH="$SANDBOX/curl:$PATH" CHORUS_MCP_NO_CLI=1 CHORUS_URL=http://chorus.test \
  CHORUS_API_KEY=cho_test CHORUS_HOOK_RUNTIME=codex "$BASH" "$SANDBOX/codex/$NAME")
check "real caller [codex]: says not to verify now" has "Do NOT verify the task now" "$text"

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
