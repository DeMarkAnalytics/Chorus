#!/usr/bin/env bash
# test-hook-read-limit.sh — the Claude, Kiro and Antigravity hooks when Chorus never answers.
# (Codex / TRAE limits its own read: test-on-post-submit-for-verify.sh.)
#
# The real hooks and the real chorus-api.sh run over a fake `chorus` or `curl` that hangs:
#   submit hook -> the reminder still appears, with the exception for a design task
#   verify hook -> silent, whichever of its reads hangs
# Both within 13 s (two reads of 6 s at most), with no process or temp file left behind.
# A read that only fails (exit 1) keeps the verify hook's other reminders.
# Then chorus-api.sh alone: no limit unless asked, processes that ignore TERM, a bad limit.
# Bash 3.2 compatible; the cases run side by side.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
SANDBOX=$(mktemp -d)
trap 'rm -rf "$SANDBOX"' EXIT
mkdir -p "$SANDBOX/cli" "$SANDBOX/curl"

# HANG names what never answers: every tool, or only one (LIST_CALL: which chorus_list_tasks
# call). FAIL names a tool that exits 1. OLD_SERVER leaves out derivedStatus. A child that ignores TERM is
# the CLI itself (STUBBORN=cli) or the version check, which outlives its shell (STUBBORN=version).
cat > "$SANDBOX/cli/chorus" <<'SHIM'
#!/usr/bin/env bash
hang() {
  echo $$ >> "$CASE_DIR/pids"
  if [ -n "${STUBBORN:-}" ]; then trap '' TERM; fi
  sleep "${HANG_FOR:-60}"
}
if [ "$1" = "--version" ]; then
  if [ "${STUBBORN:-}" = version ]; then hang; fi
  echo 0.25.0
  exit 0
fi
if [ "$3" = "${FAIL:-}" ]; then exit 1; fi
call=1
if [ "$3" = chorus_list_tasks ]; then
  echo x >> "$CASE_DIR/lists"
  call=$(grep -c x "$CASE_DIR/lists")
fi
if [ "$HANG" = all ] || { [ "$HANG" = "$3" ] && [ "$call" = "${LIST_CALL:-1}" ]; }; then
  hang
fi
derived=',"derivedStatus":"done"'
if [ -n "${OLD_SERVER:-}" ]; then derived=""; fi
case "$3" in
  chorus_get_task) echo '{"uuid":"task-1","isDesign":true,"proposalUuid":"prop-1","project":{"uuid":"proj-1"}}' ;;
  chorus_get_proposal) echo '{"uuid":"prop-1","status":"approved","inputType":"idea","inputUuids":["idea-1"],"description":"'"${SLUG:+OpenSpec change slug: $SLUG}"'"}' ;;
  chorus_get_idea) echo '{"uuid":"idea-1"'"$derived"'}' ;;
  chorus_list_tasks) echo '{"tasks":[{"uuid":"task-1","status":"done"}],"total":1}' ;;
  chorus_get_documents) echo '{"documents":[],"total":0}' ;;
