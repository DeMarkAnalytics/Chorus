#!/usr/bin/env bash
# on-post-submit-proposal.sh — PostToolUse hook for chorus_pm_submit_proposal
# Triggered after a proposal is submitted for review.
# Reminds the main agent to request review through Chorus.

set -euo pipefail

# Swarm worker children (CHORUS_SWARM_WORKER=1) carry only a scoped chw_ attempt
# credential and must not run session/plugin automation: no-op.
if [ "${CHORUS_SWARM_WORKER:-}" = "1" ]; then exit 0; fi

# Check userConfig toggle — default enabled
if [ "${CLAUDE_PLUGIN_OPTION_ENABLEPROPOSALREVIEWER:-true}" != "true" ]; then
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

# Extract proposalUuid from tool_input
PROPOSAL_UUID=$(echo "$EVENT" | jq -r '.tool_input.proposalUuid // empty' 2>/dev/null) || true

if [ -z "$PROPOSAL_UUID" ]; then
  exit 0
fi

# Extract proposal title from tool_response if available
PROPOSAL_TITLE=$(echo "$EVENT" | jq -r '.tool_response.title // empty' 2>/dev/null) || true
TITLE_DISPLAY=""
if [ -n "$PROPOSAL_TITLE" ]; then
  TITLE_DISPLAY=" '${PROPOSAL_TITLE}'"
fi

# Max rounds config (0 leaves the three-round Chorus cap in effect)
MAX_ROUNDS="${CLAUDE_PLUGIN_OPTION_MAXPROPOSALREVIEWROUNDS:-3}"
case "$MAX_ROUNDS" in
  1|2) ;;
  *) MAX_ROUNDS=3 ;;
esac

CONTEXT="[Chorus Plugin — Proposal Submitted for Review]
Proposal${TITLE_DISPLAY} (UUID: ${PROPOSAL_UUID}) has been submitted.

Max review rounds: ${MAX_ROUNDS} for both routed and local review.

ACTION REQUIRED: For managed Ideas, only the active orchestrator asks; the developer or product delegate submits and leaves dispatch to the orchestrator. For unmanaged work, the submitter asks. If the round exceeds ${MAX_ROUNDS}, stop and ask a person before requesting or starting a reviewer. Call \`chorus_request_review\` with targetType=proposal, targetUuid=${PROPOSAL_UUID:-<uuid>}, and the current round (1–3). Omit \`reviewerUuid\`. On \`requested\`, end the turn without polling. On \`self_review\`, start the matching read-only reviewer sub-agent. If the tool is missing or an older server requires \`reviewerUuid\`, take that local fallback once.

Local reviewer fallback instructions:

Example:
  Agent({ subagent_type: \"chorus:proposal-reviewer\", prompt: \"Review proposal ${PROPOSAL_UUID}. Max review rounds: ${MAX_ROUNDS}. First, read existing comments to count previous VERDICTs and determine your round number. If your round exceeds ${MAX_ROUNDS}, skip the review and post a comment saying the round limit was reached and a human decision is needed, and post no VERDICT (this tells the main agent to stop rather than substitute its own verdict). Otherwise, proceed with review. Post your VERDICT as a comment on the proposal.\" })

The reviewer is read-only and will post its VERDICT as a comment on the proposal.

Wait for the reviewer to complete (its completion notification), then read this round's \`VERDICT:\` comment with chorus_get_comments — on THIS proposal, posted after you dispatched the reviewer. Do not settle for an older VERDICT from a previous round:
- **VERDICT: PASS** — Follow the proposal approval gate. Use chorus_admin_approve_proposal only if that gate gives you authority to approve. Otherwise, leave approval to the human owner.
- **VERDICT: PASS WITH NOTES** — Follow the same approval gate and include the notes.
- **VERDICT: FAIL** — Send the findings to the actor authorized to reject and route fixes via chorus_pm_reject_proposal.

IMPORTANT: the launch result is not the verdict — these reviewer subagent types report an async launch regardless of the flag you pass. Do NOT approve or reject before you have read this round's VERDICT comment. If it is missing, check what the reviewer did post: a comment reporting the round limit was reached, or any other explicit refusal to review, is a deliberate escalation — STOP: do not respawn, do not self-review, do not post a VERDICT of your own; leave it pending the human's decision. If it posted nothing at all, respawn once and apply this same check again to what the retry posts — an explicit refusal still means STOP; only a second true silence lets you review the proposal yourself as a read-only pass and post the VERDICT. Absence is never a PASS."

"$API" hook-output "" "$CONTEXT" "PostToolUse"
