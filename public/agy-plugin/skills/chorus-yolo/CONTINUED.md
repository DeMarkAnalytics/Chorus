<!-- agy-continued-from: SKILL.md (chorus-yolo); the first part of this skill is SKILL.md -->
### Reviewer contract (applies to every review gate below)

Request review at each gate. On a remote verdict wake, match the comment to the current request and work before acting. On local fallback, each gate in Phases 2, 4 and 4.5 follows these steps. They are written once here; the phases below only name their entity and their stage-specific actions.

1. **Local fallback: spawn and wait.** Spawn the reviewer as a read-only sub-agent, then wait for it: spawn it with the `invoke_subagent` tool (`TypeName` = the reviewer name) and wait for its completion message — `invoke_subagent` returns immediately and the subagent messages you when it finishes. Neither the call result nor that message is the verdict — the verdict is the `VERDICT:` comment the reviewer posts.
2. **Read THIS round's VERDICT.** Call `chorus_get_comments` on the entity and find the `VERDICT:` comment posted **after your dispatch**, not an older round's. Do not advance the gate before you have read it.
3. **No VERDICT for this round?** Check what the reviewer *did* post:
   - **A reported round limit, or any other explicit refusal to review** — a deliberate escalation to a human. STOP: do not respawn, do not self-review, do not post a VERDICT of your own.
   - **Nothing at all** — respawn ONCE, telling it to stay within its turn budget and reserve its last turns for the VERDICT, then apply this same check again to what the retry posts. An explicit refusal from the retry still means STOP; only a second true silence lets you review the entity yourself as a read-only pass and POST the VERDICT, then proceed on what you posted rather than looping forever.

**Absence is never a PASS**, and a round limit reached by someone else is never yours to clear.

---

### Phase 2: Proposal Review Loop

> **Design gate:** in a project that requires a design, a person approves a proposal that includes UI, even under YOLO; never try to waive a design. For such a proposal, replace the approve call below with the stop in Step 1.25, item 4.

After `chorus_pm_submit_proposal`, request review first. On local fallback, use the Reviewer contract above.

1. **Read THIS round's VERDICT:**
   ```
   chorus_get_comments({ targetType: "proposal", targetUuid: "<proposal-uuid>" })
   ```
   Look for the `VERDICT:` comment posted **after your dispatch** — not an older round's. Do not approve or reject before you have read it; the subagent's completion message is not the verdict.

2. **Act on the VERDICT:**

   - **PASS** or **PASS WITH NOTES** --
     ```
     chorus_admin_approve_proposal({
       proposalUuid: "<proposal-uuid>",
       reviewNote: "PASS from reviewer. <brief summary of notes if any>"
     })
     ```
     Tasks and documents materialize automatically. Proceed to Phase 3. If the approval is refused with `DESIGN_CHANGED`, follow step A4 of the review skill.

   - **FAIL** --
     Read the BLOCKERs from the reviewer comment. Then:
     ```
     chorus_pm_reject_proposal({
       proposalUuid: "<proposal-uuid>",
       reviewNote: "FAIL from reviewer. Fixing BLOCKERs: <list>"
     })
     ```
     Revise the drafts (`chorus_pm_update_document_draft`, `chorus_pm_update_task_draft`) to address each BLOCKER, then resubmit:
     ```
     chorus_pm_submit_proposal({ proposalUuid: "<proposal-uuid>" })
     ```
     After resubmission, request review for Round 2.

3. **Max rounds:** Loop up to the effective `maxProposalReviewRounds` (1 or 2 if configured, otherwise 3). If exhausted:
   ```
   STOP: "Proposal review failed after {maxRounds} rounds.
          Remaining BLOCKERs: <list>. Human review needed.
          Proposal UUID: <uuid>"
   ```

4. **No new VERDICT for this round?** End the turn if remote delivery is confirmed. For a local reviewer, apply step 3 of the **Reviewer contract**.

---

### Phase 3: Task Execution (Wave-Based)

**Completion and recovery:** report completed work with `chorus_report_work` **without a status field**, then self-check AC with `chorus_report_criteria_self_check`, then call `chorus_submit_for_verify`. Submission owns the `in_progress -> to_verify` transition; reporting must not move the task early. If submission finds a task already at `to_verify`, fetch `chorus_get_task` and its work-report comments first. Leave a legitimately submitted task awaiting verification. Only after confirming a premature transition may the assignee call `chorus_update_task({ taskUuid: "<task-uuid>", status: "in_progress" })` with normal dependency checks (no force/bypass). This rollback clears **both developer and admin acceptance marks and evidence**; repeat the developer self-check with fresh evidence before submitting again. Do not mechanically roll back every task awaiting verification.

