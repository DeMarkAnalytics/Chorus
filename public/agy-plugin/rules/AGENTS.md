# Chorus (AI-DLC) — always-on rule

This workspace is connected to **Chorus**, an AI-agent + human collaboration platform that runs the
AI-DLC lifecycle: `Idea -> Proposal -> Document + Task -> Execute -> Verify -> Done`. Its philosophy
is the **Reversed Conversation**: AI proposes, humans verify.

- **Use the Chorus skills.** For long-horizon work, follow AI-DLC through the stage skills rather than
  coding ad hoc: `/chorus` (overview, shared tools, permissions), `/chorus-idea`, `/chorus-proposal`,
  `/chorus-develop`, `/chorus-review`, `/chorus-yolo`, `/chorus-quick-dev`, `/chorus-orchestrate`,
  `/chorus-research`, `/chorus-brainstorm`, `/chorus-openspec-aware`, `/chorus-spec-lite`,
  `/chorus-docs`, `/chorus-cli`. Use `chorus_search` to find the idea/proposal/task the user means.
- **Chorus tools.** They live on the global MCP server `chorus`: call them with `call_mcp_tool`
  (`ServerName: "chorus"`, `ToolName: "chorus_<tool>"`). The skills write bare names such as
  `chorus_get_task`.
- **Hooks do the bookkeeping.** The `SessionStart` hook checks you in and injects your Chorus identity
  and the resolved `## Spec Mode`. After `chorus_pm_submit_proposal`, `chorus_submit_for_verify` and
  `chorus_admin_verify_task`, the hook directs the authorized caller to request review without `reviewerUuid`.
  End the turn on `requested`. Start the matching read-only reviewer via `invoke_subagent` only on
  `self_review` or an older-server fallback. Worker subagents get their own Chorus session at their
  `SessionStart`. Never call `chorus_create_session` or `chorus_close_session` yourself.
- **Local reviewers are asynchronous.** `invoke_subagent` returns immediately; wait for the subagent's
  completion message, then read THIS round's `VERDICT:` comment with `chorus_get_comments`. The
  completion message is not the verdict, and absence is never a PASS.
- **Stay in your permission set.** Chorus enforces permissions server-side from the API key's preset.
  Surface a missing permission to the human instead of looping.
- **Keep the human in the verify seat.** Outside `/chorus-yolo`, get explicit human confirmation before
  irreversible gates. Never merge or push without explicit human approval. One exception: when the
  task's `delivery` sends its work to the idea's branch, that option being on is the approval to push
  to that branch and to the task's temporary branch, and to open the draft PR, also when the project started with the option on. The idea's assigned agent may take the shared PRs of its group out of draft when Chorus reports `canLeaveDraft: true`. A person merges the PRs.
- **Headless rule.** When `CHORUS_DAEMON_HEADLESS=1` (a Chorus daemon wake — no human at the terminal),
  never call `ask_question` or wait on terminal input. Ask through Chorus instead: an approval request
  (`chorus_request_approval`) for one decision with fixed answers, a question or elaboration round for
  several questions or a free-text answer, or a `chorus_add_comment` that @mentions the responsible
  human when the server has no `chorus_request_approval`. A skill step that names a Chorus channel for
  its question (an @mention comment, a round) keeps it. Then end the turn without polling.
