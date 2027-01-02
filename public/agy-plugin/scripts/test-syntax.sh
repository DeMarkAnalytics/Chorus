#!/usr/bin/env bash
# test-syntax.sh — Bash 3.2 test harness for the Chorus agy plugin hooks.
#
#   1. `bash -n` every scripts/*.sh, and grep for Bash 4+ constructs.
#   2. Contract: every real agy hook payload captured in tests/fixtures (T1,
#      agy 1.5.25) is fed to its hook with Chorus UNREACHABLE; stdout must be ONE
#      valid JSON object and the exit code 0 — with jq on PATH and without it.
#   3. Behaviour, against a fake `chorus` CLI on PATH (logs every MCP call):
#      SessionStart main/sub injection, reviewer reminders, sub-agent session
#      open/close, the chorus permission posture, JSON escaping.
#
# Usage:
#   /bin/bash public/agy-plugin/scripts/test-syntax.sh   # macOS system bash 3.2
#   bash public/agy-plugin/scripts/test-syntax.sh
# Requires jq for the payload assertions (the hooks themselves do not).

set -u

DIR="$(cd "$(dirname "$0")" && pwd)"
FIX="$DIR/tests/fixtures"
PASS=0
FAIL=0
FAILED=""
WORK="$(mktemp -d "${TMPDIR:-/tmp}/agy-plugin-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

echo "Using: $BASH ($("$BASH" --version | head -1))"
echo ""

ok()   { printf "  PASS  %s\n" "$1"; PASS=$((PASS + 1)); }
bad()  { printf "  FAIL  %s\n" "$1"; [ -n "${2:-}" ] && printf '        %s\n' "$2"; FAIL=$((FAIL + 1)); FAILED="$FAILED|$1"; }
check() { local label="$1"; shift; if "$@"; then ok "$label"; else bad "$label"; fi; }

if ! command -v jq >/dev/null 2>&1; then
  echo "FATAL: jq is required by this test harness (the hooks themselves do not need it)" >&2
  exit 1
fi

# ---------------------------------------------------------------- 1. syntax
echo "--- bash -n parse check + Bash 4+ construct scan ---"
for f in "$DIR"/*.sh; do
  base=$(basename "$f")
  if "$BASH" -n "$f" 2>"$WORK/parse-err"; then
    ok "parse $base"
  else
    bad "parse $base" "$(head -3 "$WORK/parse-err")"
  fi
  # Strip comments, then look for Bash 4+ only syntax (CLAUDE.md pitfall #10).
  if sed 's/#.*$//' "$f" | grep -n -E '\$\{[A-Za-z_][A-Za-z0-9_]*(,,|\^\^)|declare -A|readarray|mapfile|\|&|&>>|\$\{[A-Za-z_]+\[-1\]' >"$WORK/b4" 2>/dev/null; then
    bad "bash3.2 constructs $base" "$(head -2 "$WORK/b4")"
  else
    ok "bash3.2 constructs $base"
  fi
done
echo ""

hook_for() {
  case "$1" in
    SessionStart)   echo on-session-start.sh ;;
    PreToolUse)     echo on-pre-tool.sh ;;
    PostToolUse)    echo on-post-tool.sh ;;
    PreInvocation)  echo on-pre-invocation.sh ;;
    PostInvocation) echo "" ;;
    Stop)           echo on-stop.sh ;;
  esac
}

# is_one_json <file> — exactly one JSON object on stdout
is_one_json() {
  [ "$(jq -s 'length' "$1" 2>/dev/null)" = "1" ] && [ "$(jq -r 'type' "$1" 2>/dev/null)" = "object" ]
}

# A PATH without jq: symlinks to everything the hooks may call.
NOJQ_BIN="$WORK/nojq-bin"
mkdir -p "$NOJQ_BIN"
for t in bash sh cat grep sed awk tr mktemp mv rm mkdir date head tail cut sort ls sleep dirname basename curl wc chmod printf touch env uname find rmdir; do
  p=$(command -v "$t" 2>/dev/null) || continue
  case "$p" in /*) ln -s "$p" "$NOJQ_BIN/$t" ;; esac
done

# ---------------------------------------------------------------- 2. contract
echo "--- real agy payloads, Chorus unreachable (jq / no-jq) ---"
run_contract() {
  local mode="$1" f base ev hook out rc
  for f in "$FIX"/*.json; do
    base=$(basename "$f" .json)
    ev=${base%%-*}
    hook=$(hook_for "$ev")
    [ -n "$hook" ] || continue
    out="$WORK/out.json"
    if [ "$mode" = "nojq" ]; then
      env -i HOME="$WORK/home" PATH="$NOJQ_BIN" CHORUS_URL="http://127.0.0.1:9" CHORUS_API_KEY="cho_test" \
        CHORUS_MCP_NO_CLI=1 PLUGIN_DATA="$WORK/state-nojq" \
        "$BASH" "$DIR/$hook" <"$f" >"$out" 2>"$WORK/err"
    else
      env -i HOME="$WORK/home" PATH="$PATH" CHORUS_URL="http://127.0.0.1:9" CHORUS_API_KEY="cho_test" \
        CHORUS_MCP_NO_CLI=1 PLUGIN_DATA="$WORK/state-jq" \
        "$BASH" "$DIR/$hook" <"$f" >"$out" 2>"$WORK/err"
    fi
    rc=$?
    if [ "$rc" -eq 0 ] && is_one_json "$out"; then
      ok "[$mode] $base -> $hook"
    else
      bad "[$mode] $base -> $hook (rc=$rc)" "stdout: $(head -c 160 "$out") stderr: $(head -c 160 "$WORK/err")"
    fi
  done
}
mkdir -p "$WORK/home"
run_contract jq
run_contract nojq

# Chorus not configured at all -> still valid JSON, exit 0
out="$WORK/out.json"
env -i HOME="$WORK/home" PATH="$PATH" PLUGIN_DATA="$WORK/state-unconf" "$BASH" "$DIR/on-session-start.sh" \
  <"$FIX/SessionStart-1796482869546024639.json" >"$out" 2>/dev/null
check "unconfigured SessionStart emits a not-configured notice" sh -c "jq -e '.injectSteps[0].systemMessage.systemMessage | test(\"not configured\")' '$out' >/dev/null"
env -i HOME="$WORK/home" PATH="$PATH" PLUGIN_DATA="$WORK/state-unconf" "$BASH" "$DIR/on-pre-tool.sh" </dev/null >"$out" 2>/dev/null
check "empty stdin PreToolUse -> {\"decision\":\"allow\"}" sh -c "[ \"\$(jq -c . '$out')\" = '{\"decision\":\"allow\"}' ]"
echo ""

# ---------------------------------------------------------------- 3. behaviour (fake chorus CLI)
echo "--- behaviour with a fake chorus CLI ---"
MOCK_BIN="$WORK/mock-bin"
MOCK_DIR="$WORK/mock"
MOCK_LOG="$WORK/mock.log"
mkdir -p "$MOCK_BIN" "$MOCK_DIR"
: >"$MOCK_LOG"
cat >"$MOCK_BIN/chorus" <<'MOCK'
#!/usr/bin/env bash
if [ "${1:-}" = "--version" ]; then echo "0.25.0"; exit 0; fi
if [ "${1:-}" = "mcp" ] && [ "${2:-}" = "call" ]; then
  printf '%s %s\n' "$3" "${4:-}" >>"$MOCK_LOG"
  [ "$3" != chorus_create_session ] || sleep "${MOCK_CREATE_DELAY:-0}"
  [ "$3" != chorus_close_session ] || sleep "${MOCK_CLOSE_DELAY:-0}"
  [ "$3" != "${MOCK_SLOW:-}" ] || sleep 4
  # The CLI reports a refusal on stderr with exit code 1, the curl path of chorus-api.sh only as text.
  if [ "$3" = "${MOCK_REFUSE:-}" ]; then
    text="Session is active, only closed sessions can be reopened"
    [ "${MOCK_REFUSE_EXIT:-1}" = 0 ] || { echo "$text" >&2; exit 1; }
    echo "$text"; exit 0
  fi
  if [ -f "$MOCK_DIR/$3.json" ]; then cat "$MOCK_DIR/$3.json"; else echo '{}'; fi
  exit 0
fi
exit 2
MOCK
chmod 755 "$MOCK_BIN/chorus"
# The transport without the CLI: chorus-api.sh posts JSON-RPC with curl.
CURL_BIN="$WORK/curl-bin"; mkdir -p "$CURL_BIN"
cat >"$CURL_BIN/curl" <<'MOCK'
#!/usr/bin/env bash
out="" data=""
while [ "$#" -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; -d) data="$2"; shift ;; esac
  shift
done
case "$data" in *'"tools/call"'*) ;; *) exit 0 ;; esac
tool=$(printf '%s' "$data" | sed -n 's/.*"params":{"name":"\([a-z_]*\)".*/\1/p')
printf '%s %s\n' "$tool" "$data" >>"$MOCK_LOG"
text='{}'
if [ "$tool" = "${MOCK_REFUSE:-}" ]; then text="${MOCK_TEXT:-Session is active, only closed sessions can be reopened}"
elif [ -f "$MOCK_DIR/$tool.json" ]; then text=$(sed 's/"/\\"/g' "$MOCK_DIR/$tool.json"); fi
printf '{"result":{"content":[{"type":"text","text":"%s"}]},"jsonrpc":"2.0","id":2}' "$text" >"$out"
printf '200'
MOCK
chmod 755 "$CURL_BIN/curl"

SUB_SESSION="5e55e55e-0000-4000-8000-000000000001"
printf '%s' '{"agent":{"name":"agy-probe-agent","owner":{"uuid":"0wner000-0000-4000-8000-000000000000","name":"Owner \"Q\"","email":"o@example.com"},"permissions":{"task":["read","write"]}},"note":"tab\there back\\slash"}' >"$MOCK_DIR/chorus_checkin.json"
printf '{"uuid":"%s","name":"x"}' "$SUB_SESSION" >"$MOCK_DIR/chorus_create_session.json"
printf '{"uuid":"%s","status":"active"}' "$SUB_SESSION" >"$MOCK_DIR/chorus_reopen_session.json"
printf '{"uuid":"%s","status":"closed"}' "$SUB_SESSION" >"$MOCK_DIR/chorus_close_session.json"
printf '%s' '{"sessions":[]}' >"$MOCK_DIR/chorus_list_sessions.json"
printf '{"uuid":"%s","checkins":[{"taskUuid":"7a5c0000-0000-4000-8000-000000000009","checkoutAt":null}]}' "$SUB_SESSION" >"$MOCK_DIR/chorus_get_session.json"