esac
SHIM
cat > "$SANDBOX/curl/curl" <<'SHIM'
#!/usr/bin/env bash
echo $$ >> "$CASE_DIR/pids"
exec sleep 60
SHIM
printf '#!/bin/sh\necho 1.0.0\n' > "$SANDBOX/cli/openspec"
chmod +x "$SANDBOX"/*/*

UUID=7a5c0000-0000-4000-8000-000000000009
run() { # <case> <VAR=value...> -- <command...>; writes out, rc and secs to the case directory
  local dir="$SANDBOX/run-$1" started=$SECONDS rc=0
  shift
  local vars=()
  while [ "$1" != "--" ]; do vars[${#vars[@]}]="$1"; shift; done
  shift
  mkdir -p "$dir/state" "$dir/openspec"
  cd "$dir" || return
  env -i HOME="$dir" CASE_DIR="$dir" CHORUS_URL=http://chorus.test CHORUS_API_KEY=cho_test \
    CHORUS_PLUGIN_STATE_ROOT="$dir/state" CHORUS_STATE_DIR="$dir/state" "${vars[@]}" "$@" \
    < "$SANDBOX/event-${EVENT:-none}" > "$dir/out" 2> "$dir/err" || rc=$?
  echo "$rc" > "$dir/rc"
  echo $((SECONDS - started)) > "$dir/secs"
}
: > "$SANDBOX/event-none"
for tool in chorus_submit_for_verify chorus_admin_verify_task; do
  printf '{"session_id":"s1","tool_name":"%s","tool_input":{"taskUuid":"%s"},"tool_response":{}}' "$tool" "$UUID" > "$SANDBOX/event-$tool"
  printf '{"conversationId":"c1","error":"","result":"","toolCall":{"args":{"Arguments":{"taskUuid":"%s"},"ServerName":"chorus","ToolName":"%s"},"name":"call_mcp_tool"}}' "$UUID" "$tool" > "$SANDBOX/event-agy-$tool"
done

# <plugin> <directory> <event prefix> <submit hook> <verify hook>
HOOKS="claude public/chorus-plugin/bin chorus on-post-submit-for-verify.sh on-post-verify-task.sh
kiro public/kiro-plugin/bin chorus on-post-submit-for-verify.sh on-post-verify-task.sh
agy public/agy-plugin/scripts agy-chorus on-post-tool.sh on-post-tool.sh"

# The verify hook's task-list reads, each hanging in turn: <label> <VAR=value...>
LIST_CASES="report-tasks HANG=chorus_list_tasks
archive-tasks HANG=chorus_list_tasks SLUG=demo
old-server-tasks HANG=chorus_list_tasks OLD_SERVER=1
old-server-quick-tasks HANG=chorus_list_tasks OLD_SERVER=1 LIST_CALL=2"

while read -r name dir ev submit verify; do
  for how in cli:all cli:chorus_get_proposal curl:all; do
    path="$SANDBOX/${how%%:*}:$PATH"
    no_cli=""
    if [ "${how%%:*}" = curl ]; then no_cli=1; fi
    EVENT="${ev}_submit_for_verify" run "$name-submit-$how" PATH="$path" HANG="${how#*:}" CHORUS_MCP_NO_CLI="$no_cli" -- "$BASH" "$REPO_ROOT/$dir/$submit" &
    EVENT="${ev}_admin_verify_task" run "$name-verify-$how" PATH="$path" HANG="${how#*:}" CHORUS_MCP_NO_CLI="$no_cli" -- "$BASH" "$REPO_ROOT/$dir/$verify" &
  done
  for hang in chorus_get_idea chorus_get_documents none; do
    EVENT="${ev}_admin_verify_task" run "$name-verify-cli:$hang" PATH="$SANDBOX/cli:$PATH" HANG="$hang" -- "$BASH" "$REPO_ROOT/$dir/$verify" &
  done
  while read -r label vars; do
    # shellcheck disable=SC2086 # several VAR=value words
    EVENT="${ev}_admin_verify_task" run "$name-verify-$label" PATH="$SANDBOX/cli:$PATH" $vars -- "$BASH" "$REPO_ROOT/$dir/$verify" &
  done <<EOF_CASES
$LIST_CASES
fails:chorus_get_idea HANG=none FAIL=chorus_get_idea
fails:chorus_get_documents HANG=none FAIL=chorus_get_documents
EOF_CASES
  # 8 s: longer than the hooks' 6 s, so a default limit would show.
  run "$name-api-unlimited" PATH="$SANDBOX/cli:$PATH" HANG=all HANG_FOR=8 -- "$BASH" "$REPO_ROOT/$dir/chorus-api.sh" mcp-tool chorus_get_task &
  run "$name-api-limited" PATH="$SANDBOX/cli:$PATH" HANG=none CHORUS_MCP_TIME_LIMIT=5 -- "$BASH" "$REPO_ROOT/$dir/chorus-api.sh" mcp-tool chorus_get_task &
  for who in cli version; do
    run "$name-api-stubborn-$who" PATH="$SANDBOX/cli:$PATH" HANG=all STUBBORN="$who" CHORUS_MCP_TIME_LIMIT=1 -- "$BASH" "$REPO_ROOT/$dir/chorus-api.sh" mcp-tool chorus_get_task &
  done
  echo keep > "$SANDBOX/keep-$name"
  run "$name-api-inherited" PATH="$SANDBOX/cli:$PATH" HANG=all CHORUS_MCP_TIME_LIMIT=1 headers_file="$SANDBOX/keep-$name" -- "$BASH" "$REPO_ROOT/$dir/chorus-api.sh" mcp-tool chorus_get_task &
  run "$name-api-badlimit" PATH="$SANDBOX/cli:$PATH" HANG=none CHORUS_MCP_TIME_LIMIT=abc -- "$BASH" "$REPO_ROOT/$dir/chorus-api.sh" mcp-tool chorus_get_task &
done <<EOF_HOOKS
$HOOKS
EOF_HOOKS
wait

PASS=0
FAIL=0
check() { # <label> <command...>
  local label="$1"
  shift
  if "$@"; then PASS=$((PASS + 1)); echo "  PASS  $label"; else FAIL=$((FAIL + 1)); echo "  FAIL  $label"; fi
}
within() { [ "$(cat "$1/secs")" -le "$2" ]; }
has() { case "$(cat "$1")" in *"$2"*) return 0 ;; esac; return 1; }
none_alive() { # waits up to 5 s: kill -0 also counts a dead process nobody has collected yet
  local p tries=0
  for p in $(cat "$1/pids"); do
    while kill -0 "$p" 2>/dev/null; do
      tries=$((tries + 1))
      if [ "$tries" -gt 25 ]; then return 1; fi
      sleep 0.2
    done
  done
}
no_temp_files() { [ -z "$(find "$1/state" -name '.mcp_*')" ]; }

for name in claude kiro agy; do
  for how in cli:all cli:chorus_get_proposal curl:all cli:chorus_get_idea cli:chorus_get_documents $(echo "$LIST_CASES" | cut -d' ' -f1); do
    for hook in submit verify; do
      # The submit hooks read none of these; the Kiro verify hook has no report or archive reminder.
      case "$name-$hook-$how" in
        *-submit-cli:chorus_get_idea|*-submit-cli:chorus_get_documents|*-submit-*-tasks) continue ;;
        kiro-verify-cli:chorus_get_documents|kiro-verify-report-tasks|kiro-verify-archive-tasks) continue ;;
      esac
      d="$SANDBOX/run-$name-$hook-$how"
      label="$name $hook, $how hangs"
      if [ "$name" = agy ]; then cat "$d"/state/conv/c1/pending/*.txt > "$d/text" 2>/dev/null; else cp "$d/out" "$d/text"; fi
      check "$label: within 13 s ($(cat "$d/secs") s)" within "$d" 13
      check "$label: exit code 0" [ "$(cat "$d/rc")" = 0 ]
      if [ "$hook" = submit ]; then
        check "$label: the reminder states the exception" has "$d/text" "whose proposal is not approved yet, do NOT verify it after a PASS"
      else
        check "$label: silent" [ ! -s "$d/text" ]
      fi
      check "$label: the read did hang" [ -s "$d/pids" ]
      check "$label: no process left" none_alive "$d"
      check "$label: no temp file left" no_temp_files "$d"
    done
  done
  # Control: the same answers without a hang do ask for the code review.
  d="$SANDBOX/run-$name-verify-cli:none"
  if [ "$name" = agy ]; then cat "$d"/state/conv/c1/pending/*.txt > "$d/text" 2>/dev/null; else cp "$d/out" "$d/text"; fi
  check "$name verify, nothing hangs: asks for the code review" has "$d/text" "gateway for idea idea-1"
  if [ "$name" != kiro ]; then check "$name verify, nothing hangs: asks for the report" has "$d/text" "create idea-completion report"; fi
  # An ordinary failure: the idea read falls back to the task lists, the documents read
  # costs only the report reminder.
  for tool in chorus_get_idea chorus_get_documents; do
    d="$SANDBOX/run-$name-verify-fails:$tool"
    if [ "$name" = agy ]; then cat "$d"/state/conv/c1/pending/*.txt > "$d/text" 2>/dev/null; else cp "$d/out" "$d/text"; fi
    check "$name verify, $tool fails: still asks for the code review" has "$d/text" "gateway for idea idea-1"
    check "$name verify, $tool fails: does not ask for the report" sh -c '! grep -q "create idea-completion report" "$1"' _ "$d/text"
  done
  d="$SANDBOX/run-$name-api-unlimited"
  check "$name chorus-api.sh: a slow call is not cut off without a limit" has "$d/out" '"uuid":"task-1"'
  d="$SANDBOX/run-$name-api-limited"
  check "$name chorus-api.sh: a call inside the limit prints its result" has "$d/out" '"uuid":"task-1"'
  check "$name chorus-api.sh: and does not wait for the limit" within "$d" 4
  check "$name chorus-api.sh: and prints nothing to stderr" [ ! -s "$d/err" ]
  for who in cli version; do
    d="$SANDBOX/run-$name-api-stubborn-$who"
    check "$name chorus-api.sh: a $who call that ignores TERM is killed ($(cat "$d/secs") s)" within "$d" 6
    check "$name chorus-api.sh: and fails" [ "$(cat "$d/rc")" != 0 ]
    check "$name chorus-api.sh: and leaves no process" none_alive "$d"
  done
  check "$name chorus-api.sh: a file named by an inherited variable is kept" [ -s "$SANDBOX/keep-$name" ]
  d="$SANDBOX/run-$name-api-badlimit"
  check "$name chorus-api.sh: a limit that is not a number is refused" has "$d/err" "must be a whole number of seconds"
done

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
