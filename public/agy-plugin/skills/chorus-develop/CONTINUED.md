<!-- agy-continued-from: SKILL.md (chorus-develop); the first part of this skill is SKILL.md -->
### Step 8: Submit for Verification

**Subagents** — checkout first:
```
chorus_session_checkout_task({ sessionUuid: "<session-uuid>", taskUuid: "<task-uuid>" })
```

Then submit:
```
chorus_submit_for_verify({
  taskUuid: "<task-uuid>",
  summary: "Implemented auth feature:\n- Added login/logout endpoints\n- JWT middleware\n- 95% test coverage\n- All AC self-checked (3/3 passed)"
})
```

> `to_verify` does NOT unblock downstream tasks — only `done` (after admin verification) does.

> **Review Subagent:** After `chorus_submit_for_verify`, the plugin's `PostToolUse` hook queues a nudge (injected before your next model call) instructing you to spawn the `chorus-task-reviewer` — an independent, read-only review subagent (`tools: [read_file, run_command, call_mcp_tool]`, no file-edit tools). You MUST spawn it yourself (it is NOT auto-launched) with `invoke_subagent` (`TypeName: "chorus-task-reviewer"`) and wait for its completion message — `invoke_subagent` returns immediately and the subagent messages you when it finishes. The reviewer posts a VERDICT comment on the task — that comment, not the `invoke_subagent` result or the subagent's message, is the verdict.

After the reviewer completes, read **this round's** VERDICT:
```
chorus_get_comments({ targetType: "task", targetUuid: "<task-uuid>" })
```
Find the `VERDICT:` comment posted **after you dispatched the reviewer** — not an older round's — and act on it. Do not verify or reopen before you have read that comment:

- **VERDICT: PASS** — All AC verified, no issues. Proceed to admin verification.
- **VERDICT: PASS WITH NOTES** — All AC verified, minor notes. Proceed to admin verification (notes are non-blocking).
- **VERDICT: FAIL** — BLOCKERs found. Do NOT verify. Fix the BLOCKERs listed in the reviewer's comment, then resubmit.

If no new `VERDICT:` comment appears after the reviewer returns, check what it *did* post. A comment reporting that the round limit was reached, or any other explicit refusal to review, is a deliberate escalation to a human: STOP — do not respawn, do not self-review, do not post a VERDICT of your own. If it posted nothing at all, respawn it ONCE, telling it to stay within its turn budget and reserve its last turns for the VERDICT, then apply this same check again to what the retry posts. An explicit refusal from the retry still means STOP; only a second true silence lets you review the task yourself as a read-only pass using the checklist and POST the VERDICT comment. **Absence is never a PASS.**