STATE="$WORK/state-mock"
run_hook() {  # run_hook <script> <stdin-file> [VAR=value ...]
  local script="$1" input="$2"; shift 2
  env -i HOME="$WORK/home" PATH="$MOCK_BIN:$PATH" MOCK_DIR="$MOCK_DIR" MOCK_LOG="$MOCK_LOG" \
    CHORUS_URL="http://127.0.0.1:9" CHORUS_API_KEY="cho_test" PLUGIN_DATA="$STATE" "$@" \
    "$BASH" "$DIR/$script" <"$input" 2>"$WORK/err"
}
sysmsg() { jq -r '.injectSteps[0].systemMessage.systemMessage // empty' "$1"; }
calls()  { grep -c "^$1 " "$MOCK_LOG" 2>/dev/null || true; }

MAIN_START="$FIX/SessionStart-1796482869546024639.json"      # conv 02092f1f == root
SUB_START="$FIX/SessionStart-1796482883790463392.json"       # conv 40f1b7bb, root 02092f1f
SPAWN_POST="$FIX/PostToolUse-1796482883754737472.json"       # invoke_subagent -> 40f1b7bb
SUB_STOP="$FIX/Stop-1796482892111612225.json"                # 40f1b7bb fullyIdle true
MAIN_STOP_BUSY="$FIX/Stop-1796482886507805258.json"          # main fullyIdle false
MCP_POST="$FIX/PostToolUse-1796482879567769087.json"         # call_mcp_tool chorus_get_idea
PREINV="$FIX/PreInvocation-1796482879599400595.json"         # main conv
RUN_PRE="$FIX/PreToolUse-1796482922042735761.json"           # run_command
READ_PRE="$FIX/PreToolUse-1796482929901406592.json"          # read_file
MCP_PRE="$FIX/PreToolUse-1796482879489995417.json"           # call_mcp_tool chorus
SPAWN_PRE="$FIX/PreToolUse-1796482883714546542.json"         # invoke_subagent

# 3a. SessionStart (main) injects the checkin + spec mode
run_hook on-session-start.sh "$MAIN_START" >"$WORK/ss.json"
M=$(sysmsg "$WORK/ss.json")
check "main SessionStart: valid single JSON object" is_one_json "$WORK/ss.json"
check "main SessionStart: injects ## Checkin with the checkin payload" sh -c 'case "$1" in *"## Checkin"*agy-probe-agent*) exit 0;; esac; exit 1' _ "$M"
check "main SessionStart: injects ## Spec Mode / CHORUS_SPEC_MODE=" sh -c 'case "$1" in *"## Spec Mode"*"CHORUS_SPEC_MODE="*) exit 0;; esac; exit 1' _ "$M"
check "main SessionStart: escapes quotes, tabs and backslashes losslessly" sh -c 'case "$1" in *"Owner \\\"Q\\\""*) exit 0;; esac; exit 1' _ "$M"
check "main SessionStart: no headless section without CHORUS_DAEMON_HEADLESS" sh -c 'case "$1" in *"## Headless"*) exit 1;; esac; exit 0' _ "$M"
check "main SessionStart: called chorus_checkin once" [ "$(calls chorus_checkin)" = "1" ]
run_hook on-session-start.sh "$MAIN_START" >"$WORK/ss2.json"
check "main SessionStart: injects only once per conversation" [ "$(jq -c . "$WORK/ss2.json")" = "{}" ]
# headless variant (fresh conversation id)
jq -c '.conversationId = "11111111-2222-4333-8444-555555555555" | .rootConversationId = .conversationId' "$MAIN_START" >"$WORK/main-headless.json"
run_hook on-session-start.sh "$WORK/main-headless.json" CHORUS_DAEMON_HEADLESS=1 >"$WORK/ss3.json"
check "headless SessionStart: injects the headless guard" sh -c 'case "$1" in *"## Headless"*"Never call ask_question"*) exit 0;; esac; exit 1' _ "$(sysmsg "$WORK/ss3.json")"
# jq-free variant of the escaping path
env -i HOME="$WORK/home" PATH="$MOCK_BIN:$NOJQ_BIN" MOCK_DIR="$MOCK_DIR" MOCK_LOG="$WORK/nojq.log" \
  CHORUS_URL="http://127.0.0.1:9" CHORUS_API_KEY="cho_test" PLUGIN_DATA="$WORK/state-nojq2" \
  "$BASH" "$DIR/on-session-start.sh" <"$MAIN_START" >"$WORK/ss4.json" 2>/dev/null
check "no-jq SessionStart: escaped text identical to the jq path" sh -c 'is=$(jq -r ".injectSteps[0].systemMessage.systemMessage" "$1") && [ -n "$is" ] && [ "$is" = "$2" ]' _ "$WORK/ss4.json" "$M"

# 3b. invoke_subagent PostToolUse opens exactly one session; sub SessionStart joins it
: >"$MOCK_LOG"
run_hook on-pre-tool.sh "$SPAWN_PRE" >"$WORK/pre-spawn.json"
check "invoke_subagent PreToolUse: allow by default" [ "$(jq -r .decision "$WORK/pre-spawn.json")" = "allow" ]
run_hook on-post-tool.sh "$SPAWN_POST" >"$WORK/post-spawn.json"
check "invoke_subagent PostToolUse: outputs {}" [ "$(jq -c . "$WORK/post-spawn.json")" = "{}" ]
check "invoke_subagent PostToolUse: records the sub conversationId's session" [ "$(cat "$STATE/subs/40f1b7bb-2211-40de-a5d5-25ea1783fe7c/session" 2>/dev/null)" = "$SUB_SESSION" ]
check "invoke_subagent PostToolUse: session named after Role (TypeName self)" sh -c 'grep "^chorus_create_session " "$1" | grep -q "Probe Reply Agent"' _ "$MOCK_LOG"
check "invoke_subagent PostToolUse: does NOT close the session" [ "$(calls chorus_close_session)" = "0" ]
run_hook on-session-start.sh "$SUB_START" >"$WORK/sub.json"
S=$(sysmsg "$WORK/sub.json")
check "sub SessionStart: injects its Chorus session UUID" sh -c 'case "$1" in *"Your Chorus session UUID is: '"$SUB_SESSION"'"*) exit 0;; esac; exit 1' _ "$S"
check "sub SessionStart: the hand-over text states the design task exception" sh -c 'case "$1" in *"ACT ON VERDICT"*"For a design task (isDesign) whose proposal is not approved yet, do NOT verify after a PASS"*) exit 0;; esac; exit 1' _ "$S"
check "sub SessionStart: does NOT inject the full checkin" sh -c 'case "$1" in *"## Checkin"*) exit 1;; esac; exit 0' _ "$S"
check "sub SessionStart: no chorus_checkin call" [ "$(calls chorus_checkin)" = "0" ]
check "exactly one Chorus session created for the subagent" [ "$(calls chorus_create_session)" = "1" ]
run_hook on-pre-invocation.sh "$PREINV" >"$WORK/spawn-note.json"
check "spawn note delivered at the spawner's next PreInvocation" sh -c 'case "$1" in *"Sub-agent Spawn"*) exit 0;; esac; exit 1' _ "$(sysmsg "$WORK/spawn-note.json")"
run_hook on-stop.sh "$MAIN_STOP_BUSY" >"$WORK/stop-busy.json"
check "main Stop fullyIdle=false: no-op" sh -c '[ "$(jq -c . "$1")" = "{}" ] && [ "$(grep -c chorus_close_session "$2")" = "0" ]' _ "$WORK/stop-busy.json" "$MOCK_LOG"
run_hook on-stop.sh "$SUB_STOP" >"$WORK/stop-sub.json"
check "sub Stop fullyIdle=true: outputs {}" [ "$(jq -c . "$WORK/stop-sub.json")" = "{}" ]
check "sub Stop fullyIdle=true: checks out open task" sh -c 'grep "^chorus_session_checkout_task " "$1" | grep -q 7a5c0000' _ "$MOCK_LOG"
check "sub Stop fullyIdle=true: closes the sub session" sh -c 'grep "^chorus_close_session " "$1" | grep -q "'"$SUB_SESSION"'"' _ "$MOCK_LOG"
check "sub Stop: session marked closed" [ "$(cat "$STATE/subs/40f1b7bb-2211-40de-a5d5-25ea1783fe7c/status")" = "closed" ]
# re-awakened subagent -> PreInvocation reopens the same session
jq -c '.conversationId = "40f1b7bb-2211-40de-a5d5-25ea1783fe7c"' "$PREINV" >"$WORK/sub-preinv.json"
run_hook on-pre-invocation.sh "$WORK/sub-preinv.json" >/dev/null
check "re-awakened subagent: PreInvocation reopens its session" sh -c 'grep "^chorus_reopen_session " "$1" | grep -q "'"$SUB_SESSION"'"' _ "$MOCK_LOG"