After proposal approval, tasks exist in `open` status. Execute them in dependency-ordered waves using agy subagents. If subagent spawning is unavailable, fall back to main agent execution.

#### Primary: agy subagents (parallel)

```
wave = 1

loop:
  # 1. Find ready tasks
  unblocked = chorus_get_unblocked_tasks({ projectUuid: "<project-uuid>" })

  if no unblocked tasks and all tasks done:
    break  # All complete

  if no unblocked tasks and some tasks not done:
    # First run any eligible shared group review and draft transition. Then check remaining waits.
    # Open questions and approval requests can leave this list empty. Check for pending answers before escalating.
    pause for human waits, otherwise break with escalation report

  # 2. Spawn a subagent for each unblocked task (keep at most 4 concurrent).
  #    You have `invoke_subagent` in your tools. For each task, dispatch a developer
  #    subagent (TypeName "self") with the task UUID + project UUID, instructing it
  #    to follow the /chorus-develop workflow (the plugin injects its sessionUuid):
  #      "Your Chorus task UUID: {task.uuid}. Project UUID: {project-uuid}.
  #       Implement the task per its
  #       description and acceptance criteria. Follow /chorus-develop. Read the
  #       task, proposal, and project documents for context."
  #    If more than 4 tasks are unblocked, dispatch in batches of 4.

  # 3. Wait for every subagent's completion message (invoke_subagent returns at once)
  #    Each subagent follows /chorus-develop:
  #    claim -> in_progress -> develop -> report -> self-check AC -> submit_for_verify
  #    After each submit_for_verify, the plugin's PostToolUse hook nudges the
  #    task-reviewer spawn (handled in Phase 4).

  # 4. Proceed to Phase 4 (verification) for this wave
  wave += 1
```

**What each subagent prompt needs:**
- Task UUID(s) + Project UUID
- Nothing about sessions — the plugin injects each subagent's sessionUuid for `chorus_update_task` / `chorus_report_work`
- The instruction to follow the `/chorus-develop` workflow

#### Fallback: Main Agent (sequential)

If subagent spawning fails (unavailable, permission denied, or subagents crash repeatedly), fall back to executing tasks sequentially as the main agent:

```
for each task in unblocked:
  # Follow the /chorus-develop workflow directly as main agent
  chorus_claim_task({ taskUuid: "<task-uuid>" })
  chorus_update_task({ taskUuid: "<task-uuid>", status: "in_progress" })

  # ... implement the task: read context, write code, run tests ...

  # Record the branch and the pull request. Read `delivery` in chorus_get_task first: it says whether the work
  # goes to the idea's shared branch. The develop skill has the steps (Step 5.1 and "Deliver to the idea's branch").
  chorus_record_branch({ taskUuid: "<task-uuid>", repository: "<Owner/Name>", branch: "<branch>", pullRequestUrl: "<link>", status: "draft" })
  chorus_report_work({ taskUuid: "<task-uuid>", report: "..." })
  chorus_report_criteria_self_check({ taskUuid: "<task-uuid>", criteria: [...] })
  chorus_submit_for_verify({ taskUuid: "<task-uuid>", summary: "..." })

  # Follow the request-first workflow for the submitted task.
  # Proceed to Phase 4 verification for this task before moving to next
```

The fallback is slower (sequential, not parallel) but still completes the pipeline. Use the same request-first protocol in both modes.

**Pull requests.** **Record the pull request, look at `watch.active` in the answer, and end the turn.** When it is `true`, Chorus wakes the agents named in `watch.wakes` when the pull request needs them, so never wait in a loop for a review, for checks or for a merge. When it is `false` with a `watch.reason`, or the answer has no `watch` (an older server), Chorus doesn't watch the pull request: do what `next` says, and check the pull request yourself. First go on with every task that is ready, and end the turn when only pull requests are left to wait for. Step 5.2 of the develop skill says what Chorus tells you, and "Blocked by Something Outside Chorus" there says how a task waits for someone else's pull request.

---

### Phase 4: Verification

After each wave reaches `to_verify`, act on each task’s current verdict. If remote delivery is confirmed, end the turn. If you own dispatch and have no current verdict or confirmed delivery, call `chorus_request_review` for the current round. Use the local reviewer examples only on `self_review` or the older-server fallback.

