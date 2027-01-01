#!/usr/bin/env bash
# on-post-submit-for-verify.sh — Codex / TRAE CLI PostToolUse hook for chorus_submit_for_verify.
#
# Shared by both runtimes; hook-runtime.sh picks the sub-agent wording
# (Codex spawn_agent vs TRAE Agent tool) and parses either tool_response shape.
# Bash 3.2 compatible (CLAUDE.md pitfall #10).
#
# Reminds the main agent to request review through Chorus. A design task is verified
# only after its proposal is approved, so until then the reminder says to check
# the design and wait instead.

set -euo pipefail

# Swarm worker children (CHORUS_SWARM_WORKER=1) carry only a scoped chw_ attempt
# credential and must not run session/plugin automation: no-op.
if [ "${CHORUS_SWARM_WORKER:-}" = "1" ]; then exit 0; fi

DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=./hook-output.sh
source "${DIR}/hook-output.sh"
# shellcheck source=./hook-runtime.sh
source "${DIR}/hook-runtime.sh"
RUNTIME=$(chorus_hook_runtime "$DIR")

# CHORUS_MCP_CALL overrides the MCP caller (tests).
MCP="${CHORUS_MCP_CALL:-${DIR}/chorus-mcp-call.sh}"

EVENT=""
if [ ! -t 0 ]; then EVENT=$(cat); fi

# Extract the UUID from tool_response (object or JSON-encoded string);
# fall back to tool_input / post_tool_use.tool_input.
TASK_UUID=$(chorus_event_uuid "$EVENT" taskUuid)

# Is this a design task whose proposal is not approved yet? Prints yes | no | unknown (a read failed).
design_waits() {
  local task_json is_design proposal_uuid proposal_json status
  task_json=$("$MCP" chorus_get_task "$(jq -nc --arg u "$TASK_UUID" '{taskUuid: $u}')") || task_json=""
  is_design=$(printf '%s' "$task_json" | jq -r 'if .uuid then .isDesign == true else empty end') || is_design=""
  [ -n "$is_design" ] || { echo unknown; return 0; }
  [ "$is_design" = "true" ] || { echo no; return 0; }
  proposal_uuid=$(printf '%s' "$task_json" | jq -r '.proposalUuid // empty') || proposal_uuid=""
  proposal_json=$("$MCP" chorus_get_proposal "$(printf '{"proposalUuid":"%s"}' "$proposal_uuid")") || proposal_json=""
  status=$(printf '%s' "$proposal_json" | jq -r '.status // empty') || status=""
  case "$status" in
    approved) echo no ;;
    "") echo unknown ;;
    *) echo yes ;;
  esac
}

# hooks.json allows 10 s, so a server that hangs may cost 6 s, not the reminder. The exec matters:
# Codex waits until stderr closes, and the subshell would hold it open.
DESIGN_WAITS=unknown
if [ -n "$TASK_UUID" ]; then
  read -r -t 6 DESIGN_WAITS < <(exec 2>/dev/null; design_waits) || DESIGN_WAITS=unknown
fi

PASS_LINES="- **VERDICT: PASS / PASS WITH NOTES** — Follow the task verification gate. Only the authorized verifier marks AC and calls chorus_admin_verify_task."
if [ "$DESIGN_WAITS" = "yes" ]; then
  PASS_LINES="- **VERDICT: PASS / PASS WITH NOTES** — Do NOT verify the task now: this is a design task, and its proposal is not approved yet. Check the design against the task: every screen and state it lists has a linked frame with a captured image, or a reason for leaving it out. Then leave the task submitted and wait for the proposal's approval."
elif [ "$DESIGN_WAITS" = "unknown" ]; then
  PASS_LINES="${PASS_LINES}
- If this is a design task (\`isDesign\` on chorus_get_task) whose proposal is not approved yet, do NOT verify it after a PASS: check the design against the task, then wait for the proposal's approval."
fi

CTX="[Chorus — Task Submitted for Verification]
Task ${TASK_UUID:-<uuid>} has been submitted for verification.

ACTION REQUIRED: For managed Ideas, only the active orchestrator asks; the developer or product delegate submits and leaves dispatch to the orchestrator. For unmanaged work, the submitter asks. Call \`chorus_request_review\` with targetType=task, targetUuid=${TASK_UUID:-<uuid>}, and the current round (1–3). Before ending a managed last-task submission turn, request any due aggregate review too. Omit \`reviewerUuid\`. On \`requested\`, end the turn without polling. On \`self_review\`, start the matching read-only reviewer sub-agent. If the tool is missing or an older server requires \`reviewerUuid\`, take that local fallback once. Stop at the 3-round cap and ask a person.

Local reviewer fallback instructions:"

if [ "$RUNTIME" = "trae" ]; then
  SPAWN="How to spawn (TRAE Agent tool; the sub-agent loads the reviewer skill first):
  Agent({
    description: \"Chorus task review\",
    prompt: \"Load the chorus:chorus-task-reviewer skill with the Skill tool, then review Chorus task ${TASK_UUID:-<uuid>}. Max review rounds: 3. Post VERDICT as a comment.\",
    run_in_background: false
  })

This gate depends on the verdict, so run the reviewer in the foreground and wait for it. Routine entity-backed reviewers start from a fresh context; put any material parent-conversation state into the prompt. Use SendMessage to continue an existing reviewer."
else
  SPAWN="How to spawn (mount the reviewer skill explicitly):
  reviewer = spawn_agent({
    items: [
      { type: \"skill\", name: \"Chorus Task Reviewer\", path: \"chorus:chorus-task-reviewer\" },
      { type: \"text\",  text: \"Review Chorus task ${TASK_UUID:-<uuid>}. Max review rounds: 3. Post VERDICT as a comment.\" }
    ]
  })
  wait_agent({ targets: [reviewer.agent_id] })
  close_agent({ target: reviewer.agent_id })    # completed != closed

This gate depends on the verdict, so wait here. Routine entity-backed reviewers use a fresh context; set \`fork_context: true\` only when material parent-conversation state cannot be conveyed in the text item. Use \`send_input\` for an active reviewer and \`resume_agent\` only for one that was previously closed."
fi

CTX="${CTX}

${SPAWN}

The reviewer is read-only (read-only sandbox) and posts its VERDICT as a comment. After it returns, read THIS round's \`VERDICT:\` comment on the task — the one posted after you dispatched the reviewer, not an older round's. Do not verify or reopen before you have read it:
${PASS_LINES}
- **VERDICT: FAIL** — Leave verification pending. Send the findings to the actor authorized to reopen via chorus_admin_reopen_task and route fixes."

hook_output "" "$CTX" "PostToolUse"