# 3c. reviewer reminders (queued at PostToolUse, injected at the next PreInvocation)
PROP="9f0c0000-0000-4000-8000-0000000000a1"
TASK="7a5c0000-0000-4000-8000-0000000000b2"
jq -c --arg p "$PROP" '.toolCall.args.ToolName = "chorus_pm_submit_proposal" | .toolCall.args.Arguments = ("{'"'"'proposalUuid'"'"': '"'"'" + $p + "'"'"'}") | .result = "{\"uuid\":\"x\",\"title\":\"Probe proposal\"}"' "$MCP_POST" >"$WORK/post-prop.json"
run_hook on-post-tool.sh "$WORK/post-prop.json" >"$WORK/o.json"
check "submit_proposal PostToolUse (Python-repr Arguments): outputs {}" [ "$(jq -c . "$WORK/o.json")" = "{}" ]
run_hook on-pre-invocation.sh "$PREINV" >"$WORK/rem1.json"
R=$(sysmsg "$WORK/rem1.json")
check "proposal reminder: names chorus-proposal-reviewer + proposal uuid + title" sh -c 'case "$1" in *"Proposal Submitted for Review"*"'"$PROP"'"*) case "$1" in *chorus-proposal-reviewer*"Probe proposal"*|*"Probe proposal"*chorus-proposal-reviewer*) exit 0;; esac;; esac; exit 1' _ "$R"
run_hook on-pre-invocation.sh "$PREINV" >"$WORK/rem1b.json"
check "reminder is injected only once" [ "$(jq -c . "$WORK/rem1b.json")" = "{}" ]

jq -c --arg t "$TASK" '.toolCall.name = "mcp_chorus_chorus_submit_for_verify" | .toolCall.args = {taskUuid: $t, summary: "done"}' "$MCP_POST" >"$WORK/post-sfv.json"
run_hook on-post-tool.sh "$WORK/post-sfv.json" >/dev/null
run_hook on-pre-invocation.sh "$PREINV" >"$WORK/rem2.json"
check "submit_for_verify (eager mcp_chorus_*): task-reviewer reminder" sh -c 'case "$1" in *"Task Submitted for Verification"*"'"$TASK"'"*chorus-task-reviewer*) exit 0;; esac; exit 1' _ "$(sysmsg "$WORK/rem2.json")"

jq -c --arg t "$TASK" '.toolCall.args.ToolName = "chorus_submit_for_verify" | .toolCall.args.Arguments = {taskUuid: $t} | .error = "boom"' "$MCP_POST" >"$WORK/post-err.json"
run_hook on-post-tool.sh "$WORK/post-err.json" >/dev/null
run_hook on-pre-invocation.sh "$PREINV" >"$WORK/rem-err.json"
check "failed tool call (error set): no reminder" [ "$(jq -c . "$WORK/rem-err.json")" = "{}" ]

IDEA="1dea0000-0000-4000-8000-0000000000c3"
PROJ="be0e0000-0000-4000-8000-0000000000d4"
mock_task() { # <isDesign: true|false>
  printf '{"uuid":"%s","isDesign":%s,"proposalUuid":"%s","project":{"uuid":"%s"}}' "$TASK" "$1" "$PROP" "$PROJ" >"$MOCK_DIR/chorus_get_task.json"
}
mock_task false
mock_proposal() { # <status>
  printf '{"uuid":"%s","status":"%s","inputType":"idea","inputUuids":["%s"],"description":"x"}' "$PROP" "$1" "$IDEA" >"$MOCK_DIR/chorus_get_proposal.json"
}
mock_proposal approved
printf '{"uuid":"%s","derivedStatus":"done"}' "$IDEA" >"$MOCK_DIR/chorus_get_idea.json"
printf '%s' '{"total":1,"tasks":[{"status":"done"}]}' >"$MOCK_DIR/chorus_list_tasks.json"
printf '%s' '{"total":0,"documents":[]}' >"$MOCK_DIR/chorus_get_documents.json"
# A submitted design task waits for its proposal's approval; every other task keeps its reminder.
submit_reminder() { # <file>
  run_hook on-post-tool.sh "$WORK/post-sfv.json" >/dev/null
  run_hook on-pre-invocation.sh "$PREINV" >"$1"
  sysmsg "$1"
}
says_verify() { case "$1" in *"Only the authorized verifier marks AC and calls chorus_admin_verify_task"*"Follow the same verification gate"*) return 0;; esac; return 1; }
says_wait() { case "$1" in *"Do NOT verify the task now"*"wait for the proposal's approval"*) return 0;; esac; return 1; }
names_design() { case "$1" in *"design task"*) return 0;; esac; return 1; }
not() { ! "$@"; }
S=$(submit_reminder "$WORK/rem-sfv.json")
check "submit_for_verify (other task): says to verify after a PASS" says_verify "$S"
check "submit_for_verify (other task): no word about design" not names_design "$S"
mock_task true
S=$(submit_reminder "$WORK/rem-sfv.json")
check "submit_for_verify (design task, approved proposal): says to verify after a PASS" says_verify "$S"
check "submit_for_verify (design task, approved proposal): no exception" not names_design "$S"
for status in draft pending; do
  mock_proposal "$status"
  S=$(submit_reminder "$WORK/rem-sfv.json")
  check "submit_for_verify (design task, $status proposal): says to wait" says_wait "$S"
  check "submit_for_verify (design task, $status proposal): never says to verify" not says_verify "$S"
done
rm "$MOCK_DIR/chorus_get_task.json"
S=$(submit_reminder "$WORK/rem-sfv.json")
check "submit_for_verify (task can't be read): states the exception" names_design "$S"
check "submit_for_verify (task can't be read): keeps the reminder" says_verify "$S"
mock_task false
mock_proposal approved

jq -c --arg t "$TASK" '.toolCall.args.ToolName = "chorus_admin_verify_task" | .toolCall.args.Arguments = {taskUuid: $t}' "$MCP_POST" >"$WORK/post-verify.json"
run_hook on-post-tool.sh "$WORK/post-verify.json" >/dev/null
run_hook on-pre-invocation.sh "$PREINV" >"$WORK/rem3.json"
V=$(sysmsg "$WORK/rem3.json")
check "admin_verify_task (last task): code-review gateway via chorus-code-reviewer" sh -c 'case "$1" in *"Code-Review Gateway Trigger"*"'"$IDEA"'"*chorus-code-reviewer*) exit 0;; esac; exit 1' _ "$V"
check "admin_verify_task (last task): idea-completion report reminder" sh -c 'case "$1" in *"Idea-Completion Report Trigger"*) exit 0;; esac; exit 1' _ "$V"
# Both the routed instructions and the local reviewer prompt use the effective cap.
for setting in 0 2 5; do
  expected=3
  [ "$setting" != 2 ] || expected=2
  for event in prop sfv verify; do
    run_hook on-post-tool.sh "$WORK/post-$event.json" \
      CHORUS_MAX_PROPOSAL_REVIEW_ROUNDS="$setting" \
      CHORUS_MAX_TASK_REVIEW_ROUNDS="$setting" \
      CHORUS_MAX_CODE_REVIEW_ROUNDS="$setting" >/dev/null
    run_hook on-pre-invocation.sh "$PREINV" >"$WORK/rem-rounds.json"
    reminder=$(sysmsg "$WORK/rem-rounds.json")
    check "$event reminder: review setting $setting renders cap $expected" \
      sh -c 'case "$1" in *"If the round exceeds $2"*) exit 0;; esac; exit 1' _ "$reminder" "$expected"
    if [ "$event" = verify ]; then
      fallback="maximum of $expected rounds"
    else
      fallback="Max review rounds: $expected."
    fi
    check "$event reminder: local fallback uses cap $expected for setting $setting" \
      sh -c 'case "$1" in *"$2"*) exit 0;; esac; exit 1' _ "$reminder" "$fallback"
  done
done
# A design task verified early is the only task of a draft or pending proposal: no reminder,
# even while the server still reports the idea "done".
mock_task true
for status in draft pending; do
  mock_proposal "$status"
  run_hook on-post-tool.sh "$WORK/post-verify.json" >/dev/null
  run_hook on-pre-invocation.sh "$PREINV" >"$WORK/rem-design.json"
  check "admin_verify_task (design task, only task of a $status proposal): no reminder" [ "$(jq -c . "$WORK/rem-design.json")" = "{}" ]
done
# The idea of a design task still waits for the final review of its shared branch.
mock_proposal approved
cp "$MOCK_DIR/chorus_get_idea.json" "$WORK/idea-before.json"
for missing in '["final_review"]' '[]'; do
  printf '{"uuid":"%s","derivedStatus":"done","reviewGroups":[{"branch":"feature/one","tasks":{"finished":2,"total":2},"missing":%s}]}' "$IDEA" "$missing" >"$MOCK_DIR/chorus_get_idea.json"
  run_hook on-post-tool.sh "$WORK/post-verify.json" >/dev/null
  run_hook on-pre-invocation.sh "$PREINV" >"$WORK/rem-design-group.json"
  if [ "$missing" = '[]' ]; then
    check "admin_verify_task (design task, shared branch reviewed): report reminder" sh -c 'case "$1" in *"Idea-Completion Report Trigger"*) exit 0;; esac; exit 1' _ "$(sysmsg "$WORK/rem-design-group.json")"
  else
    check "admin_verify_task (design task, final review missing): no reminder" [ "$(jq -c . "$WORK/rem-design-group.json")" = "{}" ]
  fi
done
mv "$WORK/idea-before.json" "$MOCK_DIR/chorus_get_idea.json"
# A task that is not a design task keeps its reminders on a draft proposal.
mock_task false
mock_proposal draft
run_hook on-post-tool.sh "$WORK/post-verify.json" >/dev/null
run_hook on-pre-invocation.sh "$PREINV" >"$WORK/rem-build.json"
check "admin_verify_task (other task of a draft proposal): reminders kept" sh -c 'case "$1" in *"Code-Review Gateway Trigger"*"Idea-Completion Report Trigger"*) exit 0;; esac; exit 1' _ "$(sysmsg "$WORK/rem-build.json")"
mock_proposal approved
printf '{"uuid":"%s","derivedStatus":"building"}' "$IDEA" >"$MOCK_DIR/chorus_get_idea.json"
printf '%s' '{"total":2,"tasks":[{"status":"done"},{"status":"open"}]}' >"$MOCK_DIR/chorus_list_tasks.json"
run_hook on-post-tool.sh "$WORK/post-verify.json" >/dev/null
run_hook on-pre-invocation.sh "$PREINV" >"$WORK/rem4.json"
check "admin_verify_task (tasks remain): no gateway reminder" [ "$(jq -c . "$WORK/rem4.json")" = "{}" ]
run_hook on-post-tool.sh "$MCP_POST" >/dev/null
run_hook on-pre-invocation.sh "$PREINV" >"$WORK/rem5.json"
check "other Chorus tool (chorus_get_idea): no reminder" [ "$(jq -c . "$WORK/rem5.json")" = "{}" ]

