#!/usr/bin/env bash
# on-post-tool.sh — agy `PostToolUse` hook (matcher "call_mcp_tool|mcp_chorus_chorus_.*|invoke_subagent").
#
# Chorus MCP calls arrive lazily as call_mcp_tool {ServerName:"chorus", ToolName,
# Arguments} or eagerly as mcp_chorus_<toolName> (= mcp_chorus_chorus_*). Arguments may be a JSON object or a
# Python-repr string, so UUIDs are pattern-matched (arg_uuid), never JSON-parsed.
#   chorus_pm_submit_proposal -> proposal-reviewer reminder
#   chorus_submit_for_verify  -> task-reviewer reminder
#   chorus_admin_verify_task  -> OpenSpec-archive / code-review gateway / report reminders
# The reminder is QUEUED for this conversation's next PreInvocation (agy's
# PostToolUse output is `{}` only — it cannot inject steps).
#
# invoke_subagent: the result carries each new subagent's conversationId. Record
# their names, then open the workers' Chorus sessions (on-subagent-start.sh parity). A session is
# closed by the subagent's own Stop with fullyIdle=true — NOT here, because
# invoke_subagent returns immediately while the subagent runs asynchronously.
#
# Output: {} ; exit 0 always. Bash 3.2 compatible.

set -u
HOOK_FALLBACK='{}'
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=hook-lib.sh
. "${SCRIPT_DIR}/hook-lib.sh"
# shellcheck source=reminders.sh
. "${SCRIPT_DIR}/reminders.sh"

read_event
chorus_configured || { emit_json '{}'; exit 0; }
NAME=$(tool_name)
CONV=$(json_str conversationId)
ERR=$(json_str error)

# ----- subagent spawn -----
if [ "$NAME" = "invoke_subagent" ]; then
  IDS=$(spawned_sub_ids)
  NAMES=$(spawn_names)
  COMMON=$(printf '%s\n' "$NAMES" | common_sub_name) || COMMON=""
  PAIRED=0
  [ "$(printf '%s\n' "$IDS" | wc -l)" -eq "$(printf '%s\n' "$NAMES" | wc -l)" ] && PAIRED=1
  # Name every subagent before the first (slow) session call: each one waits for its name.
  IDX=0
  for SUB in $IDS; do
    IDX=$((IDX + 1))
    SDIR=$(sub_dir "$SUB")
    SNAME="$COMMON"
    [ "$PAIRED" -eq 1 ] && SNAME=$(printf '%s\n' "$NAMES" | sed -n "${IDX}p")
    if [ -z "$SNAME" ]; then
      # A mixed batch without one id per name: any of them could be a reviewer.
      write_file "$SDIR/status" skipped
      SNAME=self
    fi
    [ -d "$SDIR/claim" ] || write_file "$SDIR/name" "$(sub_session_name "$SNAME" "$SUB")"
  done
  # Without ids or an error, unnamed subagents may be running: they need the record.
  SPAWN=$(spawn_file)
  if [ -n "$SPAWN" ] && [ -n "$IDS$ERR" ]; then rm -f "$SPAWN"; fi
  for SUB in $IDS; do
    # A subagent that has ended before it had a session gets one if it is woken again.
    SDIR=$(sub_dir "$SUB")
    [ -f "$SDIR/stopped" ] && continue
    open_sub_session "$SUB" "$(cat "$SDIR/name" 2>/dev/null)" "$CONV" >/dev/null
    [ -f "$SDIR/stopped" ] && close_sub_session "$SUB"
  done
  emit_json '{}'
  exit 0
fi

# ----- Chorus workflow MCP calls -----
TOOL=""
case "$NAME" in
  call_mcp_tool)
    [ "$(tool_arg ServerName)" = "chorus" ] && TOOL=$(tool_arg ToolName)
    ;;
  mcp_chorus_*)
    TOOL="${NAME#mcp_chorus_}"
    ;;
esac
if [ -z "$TOOL" ] || [ -n "$ERR" ]; then
  emit_json '{}'
  exit 0
fi

result_title() {
  [ "$HAVE_JQ" -eq 1 ] || return 0
  result_text | jq -r '.title // .proposal.title // .task.title // empty' 2>/dev/null || true
}

# The reminders only read. A server that hangs may cost 6 s per read, not the reminder.
export CHORUS_MCP_TIME_LIMIT=6

TEXT=""
case "$TOOL" in
  chorus_pm_submit_proposal)
    TEXT=$(reminder_submit_proposal "$(arg_uuid proposalUuid)" "$(result_title)")
    ;;
  chorus_submit_for_verify)
    TEXT=$(reminder_submit_for_verify "$(arg_uuid taskUuid)" "$(result_title)")
    ;;
  chorus_admin_verify_task)
    PROJECT_ROOT_EV=$(json_str cwd)
    TEXT=$(reminder_verify_task "$(arg_uuid taskUuid)" "${PROJECT_ROOT_EV:-$PWD}")
    ;;
esac

[ -n "$TEXT" ] && queue_reminder "$CONV" "$TEXT"
emit_json '{}'
exit 0