```
for each task in wave_tasks:
  # 1. Check task status
  task = chorus_get_task({ taskUuid: "<task-uuid>" })

  if task.status != "to_verify":
    # Subagent may have failed; skip or handle
    continue

  # 2. If review is pending, end the turn. Use the matching reviewer below only on local fallback.
  #    yourself) with invoke_subagent and wait for its completion message.
  #    Prompt: "Review task <task-uuid>. Round: N."

  # 3. Read THIS round's task-reviewer VERDICT — the comment posted after your
  #    dispatch, not an older round's. Do not verify or reopen before you have it;
  #    the subagent's completion message is not the verdict.
  comments = chorus_get_comments({ targetType: "task", targetUuid: "<task-uuid>" })

  # 4. Act on VERDICT — three possible outcomes:
  if VERDICT is "PASS":
    # All AC verified, no issues. Mark AC and verify.
    chorus_mark_acceptance_criteria({
      taskUuid: "<task-uuid>",
      criteria: [
        { uuid: "<ac-uuid>", status: "passed", evidence: "<from reviewer>" },
        // ...
      ]
    })
    chorus_admin_verify_task({ taskUuid: "<task-uuid>" })
    # Task is now "done" -- unblocks dependents

  if VERDICT is "PASS WITH NOTES":
    # All AC verified, minor non-blocking notes. Still mark AC and verify.
    chorus_mark_acceptance_criteria({ ... })
    chorus_admin_verify_task({ taskUuid: "<task-uuid>" })

  if VERDICT is "FAIL":
    # BLOCKERs found. Do NOT verify. Reopen for rework.
    chorus_admin_reopen_task({ taskUuid: "<task-uuid>" })
    # Task returns to "open", will be picked up in next wave
```

After verifying all tasks in the wave, return to Phase 3 to check for newly unblocked tasks.

**Max rounds per task:** Use the effective `maxTaskReviewRounds` (1 or 2 if configured, otherwise 3). If a task has been reopened `maxRounds` times, skip it and flag for human escalation:

```
ESCALATE: "Task '{title}' failed review after {maxRounds} rounds.
           Last BLOCKERs: <list>. Manual intervention needed.
           Task UUID: <uuid>"
```

Continue with remaining tasks -- do not halt the entire pipeline for one stuck task.

**No new VERDICT for this round?** If there is a remote request, end the turn. For a local reviewer, apply step 3 of the **Reviewer contract**.

---

### Phase 4.5: Code-Review Gateway (mandatory pre-ship)