> **Final code-review gateway (after the Idea's LAST task is verified):** when the task you just verified is the **last** task of its idea-rooted proposal, the feature is about to ship — the `PostToolUse` hook injects a reminder to spawn the `chorus-code-reviewer` subagent. Spawn it yourself with `invoke_subagent` (`TypeName: "chorus-code-reviewer"`) and wait for its completion message, passing the `ideaUuid` + round number; then read THIS round's `VERDICT` comment on the idea before deciding. It reviews the Idea's **aggregate** code change across all its tasks (cross-task integration, architecture, security, regression, feature-level coverage) and posts one `VERDICT` comment on the **idea**. `PASS` / `PASS WITH NOTES` → ship; `FAIL` → fix via `/chorus-quick-dev` (`chorus_create_tasks` with `proposalUuid` set to the current approved proposal so the fix tasks attach to it — do NOT reopen the verified tasks). Group related small BLOCKERs by default; split only materially large or independently testable fixes. Require AC self-check, independent task review, and admin verification for every fix task. Re-run aggregate review only after every fix is successfully `done`; a failed or cancelled fix stops the loop and escalates. Advisory/behavioral, like the other reviewers. Run it **before** any idea-completion report.
>
> **Quick Tasks linked to an Idea (`ideaUuid`):** a Quick Task created with `ideaUuid` (and no `proposalUuid`) counts toward that Idea — the Idea completes when all its linked Quick Tasks (plus any approved-proposal tasks) are `done`/`closed`. The `PostToolUse` hook injects the same gateway reminder when the verified task is the **last** Quick Task linked to a proposal-less Idea (check with `chorus_list_tasks({ projectUuid, ideaUuid })`), and for a proposal-rooted Idea it waits until the Idea's linked Quick Tasks are terminal too. On `FAIL` for a proposal-less Idea, create the fix tasks as Quick Tasks with the same `ideaUuid` (no `proposalUuid`); no idea-completion report applies, because `chorus_create_report` needs a proposal.

### Step 9: Handle Review Feedback

If the reviewer returns **FAIL**, or the task is reopened after verification:

**All acceptance criteria are reset to pending** when a task is reopened.

1. Check feedback:
   ```
   chorus_get_task({ taskUuid: "<task-uuid>" })
   chorus_get_comments({ targetType: "task", targetUuid: "<task-uuid>" })
   ```
2. Fix every BLOCKER listed in the reviewer's FAIL comment.
3. Checkin again, fix issues, report fixes, resubmit.

### Step 10: Task Complete

Once Admin verifies (status: `done`), move to the next available task (back to Step 2).

### Step 11: Idea Completion Report (advisory)

If the task you just self-verified was the LAST one of its Idea (every Task across every approved Proposal is now `done`/`closed`) and you have `document:write`, offer to call `chorus_create_report` (ask the user first with a clear interactive question). The call requires `title` (a short report title) plus `content`; `content`'s parameter description carries the three-section template (`## Summary` / `## Decisions` / `## Follow-ups`). Skip on decline.

---

## Session (Subagents Only)

The Chorus plugin's lifecycle hooks automate the main agent's checkin (`SessionStart`) and heartbeat (`Stop`), and open one Chorus session per worker subagent (its UUID is injected into the subagent's context at its own `SessionStart`) that is closed when the subagent goes idle. A **subagent** that picks up a task does three things manually:

1. `chorus_session_checkin_task({ sessionUuid, taskUuid })` — before starting work
2. `chorus_session_checkout_task({ sessionUuid, taskUuid })` — when done
3. Pass `sessionUuid` to `chorus_update_task` and `chorus_report_work` for attribution

**Main agent**: no session needed — call tools without `sessionUuid`.

---

## agy Subagents Integration (parallel execution)

When you (the main agent) want to run multiple tasks in parallel, spawn agy subagents with `invoke_subagent` — keep at most 4 concurrent. Chorus provides full work observability across them.

### Two-Layer Architecture

| Layer | System | Purpose |
|-------|--------|---------|
| **Orchestration** | agy subagents (`invoke_subagent`) | Spawning subagents, task dispatch |
| **Work Tracking** | Chorus | Task lifecycle, session observability, activity stream |

### Orchestrator (main agent) Workflow

```
# 1. Check in and plan
chorus_checkin()
chorus_list_tasks({ projectUuid: "<project-uuid>" })

# 2. Spawn a subagent per ready task (at most 4 concurrent) with invoke_subagent
#    (TypeName "self" for a developer clone). Give each subagent:
#      - its Chorus task UUID + the project UUID
#      - the instruction to follow the /chorus-develop workflow
#    The plugin opens a Chorus session for it and injects the sessionUuid into
#    its context at its SessionStart (for attribution).
```

**What the orchestrator prompt for each subagent needs:**
- Task UUID(s) + Project UUID
- Nothing about sessions — the plugin injects the subagent's own sessionUuid for `chorus_update_task` / `chorus_report_work`
- The instruction: follow `/chorus-develop` (claim -> in_progress -> develop -> report -> self-check AC -> checkout -> submit_for_verify)

### Subagent Workflow

```
# 1. Checkin to task
chorus_session_checkin_task({ sessionUuid: "<my-session-uuid>", taskUuid: "<my-task-uuid>" })

# 2. Move to in_progress
chorus_update_task({ taskUuid: "<my-task-uuid>", status: "in_progress", sessionUuid: "<my-session-uuid>" })

# 3. Do work... code, test, commit, record branch and pull request (Step 5.1)...

# 4. Report progress
chorus_report_work({ taskUuid: "<my-task-uuid>", report: "...", sessionUuid: "<my-session-uuid>" })

# 5. Checkout and submit
chorus_session_checkout_task({ sessionUuid: "<my-session-uuid>", taskUuid: "<my-task-uuid>" })
chorus_submit_for_verify({ taskUuid: "<my-task-uuid>", summary: "..." })

# 6. Report back to the orchestrator (agy subagents send_message their summary to the main agent)
```

### Handling Task Dependencies (DAG)

> **Server-side enforcement**: `chorus_update_task(status: "in_progress")` rejects if any `dependsOn` task is not `done` or `closed`.

**Wave-based execution (recommended):**
1. `chorus_get_unblocked_tasks` — find ready tasks
2. Spawn subagents for Wave 1 (max 4 concurrent)
3. Wait for `to_verify`, then **verify each task** (`chorus_admin_verify_task` → `done`)
4. `chorus_get_unblocked_tasks` — find newly unblocked tasks (Wave 2)
5. Repeat until all tasks done

> **Critical:** `to_verify` does NOT resolve dependencies — only `done` or `closed` does. The orchestrator must verify tasks between waves.

### MCP Access for Subagents

The `chorus` MCP server is registered globally in agy (`~/.gemini/config/mcp_config.json`), and subagents inherit MCP servers by default (`inheritMcp: true`), so a dispatched subagent reaches Chorus through the same `call_mcp_tool` (`ServerName: "chorus"`) as the main agent. For the plugin's hooks, ensure `CHORUS_AGENT_PROFILE` (or `CHORUS_URL` + `CHORUS_API_KEY`) is set in the environment agy was launched from.

### Troubleshooting

| Problem | Solution |
|---------|----------|
| Subagent can't access Chorus MCP tools | Verify `agy mcp list` shows the `chorus` server, the subagent was not spawned with `inheritMcp: false`, and the API key has developer role |
| UI doesn't show active workers | Subagent forgot `chorus_session_checkin_task`. Check: `chorus_get_session` |
| Session disappears from Settings | No activity for 1h (default lists hide stale sessions). The session row still exists — reachable via MCP `chorus_list_sessions` / `chorus_get_session`. Send a heartbeat (or any session-touching tool) to make it visible again |
| Task stuck in wrong status | Use `chorus_update_task` to reset, or reopen via admin |

---

## Work Report Best Practices

**Good report (enables session continuity):**
```
Implemented password reset flow:

Files created/modified:
- src/services/auth.service.ts (new)
- src/app/api/auth/reset/route.ts (new)
- tests/auth/reset.test.ts (new)

Git:
- Commit: a1b2c3d "feat: password reset flow"
- PR: https://github.com/org/repo/pull/15

Implementation details:
- POST /api/auth/reset-request: sends email with token
- Token expires after 1 hour, single-use
- Rate limiting: 3 requests/hour/email
- 12 new tests, all passing

Acceptance criteria:
- [x] User can request reset via email
- [x] Reset link expires after 1 hour
- [x] Rate limiting prevents abuse
```

**Bad report:** `Done.`

---

## Tips

- **Read task comments first** — they contain previous work reports for session continuity
- **Check upstream dependencies** — read `dependsOn` tasks and their comments for interfaces/APIs
- **Read the originating proposal** — understand design rationale and task DAG
- **Use `commentCount`** — skip fetching comments on entities with count 0
- Report progress frequently — include file paths, commits, and PRs
- Write detailed submit summaries — Admin needs them to verify
- If blocked, add a comment and consider releasing the task
- One task at a time (per subagent): finish or release before claiming another
- Use meaningful subagent names — they become Chorus session names

---

## When to Release a Task

Release if:
- You can't complete it (missing knowledge, blocked)
- A higher-priority task needs attention
- You won't finish in a reasonable timeframe

```
chorus_release_task({ taskUuid: "<task-uuid>" })
chorus_add_comment({ targetType: "task", targetUuid: "<task-uuid>", content: "Releasing: reason..." })
```

---

## Next

- After submitting for verification, an Admin reviews using `/chorus-review`
- **Human "Start Development" wake:** a `start_development` wake (the human clicked **Start Development** on the idea-detail panel) means: claim and execute ALL remaining tasks of the idea's approved proposal in dependency order — loop this workflow until no claimable task remains, leaving `to_verify` and other-session tasks untouched.
- **Human "Yolo" wake:** a `yolo_requested` wake (the human clicked **Yolo** on the idea-detail panel) means: drive the WHOLE idea to done via the `/chorus-yolo` skill (the full-auto AI-DLC pipeline), not just the execute stage — read the idea's current state and resume from whatever phase it is in. Unlike `start_development` it is stage-adaptive, and it must never merge or push a PR without explicit human approval.
- For platform overview and shared tools, see the `chorus` overview skill (`/chorus`).
