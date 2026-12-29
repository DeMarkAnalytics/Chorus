#!/usr/bin/env bash
# on-post-submit-for-verify.sh — Kiro `postToolUse` hook matched to
# @chorus/chorus_submit_for_verify.
#
# Kiro contract: postToolUse delivers {tool_name, tool_input,
# tool_response, ...} on STDIN; on exit 0 the hook's STDOUT is added to
# the agent's context as PLAIN TEXT (no additionalContext JSON envelope).
#
# Behavior: request review through Chorus, with a local reviewer fallback
# subagent before admin verification. If the event carries no parseable
# taskUuid -> exit 0 with NO output (no broken nudge).
# A design task is verified only after its proposal is approved, so until then
# the nudge says to check the design and wait instead.
#
# Bash 3.2 compatible (CLAUDE.md pitfall #10).

set -euo pipefail

# Config toggle — default enabled (Kiro analog of CC's ENABLETASKREVIEWER).
if [ "${CHORUS_ENABLE_TASK_REVIEWER:-true}" != "true" ]; then
  exit 0
fi

EVENT=""
if [ ! -t 0 ]; then
  EVENT=$(cat)
fi
if [ -z "$EVENT" ]; then
  exit 0
fi

# Extract taskUuid from tool_input; silent exit if missing/unparseable.
TASK_UUID=""
if command -v jq >/dev/null 2>&1; then
  TASK_UUID=$(printf '%s' "$EVENT" | jq -r '.tool_input.taskUuid // empty' 2>/dev/null) || true
fi
if [ -z "$TASK_UUID" ]; then
  exit 0
fi

# Optional task title from tool_response.
TITLE_DISPLAY=""
if command -v jq >/dev/null 2>&1; then
  TASK_TITLE=$(printf '%s' "$EVENT" | jq -r '.tool_response.title // empty' 2>/dev/null) || true
  if [ -n "${TASK_TITLE:-}" ]; then
    TITLE_DISPLAY=" '${TASK_TITLE}'"
  fi
fi

# Max review rounds (0 leaves the three-round Chorus cap in effect). Kiro analog of CC's
# CLAUDE_PLUGIN_OPTION_MAXTASKREVIEWROUNDS.
MAX_ROUNDS="${CHORUS_MAX_TASK_REVIEW_ROUNDS:-3}"
case "$MAX_ROUNDS" in
  1|2) ;;
  *) MAX_ROUNDS=3 ;;
esac

API="$(cd "$(dirname "$0")" && pwd)/chorus-api.sh"

# This hook only reads. A server that hangs may cost 6 s per read, not the hook.
export CHORUS_MCP_TIME_LIMIT=6

# Is this a design task whose proposal is not approved yet? yes | no | unknown (a read failed).
DESIGN_WAITS=unknown
TASK_JSON=$("$API" mcp-tool chorus_get_task "$(jq -nc --arg u "$TASK_UUID" '{taskUuid: $u}')" 2>/dev/null) || TASK_JSON=""
IS_DESIGN=$(printf '%s' "$TASK_JSON" | jq -r 'if .uuid then .isDesign == true else empty end' 2>/dev/null) || IS_DESIGN=""
if [ "$IS_DESIGN" = "false" ]; then
  DESIGN_WAITS=no
elif [ "$IS_DESIGN" = "true" ]; then
  PROPOSAL_UUID=$(printf '%s' "$TASK_JSON" | jq -r '.proposalUuid // empty' 2>/dev/null) || PROPOSAL_UUID=""
  PROPOSAL_JSON=$("$API" mcp-tool chorus_get_proposal "$(printf '{"proposalUuid":"%s"}' "$PROPOSAL_UUID")" 2>/dev/null) || PROPOSAL_JSON=""
  PROPOSAL_STATUS=$(printf '%s' "$PROPOSAL_JSON" | jq -r '.status // empty' 2>/dev/null) || PROPOSAL_STATUS=""
  case "$PROPOSAL_STATUS" in
    approved) DESIGN_WAITS=no ;;
    "") ;;
    *) DESIGN_WAITS=yes ;;
  esac
fi

PASS_LINES="- VERDICT: PASS — Follow the task verification gate. Only the authorized verifier marks AC and calls chorus_admin_verify_task.
- VERDICT: PASS WITH NOTES — Follow the same verification gate and include the notes."
if [ "$DESIGN_WAITS" = "yes" ]; then
  PASS_LINES="- VERDICT: PASS / PASS WITH NOTES — Do NOT verify the task now: this is a design task, and its proposal is not approved yet. Check the design against the task: every screen and state it lists has a linked frame with a captured image, or a reason for leaving it out. Then leave the task submitted and wait for the proposal's approval."
elif [ "$DESIGN_WAITS" = "unknown" ]; then
  PASS_LINES="${PASS_LINES}
- If this is a design task (\`isDesign\` on chorus_get_task) whose proposal is not approved yet, do NOT verify it after a PASS: check the design against the task, then wait for the proposal's approval."
fi

printf '%s\n' "[Chorus Plugin — Task Submitted for Verification]
Task${TITLE_DISPLAY} (UUID: ${TASK_UUID}) has been submitted for verification.

Max review rounds: ${MAX_ROUNDS} for both routed and local review.

ACTION REQUIRED: For managed Ideas, only the active orchestrator asks; the developer or product delegate submits and leaves dispatch to the orchestrator. For unmanaged work, the submitter asks. If the round exceeds ${MAX_ROUNDS}, stop and ask a person before requesting or starting a reviewer. Call \`chorus_request_review\` with targetType=task, targetUuid=${TASK_UUID:-<uuid>}, and the current round (1–3). Before ending a managed last-task submission turn, request any due aggregate review too. Omit \`reviewerUuid\`. On \`requested\`, end the turn without polling. On \`self_review\`, start the matching read-only reviewer sub-agent. If the tool is missing or an older server requires \`reviewerUuid\`, take that local fallback once.

Local reviewer fallback instructions:

In Kiro, hand the reviewer this task (auto-selected by its description; also invokable as /chorus-task-reviewer): \"Review task ${TASK_UUID}. Max review rounds: ${MAX_ROUNDS}. First, read existing comments to count previous VERDICTs and determine your round number. If your round exceeds ${MAX_ROUNDS}, skip the review and post a comment saying the round limit was reached and a human decision is needed, and post no VERDICT (this tells the main agent to stop rather than substitute its own verdict). Otherwise, proceed with the review and post your VERDICT as a comment on the task.\"

The reviewer is read-only (tools: read + @chorus) and posts its VERDICT as a comment on the task. Wait for the \`subagent\` call to return, then read this round's \`VERDICT:\` comment with chorus_get_comments — on THIS task, posted after you dispatched the reviewer. Do not settle for an older VERDICT from a previous round:
${PASS_LINES}
- VERDICT: FAIL — Leave verification pending. Send the findings to the actor authorized to reopen via chorus_admin_reopen_task and route fixes.

IMPORTANT: the \`subagent\` call's own return value is not the verdict — base the decision on the comment. Do NOT verify or reopen before you have read this round's VERDICT comment. If it is missing, check what the reviewer did post: a comment reporting the round limit was reached, or any other explicit refusal to review, is a deliberate escalation — STOP: do not respawn, do not self-review, do not post a VERDICT of your own; leave it pending the human's decision. If it posted nothing at all, respawn once and apply this same check again to what the retry posts — an explicit refusal still means STOP; only a second true silence lets you review the task yourself as a read-only pass and post the VERDICT. Absence is never a PASS."

exit 0
