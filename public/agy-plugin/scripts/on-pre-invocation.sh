#!/usr/bin/env bash
# on-pre-invocation.sh — agy `PreInvocation` hook (fires before EVERY model call).
#
# Delivers the reminders queued by on-post-tool.sh / on-pre-tool.sh for THIS
# conversation (agy's PreToolUse/PostToolUse outputs cannot inject steps), then
# deletes them — so each reminder is injected exactly once and nothing is
# repeated per turn (agy docs: injected steps accumulate in history).
#
# A subagent whose Chorus session was closed at an idle Stop and that is
# re-awakened by a message gets its session reopened here (same session UUID).
#
# A worker subagent whose type was unknown at its start gets its session here.
#
# Fast path (nothing queued, nothing to open or reopen): local file checks only.
# Output: injectSteps JSON or {}; exit 0 always. Bash 3.2 compatible.

set -u
HOOK_FALLBACK='{}'
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=hook-lib.sh
. "${SCRIPT_DIR}/hook-lib.sh"

read_event
CONV=$(json_str conversationId)
[ -n "$CONV" ] || { emit_json '{}'; exit 0; }

# Subagent whose type or session was still open at its SessionStart.
SDIR=$(sub_dir "$CONV")
if [ -f "$SDIR/workflow-pending" ]; then
  [ -f "$SDIR/stopped" ] && rm -f "$SDIR/stopped"
  expire_sub_claim "$SDIR"
  # Another hook is opening the session: wait for it before one model call, not before each.
  if [ ! -s "$SDIR/workflow-pending" ]; then
    i=0
    while [ -d "$SDIR/claim" ] && [ ! -f "$SDIR/status" ] && [ "$i" -lt 10 ]; do
      echo waited > "$SDIR/workflow-pending"
      sleep 0.5 2>/dev/null || sleep 1
      i=$((i + 1))
    done
  fi
fi

# Re-awakened subagent: reopen its closed session.
if [ -f "$SDIR/status" ] && [ "$(cat "$SDIR/status")" = "closed" ] && [ -f "$SDIR/session" ] && chorus_configured; then
  SID=$(cat "$SDIR/session")
  RESP=$("$API" mcp-tool chorus_reopen_session "{\"sessionUuid\":\"${SID}\"}" 2>&1) || true
  # The answer decides: without the CLI, chorus-api.sh returns a refusal with exit code 0.
  REOPENED=0
  case "$RESP" in
    # Still open: its close or an earlier reopen went wrong, or a sibling of the same name has it.
    *"only closed sessions can be reopened"*) sub_session_in_use "$SDIR" || REOPENED=1 ;;
    *) [ -n "$(extract_uuid "$RESP")" ] && REOPENED=1 ;;
  esac
  if [ "$REOPENED" -eq 1 ]; then
    printf 'active' > "$SDIR/status"
  elif [ -f "$SDIR/workflow-pending" ]; then
    # Never told about this session, which a sibling of the same name may have now: open another.
    rm -rf "$SDIR/session" "$SDIR/status" "$SDIR/claim"
  fi
fi

# Once the subagent is named, the start hook writes the workflow (nothing for a reviewer). The
# mark goes only when its output is here: if this hook is killed before, the next one delivers.
if [ -f "$SDIR/workflow-pending" ]; then
  if [ -f "$SDIR/name" ] && { [ -f "$SDIR/status" ] || [ ! -d "$SDIR/claim" ]; }; then
    OUT=$(printf '%s' "$EVENT" | CHORUS_KEEP_WORKFLOW_MARK=1 "$BASH" "${SCRIPT_DIR}/on-session-start.sh") || OUT=""
    [ "$(cat "$SDIR/status" 2>/dev/null)" = "skipped" ] && rm -f "$SDIR/workflow-pending"
    if [ -n "$OUT" ] && [ "$OUT" != "{}" ]; then
      rm -f "$SDIR/workflow-pending"
      emit_json "$OUT"
      exit 0
    fi
  fi
fi

PENDING="$(conv_dir "$CONV")/pending"
TEXT=""
if [ -d "$PENDING" ]; then
  for f in $(ls "$PENDING" 2>/dev/null | sort); do
    case "$f" in .tmp.*) continue ;; esac
    [ -f "$PENDING/$f" ] || continue
    # Claim atomically so a concurrent PreInvocation cannot inject it twice.
    if mv "$PENDING/$f" "$PENDING/.claimed.$f.$$" 2>/dev/null; then
      PART=$(cat "$PENDING/.claimed.$f.$$")
      rm -f "$PENDING/.claimed.$f.$$"
      [ -n "$PART" ] || continue
      if [ -n "$TEXT" ]; then
        TEXT="${TEXT}

${PART}"
      else
        TEXT="$PART"
      fi
    fi
  done
fi

emit_inject "$TEXT"
exit 0