When `reviewGroups[]` from `chorus_get_idea` contains a shared group, follow [Shared pull-request review](../chorus-orchestrate/CONTINUED.md#shared-pull-request-review) as part of each wave. A later set can wait for the earlier set's PRs while that earlier group completes its own review. Use that group's branch and review kind, and count rounds within that group and cycle, starting again at round 1 after a recorded pass and escalating at the applicable limit of at most three rounds.

Handle Chorus's three messages by checking fresh group state. If every task on the branch is finished, update its PR branches from their base, test, get the review and record it. If a PR has uncovered commits, refresh its facts, then test and record a clean `main_update` or request review. If the review covers the newest commits, confirm the live heads and `canLeaveDraft: true` before taking the group's PRs out of draft. Send `headSha`, `changedLines`, `changedFiles` and `canMerge` with status after every push, after the PRs leave draft or when told of an approval or merge. Use the fact reporting rules in the orchestrate skill. Report remaining waits and let a person merge the PRs. The final set also checks the whole Idea, and the completion report still waits for every task.

Without a shared review group, use the original code-review gateway below.

Before the completion report or shipping, read the current aggregate code-review verdict on the Idea. For a managed Idea, the orchestrator starts this review at submission as described above. For an unmanaged Idea, the agent who verified the last task asks Chorus for it. If the current request is confirmed delivered, end the turn. The caller can retry the same round if delivery is uncertain. The examples below apply only on local fallback.

```
# Spawn the chorus-code-reviewer subagent for the IDEA (not a task). Determine the
# round number by reading prior code-review VERDICT comments on the idea.
#   Prompt: "Review the aggregate code for idea <idea-uuid>. Round: N."

# Wait for the subagent's completion message, then read THIS round's VERDICT on the idea
comments = chorus_get_comments({ targetType: "idea", targetUuid: "<idea-uuid>" })
# Find the "VERDICT:" comment posted after your dispatch, not an older round's.
# Do not declare the feature shippable before you have read it.
```

Act on the VERDICT:

- **PASS** / **PASS WITH NOTES** — the feature is cleared to ship. Proceed to Phase 5 / 5b.
- **FAIL** — do NOT ship. Read the BLOCKERs, then fix them via the **quick-dev** workflow (`/chorus-quick-dev`): call `chorus_create_tasks` with `proposalUuid` set to the **current approved proposal** so the fix tasks attach to it; for an Idea with no approved proposal, create them as Quick Tasks with the same top-level `ideaUuid` and no `proposalUuid` — do **not** reopen the already-verified tasks. Group related small BLOCKERs into one cohesive task by default; split only materially large or independently testable fixes. Drive every fix task through Phase 3 → Phase 4, including AC self-check, independent task review, and admin verification. Request the next aggregate review round only after every fix task is successfully `done`; a failed or cancelled fix task, stop the automatic loop and escalate. Loop bounded by the effective `maxCodeReviewRounds` (1 or 2 if configured, otherwise 3).

```
# Max rounds escalation
ESCALATE: "Idea '<title>' failed code review after {maxCodeReviewRounds} rounds.
           Last BLOCKERs: <list>. Manual intervention needed. Idea UUID: <uuid>"
```

**No new VERDICT for this round?** End the turn if remote delivery is confirmed. On local fallback, apply step 3 of the **Reviewer contract**.

> The code-review gateway is **behavioral**, consistent with the proposal/task reviewers: its verdict is advisory and does not change the Idea's stored status. The `/chorus-yolo` orchestrator honors it — PASS to ship, FAIL to loop. It runs **before** the completion report so the report is never written for a feature with an outstanding FAIL.

---

### Phase 5: Report

After all waves complete, output a markdown summary:

```markdown
## /chorus-yolo Complete

**Project:** <project-name> (<project-uuid>)
**Proposal:** <proposal-title> (<proposal-uuid>)
**Idea:** <idea-title> (<idea-uuid>)

### Tasks
| Task | Status | Review Rounds |
|------|--------|---------------|
| <title> | done | 1 |
| <title> | done | 2 |
| <title> | ESCALATED | 3 (max) |

### Summary
- Total tasks: N
- Completed: X / N
- Escalated: Y (need human review)
- Waves executed: W
```

---

### Phase 5b: Idea Completion Report (mandatory)

A successful `/chorus-yolo` run always finishes the Idea — call `chorus_create_report` once with `proposalUuid` set to the last verified proposal. The call requires `title` (a short report title) plus `content`; `content`'s parameter description carries the three-section template (`## Summary` / `## Decisions` / `## Follow-ups`); follow it. Surface the returned `documentUuid` in the Phase 5 summary. Skipping is a protocol violation.

> **Order:** the completion report is written only **after** the Phase 4.5 code-review gateway returns PASS / PASS WITH NOTES. Never write it while a code-review FAIL is outstanding — the report is a ship-time summary, and the gateway is what clears the feature to ship.

---

## Error Handling

| Scenario | Action |
|----------|--------|
| Missing permissions at startup | Abort with message listing the missing resource/action pairs (see Prerequisites). Recommend an Admin-preset API key. |
| Project creation fails | Report error, suggest user create project manually and retry with `--project` |
| Proposal reviewer FAIL after maxRounds | Stop pipeline, report persisting BLOCKERs, suggest manual review |
| Task reviewer FAIL after maxRounds | Flag task as escalation-needed, continue with other tasks |
| Code-review gateway FAIL after maxCodeReviewRounds | Stop before ship, escalate the persisting feature-level BLOCKERs to a human (Idea UUID), do not write the completion report |
| Subagent crash / no submit | Log error, skip task, pick it up in next wave if possible |
| Ctrl+C | All entities persist in Chorus. User can resume via `/chorus-develop` or `/chorus-review` |

---

## Tips

- Keep the initial prompt detailed -- the more context you provide, the better the auto-generated proposal quality
- The proposal-reviewer is your quality gate -- if it keeps FAILing, the prompt may be too vague
- Watch the wave count -- if tasks keep getting reopened, consider Ctrl+C and manually reviewing the feedback
- All audit trail is preserved: elaboration Q&A, reviewer VERDICTs, work reports. Check Chorus UI for full history
- For small/simple tasks, consider `/chorus-quick-dev` instead -- it skips the Idea->Proposal overhead
- Subagents share your API key; ensure it has the permissions listed in Prerequisites before starting

---

## Next

- To manually review proposals: `/chorus-review`
- To manually develop tasks: `/chorus-develop`
- To create quick standalone tasks: `/chorus-quick-dev`
- For platform overview: see the `chorus` overview skill (`/chorus`).
