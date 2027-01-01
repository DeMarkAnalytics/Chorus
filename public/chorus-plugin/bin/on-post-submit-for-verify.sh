#!/usr/bin/env bash
# on-post-submit-for-verify.sh — PostToolUse hook for chorus_submit_for_verify
# Triggered after a task is submitted for verification.
# Reminds the main agent to request review through Chorus.
# A design task is verified only after its proposal is approved, so until then
# the reminder says to check the design and wait instead.

set -euo pipefail

# Swarm worker children (CHORUS_SWARM_WORKER=1) carry only a scoped chw_ attempt
# credential and must not run session/plugin automation: no-op.
if [ "${CHORUS_SWARM_WORKER:-}" = "1" ]; then exit 0; fi

# Check userConfig toggle — default enabled
if [ "${CLAUDE_PLUGIN_OPTION_ENABLETASKREVIEWER:-true}" != "true" ]; then
  exit 0
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
API="${SCRIPT_DIR}/chorus-api.sh"

# Read event JSON from stdin (PostToolUse hook input)
EVENT=""
if [ ! -t 0 ]; then
  EVENT=$(cat)
fi

if [ -z "$EVENT" ]; then
  exit 0
fi

# Extract taskUuid from tool_input
TASK_UUID=$(echo "$EVENT" | jq -r '.tool_input.taskUuid // empty' 2>/dev/null) || true

if [ -z "$TASK_UUID" ]; then
  exit 0
fi

# Extract task title from tool_response if available
TASK_TITLE=$(echo "$EVENT" | jq -r '.tool_response.title // empty' 2>/dev/null) || true
TITLE_DISPLAY=""
if [ -n "$TASK_TITLE" ]; then
  TITLE_DISPLAY=" '${TASK_TITLE}'"
fi

# Max rounds config (0 leaves the three-round Chorus cap in effect)
MAX_ROUNDS="${CLAUDE_PLUGIN_OPTION_MAXTASKREVIEWROUNDS:-3}"
case "$MAX_ROUNDS" in
  1|2) ;;
  *) MAX_ROUNDS=3 ;;
esac

# Keep chorus-api.sh's temp files under this session's state directory.
CHORUS_SESSION_ID=$(printf '%s' "$EVENT" | jq -r '.session_id // .sessionId // empty' 2>/dev/null) || true
export CHORUS_SESSION_ID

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

PASS_LINES="- **VERDICT: PASS** — Follow the task verification gate. Only the authorized verifier marks AC and calls chorus_admin_verify_task.
- **VERDICT: PASS WITH NOTES** — Follow the same verification gate and include the notes."
if [ "$DESIGN_WAITS" = "yes" ]; then
  PASS_LINES="- **VERDICT: PASS / PASS WITH NOTES** — Do NOT verify the task now: this is a design task, and its proposal is not approved yet. Check the design against the task: every screen and state it lists has a linked frame with a captured image, or a reason for leaving it out. Then leave the task submitted and wait for the proposal's approval."
elif [ "$DESIGN_WAITS" = "unknown" ]; then
  PASS_LINES="${PASS_LINES}
- If this is a design task (\`isDesign\` on chorus_get_task) whose proposal is not approved yet, do NOT verify it after a PASS: check the design against the task, then wait for the proposal's approval."
fi

CONTEXT="[Chorus Plugin — Task Submitted for Verification]
Task${TITLE_DISPLAY} (UUID: ${TASK_UUID}) has been submitted for verification.

Max review rounds: ${MAX_ROUNDS} for both routed and local review.

ACTION REQUIRED: For managed Ideas, only the active orchestrator asks; the developer or product delegate submits and leaves dispatch to the orchestrator. For unmanaged work, the submitter asks. If the round exceeds ${MAX_ROUNDS}, stop and ask a person before requesting or starting a reviewer. Call \`chorus_request_review\` with targetType=task, targetUuid=${TASK_UUID:-<uuid>}, and the current round (1–3). Before ending a managed last-task submission turn, request any due aggregate review too. Omit \`reviewerUuid\`. On \`requested\`, end the turn without polling. On \`self_review\`, start the matching read-only reviewer sub-agent. If the tool is missing or an older server requires \`reviewerUuid\`, take that local fallback once.

Local reviewer fallback instructions:

Example:
  Agent({ subagent_type: \"chorus:task-reviewer\", prompt: \"Review task ${TASK_UUID}. Max review rounds: ${MAX_ROUNDS}. First, read existing comments to count previous VERDICTs and determine your round number. If your round exceeds ${MAX_ROUNDS}, skip the review and post a comment saying the round limit was reached and a human decision is needed, and post no VERDICT (this tells the main agent to stop rather than substitute its own verdict). Otherwise, proceed with review. Post your VERDICT as a comment on the task.\" })

The reviewer is read-only and will post its VERDICT as a comment on the task.

Wait for the reviewer to complete (its completion notification), then read this round's \`VERDICT:\` comment with chorus_get_comments — on THIS task, posted after you dispatched the reviewer. Do not settle for an older VERDICT from a previous round:
${PASS_LINES}
- **VERDICT: FAIL** — Leave verification pending. Send the findings to the actor authorized to reopen via chorus_admin_reopen_task and route fixes.

IMPORTANT: the launch result is not the verdict — these reviewer subagent types report an async launch regardless of the flag you pass. Do NOT verify or reopen before you have read this round's VERDICT comment. If it is missing, check what the reviewer did post: a comment reporting the round limit was reached, or any other explicit refusal to review, is a deliberate escalation — STOP: do not respawn, do not self-review, do not post a VERDICT of your own; leave it pending the human's decision. If it posted nothing at all, respawn once and apply this same check again to what the retry posts — an explicit refusal still means STOP; only a second true silence lets you review the task yourself as a read-only pass and post the VERDICT. Absence is never a PASS."

"$API" hook-output "" "$CONTEXT" "PostToolUse"