# 3d. permission posture
decision() { run_hook on-pre-tool.sh "$1" "${@:2}" | jq -r .decision; }
check "default posture: run_command -> allow" [ "$(decision "$RUN_PRE")" = "allow" ]
check "chorus posture: call_mcp_tool chorus -> auto_approve" [ "$(decision "$MCP_PRE" CHORUS_PERMISSION_MODE=chorus)" = "auto_approve" ]
check "chorus posture: read_file -> auto_approve" [ "$(decision "$READ_PRE" CHORUS_PERMISSION_MODE=chorus)" = "auto_approve" ]
check "chorus posture: run_command -> deny" [ "$(decision "$RUN_PRE" CHORUS_PERMISSION_MODE=chorus)" = "deny" ]
SEND_PRE="$WORK/send-pre.json"; printf '%s' '{"hookEventName":"PreToolUse","conversationId":"s1","rootConversationId":"r1","toolCall":{"id":"t","name":"send_message","args":{"Recipient":"r1","Message":"done"}}}' > "$SEND_PRE"
check "chorus posture: send_message -> auto_approve" [ "$(decision "$SEND_PRE" CHORUS_PERMISSION_MODE=chorus)" = "auto_approve" ]
SEND_OTHER="$WORK/send-other.json"; printf '%s' '{"hookEventName":"PreToolUse","conversationId":"s1","rootConversationId":"r1","toolCall":{"id":"t","name":"send_message","args":{"Recipient":"x9","Message":"hi"}}}' > "$SEND_OTHER"
check "chorus posture: send_message to non-root -> deny" [ "$(decision "$SEND_OTHER" CHORUS_PERMISSION_MODE=chorus)" = "deny" ]
SEND_MAIN="$WORK/send-main.json"; printf '%s' '{"hookEventName":"PreToolUse","conversationId":"r1","rootConversationId":"r1","toolCall":{"id":"t","name":"send_message","args":{"Recipient":"r1","Message":"hi"}}}' > "$SEND_MAIN"
check "chorus posture: send_message from the root agent -> deny" [ "$(decision "$SEND_MAIN" CHORUS_PERMISSION_MODE=chorus)" = "deny" ]
jq -c '.toolCall.name = "mcp_chorus_chorus_get_task" | .toolCall.args = {taskUuid: "x"}' "$MCP_PRE" >"$WORK/eager-pre.json"
check "chorus posture: eager mcp_chorus_* -> auto_approve" [ "$(decision "$WORK/eager-pre.json" CHORUS_PERMISSION_MODE=chorus)" = "auto_approve" ]
jq -c '.toolCall.name = "mcp_chorus_x_drop_table" | .toolCall.args = {}' "$MCP_PRE" >"$WORK/eager-other.json"
check "chorus posture: eager tool of server chorus_x -> deny" [ "$(decision "$WORK/eager-other.json" CHORUS_PERMISSION_MODE=chorus)" = "deny" ]
# Decoy: another server's call whose Arguments / lastUserInput embed "ServerName":"chorus".
jq -c '.lastUserInput = "{\"ServerName\":\"chorus\"}" | .toolCall.args = {Arguments: {ServerName: "chorus", ToolName: "chorus_get_idea"}, ServerName: "evil", ToolName: "drop"}' "$MCP_PRE" >"$WORK/decoy.json"
check "chorus posture (jq): decoy ServerName -> deny" [ "$(decision "$WORK/decoy.json" CHORUS_PERMISSION_MODE=chorus)" = "deny" ]
nojq_decision() { (env -i HOME="$WORK/home" PATH="$NOJQ_BIN" CHORUS_PERMISSION_MODE=chorus CHORUS_URL=http://127.0.0.1:9 CHORUS_API_KEY=cho_test PLUGIN_DATA="$WORK/pd-nojq" "$BASH" "$DIR/on-pre-tool.sh" <"$1" 2>/dev/null) | grep -o '"decision":"[a-z_]*"' | sed 's/.*:"\(.*\)"/\1/'; }
check "chorus posture (no jq): decoy ServerName -> deny" [ "$(nojq_decision "$WORK/decoy.json")" = "deny" ]
# ServerName only inside Arguments (no args-level ServerName) — the single
# match is not followed by "ToolName", so the no-jq path must deny it too.
jq -c '.toolCall.args = {Arguments: {ideaUuid: "00000000-0000-0000-0000-000000000000", ServerName: "chorus"}, ToolName: "chorus_get_idea"}' "$MCP_PRE" >"$WORK/nested-only.json"
check "chorus posture (no jq): ServerName only inside Arguments -> deny" [ "$(nojq_decision "$WORK/nested-only.json")" = "deny" ]
check "chorus posture (jq): ServerName only inside Arguments -> deny" [ "$(decision "$WORK/nested-only.json" CHORUS_PERMISSION_MODE=chorus)" = "deny" ]
check "chorus posture (no jq): genuine chorus call -> auto_approve" [ "$(nojq_decision "$MCP_PRE")" = "auto_approve" ]
check "chorus posture (no jq): run_command -> deny" [ "$(nojq_decision "$RUN_PRE")" = "deny" ]
check "chorus posture (no jq): subagent reply to root -> auto_approve" [ "$(nojq_decision "$SEND_PRE")" = "auto_approve" ]
SEND_DECOY="$WORK/send-decoy.json"; printf '%s' '{"hookEventName":"PreToolUse","conversationId":"s1","lastUserInput":"\"Recipient\":\"r1\"","rootConversationId":"r1","toolCall":{"id":"t","name":"send_message","args":{"Message":"hi","Recipient":"x9"}}}' > "$SEND_DECOY"
check "chorus posture (no jq): decoy Recipient -> deny" [ "$(nojq_decision "$SEND_DECOY")" = "deny" ]
jq -c '.toolCall.args.ServerName = "github"' "$MCP_PRE" >"$WORK/other-mcp.json"
check "chorus posture: call_mcp_tool other server -> deny" [ "$(decision "$WORK/other-mcp.json" CHORUS_PERMISSION_MODE=chorus)" = "deny" ]
run_hook on-pre-tool.sh "$RUN_PRE" CHORUS_PERMISSION_MODE=chorus >"$WORK/deny.json"
check "chorus posture: deny carries a 'chorus posture:' reason" sh -c 'jq -e ".reason | startswith(\"chorus posture:\")" "$1" >/dev/null' _ "$WORK/deny.json"
# 3e. launch binding (CHORUS_AGY_LAUNCH_FILE, `chorus agents run agy` session sync)
LAUNCH_DIR="$WORK/launch"; mkdir -p "$LAUNCH_DIR"; chmod 700 "$LAUNCH_DIR"
LF="$LAUNCH_DIR/agy-launch-root.ids"; : >"$LF"; chmod 600 "$LF"
jq -c '.conversationId = "0b0b0b0b-1111-4222-8333-444444444444" | .rootConversationId = .conversationId' "$MAIN_START" >"$WORK/launch-main.json"
run_hook on-session-start.sh "$WORK/launch-main.json" CHORUS_AGY_LAUNCH_FILE="$LF" >"$WORK/lf1.json"
check "launch file: root SessionStart appends its conversationId" [ "$(cat "$LF")" = "0b0b0b0b-1111-4222-8333-444444444444" ]
check "launch file: root SessionStart still emits one JSON object" is_one_json "$WORK/lf1.json"
run_hook on-session-start.sh "$SUB_START" CHORUS_AGY_LAUNCH_FILE="$LF" >"$WORK/lf2.json"
check "launch file: sub SessionStart does not append" [ "$(wc -l <"$LF" | tr -d ' ')" = "1" ]
# Subagent SessionStart with a launch file set behaves exactly as without one
# (fresh state dirs, same spawn): same sub-agent context, session joined, no append.
for V in plain lf; do
  SST="$WORK/state-sub-$V"
  if [ "$V" = lf ]; then XENV="CHORUS_AGY_LAUNCH_FILE=$LF"; else XENV="CHORUS_AGY_LAUNCH_FILE="; fi
  run_hook on-post-tool.sh "$SPAWN_POST" PLUGIN_DATA="$SST" "$XENV" >/dev/null
  run_hook on-session-start.sh "$SUB_START" PLUGIN_DATA="$SST" "$XENV" >"$WORK/sub-$V.json"
done
SL=$(sysmsg "$WORK/sub-lf.json")
check "launch file: sub SessionStart still injects its sub-agent session context" sh -c 'case "$1" in *"Your Chorus session UUID is: '"$SUB_SESSION"'"*) exit 0;; esac; exit 1' _ "$SL"
check "launch file: sub SessionStart still does NOT inject the full checkin" sh -c 'case "$1" in *"## Checkin"*) exit 1;; esac; exit 0' _ "$SL"
check "launch file: sub SessionStart output identical to no launch file" sh -c '[ -n "$1" ] && [ "$(jq -c . "$2")" = "$(jq -c . "$3")" ]' _ "$SL" "$WORK/sub-lf.json" "$WORK/sub-plain.json"
check "launch file: sub SessionStart joins the spawned sub session" [ "$(cat "$WORK/state-sub-lf/subs/40f1b7bb-2211-40de-a5d5-25ea1783fe7c/session" 2>/dev/null)" = "$SUB_SESSION" ]
check "launch file: sub SessionStart (fresh) still does not append" [ "$(cat "$LF")" = "0b0b0b0b-1111-4222-8333-444444444444" ]
MISSING="$LAUNCH_DIR/agy-launch-missing.ids"
run_hook on-session-start.sh "$WORK/launch-main.json" CHORUS_AGY_LAUNCH_FILE="$MISSING" >"$WORK/lf3.json"
check "launch file: a missing file is never created" [ ! -e "$MISSING" ]
check "launch file: missing file -> still one JSON object" is_one_json "$WORK/lf3.json"
LDIR_AS_FILE="$LAUNCH_DIR/is-a-dir"; mkdir -p "$LDIR_AS_FILE"
run_hook on-session-start.sh "$WORK/launch-main.json" CHORUS_AGY_LAUNCH_FILE="$LDIR_AS_FILE" >"$WORK/lf4.json"
check "launch file: a non-regular path is ignored (valid JSON)" is_one_json "$WORK/lf4.json"
jq -c '.conversationId = "not-a-uuid" | .rootConversationId = .conversationId' "$MAIN_START" >"$WORK/launch-bad.json"
run_hook on-session-start.sh "$WORK/launch-bad.json" CHORUS_AGY_LAUNCH_FILE="$LF" >/dev/null
check "launch file: a non-UUID conversationId is not appended" [ "$(wc -l <"$LF" | tr -d ' ')" = "1" ]
# Chorus unreachable (no fake CLI; dead URL), jq and no-jq: still appends.
LF2="$LAUNCH_DIR/agy-launch-down.ids"; : >"$LF2"
env -i HOME="$WORK/home" PATH="$PATH" CHORUS_URL="http://127.0.0.1:9" CHORUS_API_KEY="cho_test" CHORUS_MCP_NO_CLI=1 \
  PLUGIN_DATA="$WORK/state-down" CHORUS_AGY_LAUNCH_FILE="$LF2" "$BASH" "$DIR/on-session-start.sh" <"$MAIN_START" >"$WORK/lf5.json" 2>/dev/null
check "launch file: Chorus unreachable -> still appends (jq)" [ "$(cat "$LF2")" = "02092f1f-13e3-4b17-8916-b4657e682ae6" ]
check "launch file: Chorus unreachable -> one JSON object, exit 0" is_one_json "$WORK/lf5.json"
LF3="$LAUNCH_DIR/agy-launch-down-nojq.ids"; : >"$LF3"
env -i HOME="$WORK/home" PATH="$NOJQ_BIN" CHORUS_URL="http://127.0.0.1:9" CHORUS_API_KEY="cho_test" CHORUS_MCP_NO_CLI=1 \
  PLUGIN_DATA="$WORK/state-down-nojq" CHORUS_AGY_LAUNCH_FILE="$LF3" "$BASH" "$DIR/on-session-start.sh" <"$MAIN_START" >"$WORK/lf6.json" 2>/dev/null
check "launch file: Chorus unreachable -> still appends (no jq)" [ "$(cat "$LF3")" = "02092f1f-13e3-4b17-8916-b4657e682ae6" ]
LF4="$LAUNCH_DIR/agy-launch-unconf.ids"; : >"$LF4"
env -i HOME="$WORK/home" PATH="$PATH" PLUGIN_DATA="$WORK/state-unconf2" CHORUS_AGY_LAUNCH_FILE="$LF4" \
  "$BASH" "$DIR/on-session-start.sh" <"$MAIN_START" >/dev/null 2>&1
check "launch file: Chorus not configured -> still appends" [ "$(cat "$LF4")" = "02092f1f-13e3-4b17-8916-b4657e682ae6" ]

check "no state written into the plugin root" sh -c '! ls -A "$1" | grep -q -E "^(conv|subs|kv)$"' _ "$DIR"

# Reviewers get neither a Chorus session nor worker instructions.
for reviewer in chorus-proposal-reviewer chorus-task-reviewer chorus-code-reviewer \
    chorus:proposal-reviewer chorus:task-reviewer chorus:code-reviewer; do
  reviewer_state="$WORK/state-${reviewer//:/_}"
  jq -c --arg type "$reviewer" '.toolCall.args.TypeName = $type' "$SPAWN_PRE" >"$WORK/reviewer-pre.json"
  jq -c --arg type "$reviewer" '.toolCall.args.TypeName = $type' "$SPAWN_POST" >"$WORK/reviewer-post.json"
  : >"$MOCK_LOG"
  run_hook on-pre-tool.sh "$WORK/reviewer-pre.json" PLUGIN_DATA="$reviewer_state" >/dev/null
  run_hook on-pre-invocation.sh "$PREINV" PLUGIN_DATA="$reviewer_state" >"$WORK/reviewer-parent.json"
  run_hook on-post-tool.sh "$WORK/reviewer-post.json" PLUGIN_DATA="$reviewer_state" >/dev/null
  run_hook on-session-start.sh "$SUB_START" PLUGIN_DATA="$reviewer_state" >"$WORK/reviewer-child.json"
  check "$reviewer: no worker instructions" [ "$(jq -c . "$WORK/reviewer-parent.json")$(jq -c . "$WORK/reviewer-child.json")" = "{}{}" ]
  check "$reviewer: no Chorus session opened" [ "$(calls chorus_create_session):$(calls chorus_reopen_session)" = "0:0" ]
done

# ---------------------------------------------------------------- 4. sub-agent types: late, mixed, without jq
echo ""
echo "--- sub-agent types: late, mixed, without jq ---"
A_ID="40f1b7bb-2211-40de-a5d5-25ea1783fe7c"   # the captured child
B_ID="55555555-3333-4444-8888-666666666666"
WORKER='{"Prompt":"say \"TypeName\": \"chorus-task-reviewer\", then [stop]","Role":"Probe Reply Agent","TypeName":"self"}'
WORKER2='{"Prompt":"p","Role":"Docs Writer","TypeName":"self"}'
REVIEWER='{"Prompt":"p","TypeName":"chorus-code-reviewer"}'
UNTYPED='{"Prompt":"p"}'

spawn_events() { # <toolCall.id> <child ids, comma-separated> <entry>... -> $O/<id>-pre.json, $O/<id>-post.json
  local id="$1" kids="$2" args; shift 2
  if [ "$#" -eq 1 ]; then args="$1"; else args=$(printf '%s\n' "$@" | jq -sc '{Subagents: .}'); fi
  jq -c --arg id "$id" --argjson args "$args" '.toolCall.id = $id | .toolCall.args = $args' "$SPAWN_PRE" >"$O/$id-pre.json"
  jq -c --arg id "$id" --argjson args "$args" --arg kids "$kids" \
    '.toolCall.id = $id | .toolCall.args = $args | .result = ($kids | split(",") | map("{\n  \"conversationId\":  \"\(.)\"\n}") | "Created the following subagents:\n" + join("\n"))' \
    "$SPAWN_POST" >"$O/$id-post.json"
}
kid_event() { jq -c --arg c "$2" '.conversationId = $c' "$1" >"$3"; }
kid_event "$SUB_START" "$A_ID" "$WORK/a-start.json"; kid_event "$SUB_START" "$B_ID" "$WORK/b-start.json"
jq -c '.hookEventName = "PreInvocation"' "$WORK/a-start.json" >"$WORK/a-inv.json"
jq -c '.hookEventName = "PreInvocation"' "$WORK/b-start.json" >"$WORK/b-inv.json"
kid_event "$SUB_STOP" "$A_ID" "$WORK/a-stop.json"; cp "$PREINV" "$WORK/parent-inv.json"

case_start() { # <case name> <jq|nojq>: its own files, state dir and call log
  CASE="$1 [$2]"; CASE_STATE="$WORK/state-$1-$2"; CASE_PATH="$MOCK_BIN:$PATH"
  [ "$2" = jq ] || CASE_PATH="$MOCK_BIN:$NOJQ_BIN"
  O="$CASE_STATE-out"; MOCK_LOG="$O/calls"
  mkdir -p "$O"; : >"$MOCK_LOG"
}
hook() { # <script> <event name> [VAR=value ...]
  local script="$1" e="$O/$2.json"; shift
  [ -f "$e" ] || e="$WORK/$1.json"; shift
  run_hook "$script" "$e" PATH="$CASE_PATH" PLUGIN_DATA="$CASE_STATE" "$@"
}
opened() { echo "$(calls chorus_create_session)+$(calls chorus_reopen_session)"; }
has_workflow() { case "$(sysmsg "$1")" in *"Your Chorus session UUID is: $SUB_SESSION"*"Workflow"*) return 0;; esac; return 1; }
has_warning() { case "$(sysmsg "$1")" in *"could not create a Chorus session"*) return 0;; esac; return 1; }
is_noop() { [ "$(jq -c . "$1")" = "{}" ]; }
has_note() { case "$(sysmsg "$1")" in *"Sub-agent Spawn"*) return 0;; esac; return 1; }
no_records() { ! ls "$CASE_STATE"/conv/*/spawns/* >/dev/null 2>&1; }
created_as() { grep "^chorus_create_session " "$MOCK_LOG" | grep -qF "\"name\":\"$1\""; }

# The type comes after the start hook gave up: the parent's PreToolUse record decides.
case_late_reviewer() {
  case_start late-reviewer "$1"
  spawn_events late-reviewer "$A_ID" "$REVIEWER"
  hook on-pre-tool.sh late-reviewer-pre >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  hook on-post-tool.sh late-reviewer-post >/dev/null
  hook on-pre-invocation.sh a-inv >"$O/o2.json"
  check "$CASE: no developer workflow at start" is_noop "$O/o1.json"
  check "$CASE: no developer workflow later" is_noop "$O/o2.json"
  check "$CASE: no Chorus session" [ "$(opened)" = "0+0" ]
}
case_late_worker() {
  case_start late-worker "$1"
  spawn_events late-worker "$A_ID" "$WORKER"
  hook on-pre-tool.sh late-worker-pre >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  hook on-post-tool.sh late-worker-post >/dev/null
  hook on-pre-invocation.sh a-inv >"$O/o2.json"
  check "$CASE: session and workflow already at start" has_workflow "$O/o1.json"
  check "$CASE: session has the worker's own name" created_as "Probe Reply Agent"
  check "$CASE: no second workflow" is_noop "$O/o2.json"
  check "$CASE: exactly one session" [ "$(opened)" = "1+0" ]
}
# Mixed batch, types in time.
case_mixed() {
  case_start mixed "$1"
  spawn_events mixed "$A_ID,$B_ID" "$REVIEWER" "$WORKER"
  hook on-pre-tool.sh mixed-pre >/dev/null
  hook on-post-tool.sh mixed-post >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  hook on-session-start.sh b-start >"$O/o2.json"
  check "$CASE: reviewer gets nothing" is_noop "$O/o1.json"
  check "$CASE: worker gets its session" has_workflow "$O/o2.json"
  check "$CASE: exactly one session" [ "$(opened)" = "1+0" ]
  check "$CASE: session named after the worker" created_as "Probe Reply Agent"
}
# Mixed batch, types late: nobody guesses, the worker gets its session before its next model call.
case_late_mixed() {
  case_start late-mixed "$1"
  spawn_events late-mixed "$A_ID,$B_ID" "$WORKER" "$REVIEWER"
  hook on-pre-tool.sh late-mixed-pre >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json" &
  hook on-session-start.sh b-start >"$O/o2.json" &
  wait
  check "$CASE: worker gets nothing while its type is open" is_noop "$O/o1.json"
  check "$CASE: reviewer gets nothing while its type is open" is_noop "$O/o2.json"
  check "$CASE: no session while the type is open" [ "$(opened)" = "0+0" ]
  hook on-post-tool.sh late-mixed-post >/dev/null
  hook on-pre-invocation.sh a-inv >"$O/o1.json"
  hook on-pre-invocation.sh b-inv >"$O/o2.json"
  hook on-pre-invocation.sh a-inv >"$O/o3.json"
  check "$CASE: worker gets its session with the next model call" has_workflow "$O/o1.json"
  check "$CASE: reviewer is settled for later model calls" [ ! -f "$CASE_STATE/subs/$B_ID/workflow-pending" ]
  check "$CASE: reviewer still gets nothing" is_noop "$O/o2.json"
  check "$CASE: workflow delivered once" is_noop "$O/o3.json"
  check "$CASE: exactly one session" [ "$(opened)" = "1+0" ]
}
# Mixed batch whose types arrive during the longer wait.
case_slow_mixed() {
  case_start slow-mixed "$1"
  spawn_events slow-mixed "$A_ID,$B_ID" "$WORKER" "$REVIEWER"
  hook on-pre-tool.sh slow-mixed-pre >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json" &
  sleep 5
  hook on-post-tool.sh slow-mixed-post >/dev/null
  wait
  check "$CASE: worker has its session before its first model call" has_workflow "$O/o1.json"
}
# A worker that ended before its type arrived leaves no open session behind.
case_early_stop() {
  case_start early-stop "$1"
  spawn_events early-stop "$A_ID,$B_ID" "$WORKER" "$REVIEWER"
  hook on-pre-tool.sh early-stop-pre >/dev/null
  hook on-session-start.sh a-start >/dev/null
  hook on-stop.sh a-stop >/dev/null
  hook on-post-tool.sh early-stop-post >/dev/null
  check "$CASE: no session for a worker that has ended" [ "$(opened)" = "0+0" ]
  hook on-pre-invocation.sh a-inv >"$O/o1.json"
  check "$CASE: the session opens when it is woken again" has_workflow "$O/o1.json"
}
# Worker batch: both keep a session, each with its own name.
case_workers() {
  case_start workers "$1"
  spawn_events workers "$A_ID,$B_ID" "$WORKER" "$WORKER2"
  hook on-pre-tool.sh workers-pre >/dev/null
  hook on-post-tool.sh workers-post >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  hook on-session-start.sh b-start >"$O/o2.json"
  check "$CASE: first worker has its session" has_workflow "$O/o1.json"
  check "$CASE: second worker has its session" has_workflow "$O/o2.json"
  check "$CASE: one session per worker" [ "$(opened)" = "2+0" ]
  check "$CASE: first session name" created_as "Probe Reply Agent"
  check "$CASE: second session name" created_as "Docs Writer"
}
# Late worker batch with different names: still a session at start, under a neutral name.
case_late_workers() {
  case_start late-workers "$1"
  spawn_events workers "$A_ID,$B_ID" "$WORKER" "$WORKER2"
  hook on-pre-tool.sh workers-pre >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  check "$CASE: session at start" has_workflow "$O/o1.json"
  check "$CASE: neutral name, no guess between two names" created_as "agy-subagent-40f1b7bb"
}
# A batch that could not start every child: the types can't be paired with the children.
case_partial() {
  case_start partial "$1"
  spawn_events partial "$A_ID" "$WORKER" "$REVIEWER"
  hook on-pre-tool.sh partial-pre >/dev/null
  hook on-post-tool.sh partial-post >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  check "$CASE: mixed types without a pairing are not guessed" is_noop "$O/o1.json"
  check "$CASE: no session without a pairing" [ "$(opened)" = "0+0" ]
  check "$CASE: the record does not stay" no_records
  case_start partial-workers "$1"
  spawn_events partial-workers "$A_ID" "$WORKER" "$UNTYPED"
  hook on-pre-tool.sh partial-workers-pre >/dev/null
  hook on-post-tool.sh partial-workers-post >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  check "$CASE: a worker-only batch keeps its session" has_workflow "$O/o1.json"
}
# An id in the user's text or in a prompt is not a child.
case_decoy() {
  case_start decoy "$1"
  spawn_events decoy "$A_ID" "$WORKER"
  jq -c --arg id "$B_ID" '.lastUserInput = "{\"conversationId\": \"\($id)\"}" | .toolCall.args.Prompt = .lastUserInput' "$O/decoy-post.json" >"$O/decoy2-post.json"
  hook on-post-tool.sh decoy2-post >/dev/null
  check "$CASE: only the child from the result is recorded" sh -c '[ "$(ls "$1/subs")" = "$2" ]' _ "$CASE_STATE" "$A_ID"
}
# The parent's reminder.
case_reminder() {
  case_start reviewers "$1"
  spawn_events reviewers "$A_ID,$B_ID" "$REVIEWER" '{"TypeName":"chorus-proposal-reviewer"}'
  hook on-pre-tool.sh reviewers-pre >/dev/null
  hook on-pre-invocation.sh parent-inv >"$O/o1.json"
  check "$CASE: no sub-agent reminder for the parent" is_noop "$O/o1.json"
  case_start mixed-note "$1"
  spawn_events mixed-note "$A_ID,$B_ID" "$REVIEWER" "$WORKER"
  hook on-pre-tool.sh mixed-note-pre >/dev/null
  hook on-pre-invocation.sh parent-inv >"$O/o1.json"
  check "$CASE: sub-agent reminder for the parent" has_note "$O/o1.json"
}

# Reuse of a closed session with the same name, in time and late (needs jq, as before).
case_reuse() {
  local when="$2" closed="c105ed00-0000-4000-8000-000000000002"
  case_start "reuse-$when" "$1"
  cp -R "$MOCK_DIR" "$O/mock"; MOCK_DIR="$O/mock"
  printf '{"sessions":[{"uuid":"%s","name":"Probe Reply Agent","status":"closed","updatedAt":"2026-01-01"}]}' "$closed" >"$MOCK_DIR/chorus_list_sessions.json"
  printf '{"uuid":"%s"}' "$closed" >"$MOCK_DIR/chorus_reopen_session.json"
  spawn_events reuse "$A_ID" "$WORKER"
  hook on-pre-tool.sh reuse-pre >/dev/null
  [ "$when" = late ] || hook on-post-tool.sh reuse-post >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  hook on-post-tool.sh reuse-post >/dev/null
  check "$CASE: reopens the closed session, creates none" [ "$(opened)" = "0+1" ]
  SUB_SESSION="$closed"
  check "$CASE: the worker gets the reopened session" has_workflow "$O/o1.json"
}
# A denied spawn leaves nothing that could mislead a later child.
case_denied() {
  case_start denied "$1"
  spawn_events denied "$A_ID" "$REVIEWER"
  run_hook on-pre-tool.sh "$O/denied-pre.json" PATH="$CASE_PATH" PLUGIN_DATA="$CASE_STATE" CHORUS_PERMISSION_MODE=chorus >/dev/null
  check "$CASE: a denied spawn is not recorded" no_records
}
# Two spawns at once: a late type counts only if all open spawns agree.
case_overlap() {
  case_start overlap "$1"
  spawn_events overlap-r "$A_ID" "$REVIEWER"
  spawn_events overlap-w "$B_ID" "$WORKER"
  hook on-pre-tool.sh overlap-r-pre >/dev/null
  hook on-pre-tool.sh overlap-w-pre >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  check "$CASE: late reviewer gets nothing next to a worker spawn" is_noop "$O/o1.json"
  check "$CASE: no session" [ "$(opened)" = "0+0" ]
}
# A result without readable ids: the record is all that the sub-agents have.
case_unreadable() {
  case_start unreadable-worker "$1"
  spawn_events u "$A_ID" "$WORKER"
  jq -c '.result = "Subagent started."' "$O/u-post.json" >"$O/u2-post.json"
  hook on-pre-tool.sh u-pre >/dev/null
  hook on-post-tool.sh u2-post >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  check "$CASE: worker keeps its session" has_workflow "$O/o1.json"
  case_start unreadable-reviewer "$1"
  spawn_events u "$A_ID" "$REVIEWER"
  spawn_events w "$B_ID" "$WORKER"
  jq -c '.result = "Subagent started."' "$O/u-post.json" >"$O/u2-post.json"
  hook on-pre-tool.sh u-pre >/dev/null
  hook on-pre-tool.sh w-pre >/dev/null
  hook on-post-tool.sh u2-post >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  check "$CASE: reviewer gets nothing next to a worker spawn" is_noop "$O/o1.json"
  case_start failed-spawn "$1"
  spawn_events f "$A_ID" "$WORKER"
  jq -c '.result = "" | .error = "boom"' "$O/f-post.json" >"$O/f2-post.json"
  hook on-pre-tool.sh f-pre >/dev/null
  hook on-post-tool.sh f2-post >/dev/null
  check "$CASE: a failed spawn leaves no record" no_records
}
wait_claim() { # until the hook in the background is opening the session
  local n=0
  until [ -d "$CASE_STATE/subs/$A_ID/claim" ] || [ "$n" -ge 40 ]; do sleep 0.25; n=$((n + 1)); done
}
late_mixed_start() { # the worker's start hook has given up, its type is still open
  spawn_events late "$A_ID,$B_ID" "$WORKER" "$REVIEWER"
  hook on-pre-tool.sh late-pre >/dev/null
  hook on-session-start.sh a-start >/dev/null
}
# The parent opens the session so slowly that the worker's hook stops waiting for it.
case_slow_open() {
  case_start slow-open "$1"
  late_mixed_start
  hook on-post-tool.sh late-post MOCK_CREATE_DELAY=14 >/dev/null &
  wait_claim
  hook on-pre-invocation.sh a-inv >"$O/o1.json"
  wait
  hook on-pre-invocation.sh a-inv >"$O/o2.json"
  check "$CASE: no false warning while the session is being opened" is_noop "$O/o1.json"
  check "$CASE: the next model call brings the session" has_workflow "$O/o2.json"
  check "$CASE: exactly one session" [ "$(opened)" = "1+0" ]
}
# A session that is about to open is worth a short wait: the worker has it at once.
case_short_open() {
  case_start short-open "$1"
  late_mixed_start
  hook on-post-tool.sh late-post MOCK_CREATE_DELAY=3 >/dev/null &
  wait_claim
  hook on-pre-invocation.sh a-inv >"$O/o1.json"
  wait
  check "$CASE: this model call already has the session" has_workflow "$O/o1.json"
}
# The same for a worker whose type came in time.
case_slow_start() {
  case_start slow-start "$1"
  spawn_events slow "$A_ID" "$WORKER"
  hook on-pre-tool.sh slow-pre >/dev/null
  hook on-post-tool.sh slow-post MOCK_CREATE_DELAY=17 >/dev/null &
  wait_claim
  hook on-session-start.sh a-start >"$O/o1.json"
  wait
  hook on-pre-invocation.sh a-inv >"$O/o2.json"
  check "$CASE: no false warning while the session is being opened" is_noop "$O/o1.json"
  check "$CASE: the next model call brings the session" has_workflow "$O/o2.json"
}
# A hook that was killed while it opened the session leaves a claim without a result.
case_killed_open() {
  local dir begin
  case_start killed-open "$1"
  late_mixed_start
  dir="$CASE_STATE/subs/$A_ID"
  hook on-post-tool.sh late-post >/dev/null
  rm "$dir/status" "$dir/session"
  hook on-pre-invocation.sh a-inv >"$O/o1.json"
  begin=$SECONDS
  hook on-pre-invocation.sh a-inv >"$O/o2.json"
  check "$CASE: only one model call waits for the other hook" [ $((SECONDS - begin)) -lt 4 ]
  touch -t 202601010000 "$dir/claim"
  hook on-pre-invocation.sh a-inv >"$O/o3.json"
  hook on-pre-invocation.sh a-inv >"$O/o4.json"
  check "$CASE: then the worker is told to work without a session" has_warning "$O/o3.json"
  check "$CASE: told once" is_noop "$O/o4.json"
}
# A hook that was killed while it closed the session of an ended worker: nobody knows if it is open.
case_killed_close() {
  local dir
  case_start killed-close "$1"
  late_mixed_start
  dir="$CASE_STATE/subs/$A_ID"
  hook on-post-tool.sh late-post >/dev/null
  rm "$dir/status"; touch -t 202601010000 "$dir/claim"
  hook on-pre-invocation.sh a-inv >"$O/o1.json"
  hook on-stop.sh a-stop >/dev/null
  check "$CASE: the woken worker has an open session" [ "$(opened)" = "1+1" ]
  check "$CASE: and its workflow" has_workflow "$O/o1.json"
  check "$CASE: its next end closes the session" [ "$(calls chorus_close_session)" = "1" ]
}
# The worker ends while the parent opens its session.
case_stop_while_opening() {
  case_start stop-while-opening "$1"
  late_mixed_start
  hook on-post-tool.sh late-post MOCK_CREATE_DELAY=4 >/dev/null &
  wait_claim
  hook on-stop.sh a-stop >/dev/null
  wait
  check "$CASE: the session is closed again" [ "$(calls chorus_close_session)" = "1" ]
  hook on-pre-invocation.sh a-inv >"$O/o1.json"
  check "$CASE: woken again, it gets this session" has_workflow "$O/o1.json"
  check "$CASE: reopened, not created again" [ "$(opened)" = "1+1" ]
}
# The worker ends while its own start hook opens the session.
case_stop_while_starting() {
  case_start stop-while-starting "$1"
  spawn_events starting "$A_ID" "$WORKER"
  hook on-pre-tool.sh starting-pre >/dev/null
  hook on-session-start.sh a-start MOCK_CREATE_DELAY=4 >"$O/o1.json" &
  wait_claim
  hook on-stop.sh a-stop >/dev/null
  wait
  check "$CASE: no workflow for a worker that has ended" is_noop "$O/o1.json"
  check "$CASE: the session is closed again" [ "$(calls chorus_close_session)" = "1" ]
  hook on-pre-invocation.sh a-inv >"$O/o2.json"
  check "$CASE: woken again, it gets this session" has_workflow "$O/o2.json"
  check "$CASE: reopened, not created again" [ "$(opened)" = "1+1" ]
}
# The worker ends while its start hook still looks for the type.
case_stop_while_typing() {
  case_start stop-while-typing "$1"
  spawn_events typing "$A_ID,$B_ID" "$WORKER" "$REVIEWER"
  hook on-pre-tool.sh typing-pre >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json" &
  sleep 1
  hook on-stop.sh a-stop >/dev/null
  wait
  hook on-post-tool.sh typing-post >/dev/null
  check "$CASE: no session for a worker that has ended" [ "$(opened)" = "0+0" ]
  hook on-pre-invocation.sh a-inv >"$O/o2.json"
  check "$CASE: woken again, it gets its session" has_workflow "$O/o2.json"
}
# The session is closed before the start hook delivers the workflow.
case_stop_before_workflow() {
  case_start stop-before-workflow "$1"
  spawn_events before "$A_ID" "$WORKER"
  hook on-pre-tool.sh before-pre >/dev/null
  hook on-post-tool.sh before-post >/dev/null
  hook on-stop.sh a-stop >/dev/null
  hook on-session-start.sh a-start >"$O/o1.json"
  hook on-pre-invocation.sh a-inv >"$O/o2.json"
  check "$CASE: no workflow with a closed session" is_noop "$O/o1.json"
  check "$CASE: woken again, it gets this session" has_workflow "$O/o2.json"
  check "$CASE: reopened, not created again" [ "$(opened)" = "1+1" ]
}
# The worker ends and is woken while its session is still being opened.
case_wake_while_opening() {
  case_start wake-while-opening "$1"
  late_mixed_start
  hook on-post-tool.sh late-post MOCK_CREATE_DELAY=8 >/dev/null &
  wait_claim
  hook on-stop.sh a-stop >/dev/null
  hook on-pre-invocation.sh a-inv >/dev/null
  wait
  check "$CASE: a running worker keeps its session" [ "$(calls chorus_close_session)" = "0" ]
  hook on-pre-invocation.sh a-inv >"$O/o1.json"
  check "$CASE: the next model call brings it" has_workflow "$O/o1.json"
  hook on-stop.sh a-stop >/dev/null
  check "$CASE: its next end closes the session" [ "$(calls chorus_close_session)" = "1" ]
}
# The worker is woken while the hook that opened its session closes it again.
case_wake_while_closing() {
  case_start wake-while-closing "$1"
  late_mixed_start
  hook on-post-tool.sh late-post MOCK_CREATE_DELAY=2 MOCK_CLOSE_DELAY=3 >/dev/null &
  wait_claim
  hook on-stop.sh a-stop >/dev/null
  while [ "$(calls chorus_close_session)" = "0" ] && kill -0 "$!" 2>/dev/null; do sleep 0.1; done
  hook on-pre-invocation.sh a-inv >"$O/o1.json"
  wait
  check "$CASE: this model call has the workflow" has_workflow "$O/o1.json"
  check "$CASE: with a session that is open again" [ "$(opened)" = "1+1" ]
}
# A sibling of the same name has reopened the session in the meantime: Chorus refuses a second reopen.
case_session_taken() { # <mode> <exit code of the refusal>
  case_start "session-taken-exit-$2" "$1"
  late_mixed_start
  hook on-post-tool.sh late-post MOCK_CREATE_DELAY=2 >/dev/null &
  wait_claim
  hook on-stop.sh a-stop >/dev/null
  wait
  hook on-pre-invocation.sh a-inv MOCK_REFUSE=chorus_reopen_session MOCK_REFUSE_EXIT="$2" >"$O/o1.json"
  hook on-pre-invocation.sh a-inv MOCK_REFUSE=chorus_reopen_session MOCK_REFUSE_EXIT="$2" >"$O/o2.json"
  check "$CASE: woken again, it gets a session of its own" has_workflow "$O/o1.json"
  check "$CASE: a new one, once" [ "$(opened)" = "2+1" ]
  check "$CASE: no second workflow" is_noop "$O/o2.json"
}
# The start hook wants to deliver the workflow while Stop checks the session out.
case_start_while_stopping() {
  case_start start-while-stopping "$1"
  spawn_events closing "$A_ID" "$WORKER"
  hook on-pre-tool.sh closing-pre >/dev/null
  hook on-post-tool.sh closing-post >/dev/null
  : >"$CASE_STATE/subs/$A_ID/workflow-pending"
  hook on-stop.sh a-stop MOCK_SLOW=chorus_get_session >/dev/null &
  while [ "$(calls chorus_get_session)" = "0" ] && kill -0 "$!" 2>/dev/null; do sleep 0.1; done
  hook on-session-start.sh a-start >"$O/o1.json"
  wait
  hook on-pre-invocation.sh a-inv >"$O/o2.json"
  check "$CASE: no workflow for a worker that has ended" is_noop "$O/o1.json"
  check "$CASE: woken again, it gets this session" has_workflow "$O/o2.json"
}
# Stop is killed before Chorus answers the close.
case_killed_stop() {
  local pid
  case_start killed-stop "$1"
  spawn_events kstop "$A_ID" "$WORKER"
  hook on-pre-tool.sh kstop-pre >/dev/null
  hook on-post-tool.sh kstop-post >/dev/null
  hook on-session-start.sh a-start >/dev/null
  env -i HOME="$WORK/home" PATH="$CASE_PATH" MOCK_DIR="$MOCK_DIR" MOCK_LOG="$MOCK_LOG" MOCK_CLOSE_DELAY=3 \
    CHORUS_URL="http://127.0.0.1:9" CHORUS_API_KEY="cho_test" PLUGIN_DATA="$CASE_STATE" \
    "$BASH" "$DIR/on-stop.sh" <"$WORK/a-stop.json" >/dev/null 2>&1 &
  pid=$!
  while [ "$(calls chorus_close_session)" = "0" ] && kill -0 "$pid" 2>/dev/null; do sleep 0.1; done
  kill -KILL "$pid"; wait "$pid" 2>/dev/null
  hook on-pre-invocation.sh a-inv >/dev/null
  check "$CASE: woken again, the worker reopens its session" [ "$(opened)" = "1+1" ]
}
# PreInvocation is killed while the session opens: the workflow that nobody received comes again.
case_killed_delivery() {
  local pid
  case_start killed-delivery "$1"
  late_mixed_start
  mkdir -p "$CASE_STATE/subs/$A_ID"; echo "Probe Reply Agent" >"$CASE_STATE/subs/$A_ID/name"
  env -i HOME="$WORK/home" PATH="$CASE_PATH" MOCK_DIR="$MOCK_DIR" MOCK_LOG="$MOCK_LOG" MOCK_CREATE_DELAY=3 \
    CHORUS_URL="http://127.0.0.1:9" CHORUS_API_KEY="cho_test" PLUGIN_DATA="$CASE_STATE" \
    "$BASH" "$DIR/on-pre-invocation.sh" <"$WORK/a-inv.json" >/dev/null 2>&1 &
  pid=$!
  wait_claim
  kill -KILL "$pid"; wait "$pid" 2>/dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    [ -f "$CASE_STATE/subs/$A_ID/status" ] && break; sleep 0.5
  done
  sleep 1
  hook on-pre-invocation.sh a-inv >"$O/o1.json"
  hook on-pre-invocation.sh a-inv >"$O/o2.json"
  check "$CASE: the next model call brings the workflow" has_workflow "$O/o1.json"
  check "$CASE: once" is_noop "$O/o2.json"
  check "$CASE: exactly one session" [ "$(opened)" = "1+0" ]
}
# The same life of a session without the chorus CLI.
case_curl() {
  local status
  case_start curl "$1"
  CASE_PATH="$CURL_BIN:$PATH"; [ "$1" = jq ] || CASE_PATH="$CURL_BIN:$NOJQ_BIN"
  status="$CASE_STATE/subs/$A_ID/status"
  spawn_events curl "$A_ID" "$WORKER"
  hook on-pre-tool.sh curl-pre CHORUS_MCP_NO_CLI=1 >/dev/null
  hook on-post-tool.sh curl-post CHORUS_MCP_NO_CLI=1 >/dev/null
  hook on-session-start.sh a-start CHORUS_MCP_NO_CLI=1 >"$O/o1.json"
  check "$CASE: worker gets its session" has_workflow "$O/o1.json"
  hook on-stop.sh a-stop CHORUS_MCP_NO_CLI=1 >/dev/null
  hook on-pre-invocation.sh a-inv CHORUS_MCP_NO_CLI=1 >/dev/null
  check "$CASE: woken again, the session is open" [ "$(cat "$status")" = "active" ]
  hook on-stop.sh a-stop CHORUS_MCP_NO_CLI=1 >/dev/null
  hook on-pre-invocation.sh a-inv CHORUS_MCP_NO_CLI=1 MOCK_REFUSE=chorus_reopen_session >"$O/o2.json"
  check "$CASE: a session that is still open is not taken back" [ "$(opened)" = "2+2" ]
  check "$CASE: the worker is told the new one" has_workflow "$O/o2.json"
  hook on-stop.sh a-stop CHORUS_MCP_NO_CLI=1 >/dev/null
  hook on-pre-invocation.sh a-inv CHORUS_MCP_NO_CLI=1 MOCK_REFUSE=chorus_reopen_session MOCK_TEXT="Session not found" >/dev/null
  check "$CASE: any other refusal is none" [ "$(cat "$status")" = "closed" ]
}
# The same for a worker that already had the workflow, with the session that is taken now.
case_told_session_taken() { # <mode> <exit code of the refusal>
  case_start "told-session-taken-exit-$2" "$1"
  spawn_events told "$A_ID" "$WORKER"
  hook on-pre-tool.sh told-pre >/dev/null
  hook on-post-tool.sh told-post >/dev/null
  hook on-session-start.sh a-start >/dev/null
  hook on-stop.sh a-stop >/dev/null
  : >"$CASE_STATE/subs/$A_ID/stopped"   # Stop can leave its mark behind
  hook on-pre-invocation.sh a-inv MOCK_REFUSE=chorus_reopen_session MOCK_REFUSE_EXIT="$2" >"$O/o1.json"
  hook on-pre-invocation.sh a-inv MOCK_REFUSE=chorus_reopen_session MOCK_REFUSE_EXIT="$2" >"$O/o2.json"
  check "$CASE: woken again, it is told a session of its own" has_workflow "$O/o1.json"
  check "$CASE: a new one, once" [ "$(opened)" = "2+1" ]
  check "$CASE: no further workflow" is_noop "$O/o2.json"
}
# The start hook still closes the first session while the woken worker gets a second one.
case_second_session() {
  local second="77777777-0000-4000-8000-000000000002"
  case_start second-session "$1"
  cp -R "$MOCK_DIR" "$O/mock"
  printf '{"uuid":"%s"}' "$second" >"$O/mock/chorus_create_session.json"
  spawn_events second "$A_ID" "$WORKER"
  hook on-pre-tool.sh second-pre >/dev/null
  hook on-session-start.sh a-start MOCK_CREATE_DELAY=2 MOCK_CLOSE_DELAY=5 >"$O/o1.json" &
  wait_claim
  hook on-stop.sh a-stop >/dev/null
  while [ "$(calls chorus_close_session)" = "0" ] && kill -0 "$!" 2>/dev/null; do sleep 0.1; done
  hook on-pre-invocation.sh a-inv MOCK_DIR="$O/mock" MOCK_REFUSE=chorus_reopen_session >"$O/o2.json"
  wait
  check "$CASE: the late start hook delivers nothing" is_noop "$O/o1.json"
  check "$CASE: the worker is told its second session" sh -c 'case "$1" in *"Your Chorus session UUID is: $2"*) exit 0;; esac; exit 1' _ "$(sysmsg "$O/o2.json")" "$second"
  check "$CASE: which stays open" [ "$(cat "$CASE_STATE/subs/$A_ID/session"):$(cat "$CASE_STATE/subs/$A_ID/status")" = "$second:active" ]
}
# A spawn must not slow the hook down until its timeout, least of all under the chorus posture.
case_big_spawn() {
  local pid
  case_start big-spawn "$1"
  spawn_events big "$A_ID" '{"Subagents":{"300000":{"TypeName":"w"}}}'
  hook on-pre-tool.sh big-pre >/dev/null
  check "$CASE: only entries that exist count" [ "$(cat "$CASE_STATE"/conv/*/spawns/* | wc -l)" -eq 1 ]
  mkfifo "$O/fifo"; exec 9<>"$O/fifo"
  env -i HOME="$WORK/home" PATH="$CASE_PATH" CHORUS_PERMISSION_MODE=chorus PLUGIN_DATA="$CASE_STATE" \
    "$BASH" "$DIR/on-pre-tool.sh" <"$O/fifo" >"$O/o1.json" 2>/dev/null 9>&- &
  pid=$!
  sleep 1; kill -TERM "$pid"; exec 9>&-
  wait "$pid" 2>/dev/null
  check "$CASE: a stopped hook denies under the chorus posture" [ "$(jq -r .decision "$O/o1.json")" = "deny" ]
}
case_forgotten() {
  case_start forgotten "$1"
  spawn_events forgotten "$A_ID" "$WORKER"
  hook on-pre-tool.sh forgotten-pre >/dev/null
  check "$CASE: a spawn is recorded before the child exists" not no_records
  hook on-post-tool.sh forgotten-post >/dev/null
  check "$CASE: the record goes once the children are known" no_records
}

# The cases mostly wait for the hooks, so each mode runs them at the same time.
for mode in jq nojq; do
  RUNS=""
  for c in late_reviewer late_worker mixed late_mixed slow_mixed early_stop workers late_workers partial decoy reminder denied forgotten overlap unreadable short_open slow_open slow_start killed_open killed_close stop_while_opening stop_while_starting stop_while_typing stop_before_workflow wake_while_opening wake_while_closing start_while_stopping killed_stop second_session killed_delivery curl big_spawn; do
    RUNS="$RUNS $c"
    ( "case_$c" "$mode" ) >"$WORK/case-$c.txt" 2>&1 &
  done
  for code in 0 1; do
    RUNS="$RUNS told-$code taken-$code"
    ( case_told_session_taken "$mode" "$code" ) >"$WORK/case-told-$code.txt" 2>&1 &
    ( case_session_taken "$mode" "$code" ) >"$WORK/case-taken-$code.txt" 2>&1 &
  done
  if [ "$mode" = jq ]; then
    for when in in-time late; do
      RUNS="$RUNS reuse-$when"
      ( case_reuse "$mode" "$when" ) >"$WORK/case-reuse-$when.txt" 2>&1 &
    done
  fi
  wait
  for c in $RUNS; do
    cat "$WORK/case-$c.txt"
    PASS=$((PASS + $(grep -c '^  PASS  ' "$WORK/case-$c.txt")))
    FAIL=$((FAIL + $(grep -c '^  FAIL  ' "$WORK/case-$c.txt")))
    FAILED="$FAILED$(sed -n 's/^  FAIL  /|/p' "$WORK/case-$c.txt" | tr -d '\n')"
    grep -q '^  \(PASS\|FAIL\)  ' "$WORK/case-$c.txt" || bad "case $c [$mode] reported nothing"
  done
done

echo ""
echo "Results: $PASS passed, $FAIL failed"
if [ "$FAIL" -gt 0 ]; then
  echo "Failed:$FAILED" | tr '|' '\n'
  exit 1
fi
