---
name: orchestrate
description: Multi-agent orchestration playbook — coordinate OTHER agents and humans across the AI-DLC lifecycle by delegating ideas and tasks, running independent reviewers, and gatekeeping at the Reversed-Conversation gates.
license: AGPL-3.0
metadata:
  author: chorus
  version: "0.25.0-demark.11"
  category: project-management
  mcp_server: chorus
---

# Orchestrate Skill

This skill is for an **orchestrator** (typically an Admin-preset agent) that coordinates *other* agents and humans across the AI-DLC lifecycle instead of doing all the work itself. The orchestrator decomposes work, hands each piece to a chosen owner, runs independent reviewers as quality gates, and gatekeeps the human-owned approval/verify gates — but never ships on its own.

It complements the other skills rather than replacing them:

- `skill_view("chorus:yolo")` — **one** agent drives the whole pipeline solo. (On a Team-managed Idea, yolo still routes product/development work to the Team — see below.) Orchestration is the opposite: **many** agents, each owning a piece, coordinated by you.
- `skill_view("chorus:idea")`, `skill_view("chorus:proposal")`, `skill_view("chorus:develop")`, `skill_view("chorus:review")`, `skill_view("chorus:quick-dev")` — a single stage you execute yourself. Orchestration is the layer *above* those: you decide who runs each stage.

---

## Session scope for CLI daemon wakes

These rules apply only to wakes handled by an updated Chorus CLI daemon that honors the server-delivered SSE `sessionId`. They do not upgrade OpenClaw, Hermes, or dsh-native session routing; those native runtimes retain their existing behavior. Older daemons may fall back to legacy entity/Idea routing, so do not assume task/review isolation there.

- **Task work:** `task:<uuid>` is a task-scoped session with no Idea-session memory. Fetch the current task, its proposal and documents, and its direct Idea from Chorus before starting work; do not rely on the orchestrator's conversation. Sibling tasks of the same Idea can run concurrently for one agent and may share the working directory. Before editing when siblings share the cwd, work in your own git worktree; the daemon does not create one for you.
- **Review work:** a Team review request sent with `chorus_request_review` uses `review:<type>:<uuid>`, where type is `proposal`, `task`, or `idea` (a code review targets the Idea). It is a read-only review-scoped session with no development-session memory. Fetch the target and current reviewer protocol/context before reviewing; do not implement fixes or perform lifecycle writes. A re-review by the same reviewer of the same target resumes the same review session, preserving review history rather than development memory.
- **Orchestration:** elaboration, proposal work, Start Development, Yolo, and orchestration stay in the bare direct-Idea UUID session (`<directIdeaUuid>`, not `idea:<uuid>`). An orchestrator also assigned a task uses `task:<uuid>` only for task-start/reopen work; its other task wakes (comments, mentions, PASS/FAIL VERDICT replies, Team handoffs) stay in the Idea session. Human instructions, operations, and research requests always use the Idea session, even for a task's developer.

These are backend conversation and wake-queue anchors, not the Chorus Agent Session `sessionUuid` used by session check-in tools. Session separation does not isolate files or change the host's existing session check-in lifecycle.

## When to use this skill

Use it when **more than one agent (or agent + human) will touch the work** and someone has to keep them coherent:

- You own a **theme / epic / container idea** that decomposes into several independent child ideas, and you want to hand each child to a specific worker (the motivating case: a theme owner gives one child to Codex, another to a Claude dev agent, another to a human).
- An approved proposal has a **task DAG** and you want several developer agents working the unblocked tasks in parallel waves.
- You need an **independent adversarial review** of someone else's proposal / task / feature before it advances.
- You are the responsible owner and must keep **one accountable assignee per idea** while work fans out.

Prerequisite: delegating ideas needs `idea:admin`; delegating tasks needs `proposal:write`. Run `chorus_checkin()` first to confirm your permission set.

---

## Delegation primitives

### Assign an idea — `chorus_pm_assign_idea` (`idea:admin`)

Hand a whole idea to a chosen agent or user. Parameters:

| Param | Meaning |
|-------|---------|
| `ideaUuid` | The idea to delegate |
| `assigneeType` | `"agent"` or `"user"` |
| `assigneeUuid` | The chosen agent/user UUID (resolve names with `chorus_search_mentionables`) |
| `instanceUuid` | *(optional, agent targets only)* pin the work to one durable AgentInstance — the `(agent, host, cwd)` place — so wakes land where the code lives |

Behavior you must understand:

- **The assignee is woken and advances from the idea's *current* stage** — it does **NOT** re-claim. If the idea is `open` it moves to `elaborating`; any other status is preserved. The assignee picks up wherever the idea already is (elaboration, ready-for-proposal, etc.).
- **Agent targets must hold `idea:write`** (via a preset such as `pm_agent`/`admin_agent`, or an explicit permission) or the call is rejected. **User targets must be in your company.** `instanceUuid` is rejected for user targets, and accepted only for yourself or an agent with your owner; leave it out for any other agent.
- **Silent takeover.** Reassigning an already-owned idea simply moves ownership to the new assignee — there is one owner at a time, no confirmation prompt. Use this deliberately, not by accident.

### Assign a task — `chorus_pm_assign_task` (`proposal:write`)

Hand a single task to a developer agent. Parameters: `taskUuid`, `agentUuid` (must hold `task:write`), optional `instanceUuid` (only for yourself or an agent with your owner). The task must be `open` or `assigned`. The assignee is woken to execute it. Use this to distribute the tasks of an approved proposal.

### Hand off a task — `chorus_pm_handoff_task` (`proposal:write`)

Use this when an agent must stop working on an `in_progress` task and another agent should finish it, for example at a plan limit. `chorus_pm_assign_task` refuses an in-progress task and names this tool.

```
chorus_pm_handoff_task({ taskUuid: "<task-uuid>", agentUuid: "<new-owner-agent-uuid>", reason: "<why the task changes hands>" })
```

- **Same task, new owner.** The task keeps its comments, acceptance criteria and self-checks, references, dependencies and proposal link, and becomes `assigned` to the new agent. `instanceUuid` is optional, with the same rules as for an assignment.
- **A reason is required** (up to 1,000 characters). Chorus posts a hand-off comment with the reason and the previous owner's last comment. That comment mentions the new owner, and the mention is its only wake, so don't @mention it again. Mentions inside the reason notify nobody.
- **The previous owner** is checked out of the task and gets one notice that does not wake it. Its open question rounds and approval requests on the task move to the new owner, who resolves or withdraws them. An answer to one of those requests wakes the new owner only.
- **Refusals:** `TASK_NOT_IN_PROGRESS` (assign an `open` or `assigned` task instead), `SAME_ASSIGNEE`, `AGENT_AT_PLAN_LIMIT` (the target agent has reached its plan limit: choose another agent, or try again after the limit resets), `NOT_FOUND`, `FORBIDDEN` (the target lacks `task:write` or access to the project) and `VALIDATION_ERROR` (no reason, or a reason that is too long).
- **No new owner yet?** With `task:admin`, `chorus_admin_release_task({ taskUuid, reason })` puts the task back to `open` with no owner. It keeps the same content, wakes nobody, and withdraws the previous owner's open question rounds and approval requests.
- After a hand-off, the new owner looks for an existing branch or PR, then sets the task to `in_progress`.

### Derive child ideas and fan them out

The theme-decomposition case, end to end:

1. Read the container/theme idea and its context (`chorus_get_idea`, `chorus_get_documents`, `chorus_get_comments`).
2. For each independent slice, create a child idea with `chorus_pm_create_idea` (link it back to the parent in the body / via `references[]`).
3. Assign each child to a distinct owner with `chorus_pm_assign_idea` — e.g. one child to Codex, one to a Claude dev agent, one to a human. Each child now has its **own single owner** and advances independently.
4. @mention each assignee and the theme owner so the delegation is visible.

---

## Routing work through your Team (Team-managed Ideas)

If `chorus_get_idea_team_context({ideaUuid})` shows `managed: true` and you are the `orchestrator`, the Team decides **who does each step**; you do the routing:

- **Product work** — `chorus_recommend_team_agent({ideaUuid, role: "product"})`, then `chorus_delegate_team_product({ideaUuid, agentUuid})`. The delegate elaborates and creates/submits the proposal; you stay the Idea's assignee. If the recommendation is **yourself** (offline fallback), do the product work yourself — don't delegate to yourself.
- **Development** — for each ready task, `chorus_recommend_team_agent({ideaUuid, role: "development", taskUuid})`, follow its `decision` (`recommended` → assign; `lead_decision` → you choose among `candidates`; `manual` / `paused` → ask a human), then assign the task normally. If the recommendation is **yourself**, claim and start the task in the same turn — self-assignment sends no wake.
  After reopen affinity, minimum load and dependency affinity, development ties use distinct custom capability names in the task title and description. A unique best match returns `recommended` with reason `capability_match`. Equal best matches return `lead_decision`. Matching candidates include `matchedCapabilities`. Without a match the original tie remains. The recommendation never assigns or wakes an agent.
- **Reviews** — follow [Team review routing](#team-review-routing), including review-role recommendations and same-turn self-review dispatch.
- **Handoffs** — you are woken when a proposal is submitted or approved and when a task is submitted for verification; re-read the Team context, then route the next step.
- YOLO only decides whether approvals still need a human; it does not change who does the work. With YOLO you approve/verify yourself (existing permissions; the Design gate below is the exception) and keep routing to the Team; without YOLO the proposal gate below still applies. Unmanaged Ideas keep the workflow below unchanged.
- Don't @mention another agent just to acknowledge a handoff — @mention only when they need to act.

## Team review routing

Read the target and resolve all source Ideas, including proposal/document ancestry. Refresh `chorus_get_idea_team_context` before dispatch or lifecycle action. Stop for repair if authority is ambiguous or the Team is paused. Never claim or reassign an Idea to take over a review.

Only the current active orchestrator requests reviews for a managed Idea; a developer or product delegate submits and leaves routing to that orchestrator. For unmanaged work the submitter asks for proposal/task review, and the agent verifying the last task asks for code review of its shared group, or of the whole Idea when it has no shared review groups.

### Dispatch and self-submission

- Call `chorus_request_review({ targetType, targetUuid, round })` without `reviewerUuid`. On `requested`, end the turn without polling after dispatching any other reviews due in this turn. On `self_review`, start the matching read-only reviewer sub-agent in the same turn. If the tool is missing or an older server requires `reviewerUuid`, use that same fallback once. Other errors need resolution; a round-limit error stops the loop for human review. `targetType` is `proposal`, `task` or `idea` (the whole-Idea code review). Chorus picks an eligible online reviewer within plan limits, excluding the authors and caller. It posts the `Team review request — <kind>, round N` envelope with the request ID, protocol, one reviewer @mention and PASS/FAIL recipients. A plain comment never opens a review session.
- **Local reviewer fallback:** run the matching `chorus:chorus-proposal-reviewer` / `chorus:chorus-task-reviewer` / `chorus:chorus-code-reviewer` skill in a fresh `delegate_task` child **in the same turn**, with the target UUID and round. Start both `goal` and `context` with the matching `[chorus-reviewer:proposal]`, `[chorus-reviewer:task]` or `[chorus-reviewer:code]` marker so the child is read-only, and tell it to call `skill_view` for that skill. A fresh child counts as the memory-free session; do not wait for a self-wake.
- **Request/forwarding format:** never start a line with `VERDICT:` in a review request or a forwarded finding. Use prose such as `Reviewer result: FAIL` and link the original comment instead; only the actual reviewer verdict may create affinity.
- **Evidence:** For task and code review, use the request `note` to give the commit or aggregate head and links to reviewable diffs and test logs when available. Use evidence the reviewer can access from its own host.
- **Current round:** Read comments before dispatch. Match a remote verdict to the current request ID, reviewer and work version or aggregate scope. A confirmed `requested` result means leave it pending. A request comment alone does not prove delivery. If delivery is unclear, the authorized dispatcher can repeat the current round to confirm or recover; a late comment for a replaced request cannot advance the gate. If aggregate scope or head changed, request a new round. Determine the round from prior verdicts and resubmission history.
- **Self-submission:** immediately after the orchestrator itself calls `chorus_pm_submit_proposal` or `chorus_submit_for_verify`, request the review in that turn. The server skips waking the submitting actor.
- **Managed last-task check:** after any task submission, enumerate **all tasks across every proposal whose source Ideas include this Idea**, including document-input proposals, plus Quick Tasks linked directly to the Idea; read all pages. When `reviewGroups[]` is nonempty, use the [shared group last-task check](#shared-pull-request-review) and dispatch eligible group reviews alongside task reviews. Without shared groups, when every task is `to_verify`, `done` or `closed`, also start the **whole-Idea review in parallel with task reviews**, not after the last verification. Read the Idea comments first and avoid a duplicate whole-Idea review request/dispatch for the current round. Check and request both eligible targets before ending a remote-review submission turn. If a task review later needs fixes, the aggregate PASS does not clear those fixes or their task gates. Design tasks (`isDesign`) do not count here: see the Design gate below.

### Local reviewer protocols

Use the matching installed protocol for the receiving host; paths below are relative to this skill. Use the host path when dispatching a local sub-agent.

- **proposal:** [proposal reviewer protocol](../chorus-proposal-reviewer/SKILL.md) — load with `skill_view("chorus:chorus-proposal-reviewer")`.
- **task:** [task reviewer protocol](../chorus-task-reviewer/SKILL.md) — load with `skill_view("chorus:chorus-task-reviewer")`.
- **code:** [code reviewer protocol](../chorus-code-reviewer/SKILL.md) — load with `skill_view("chorus:chorus-code-reviewer")`.

### Receiver bootstrap

Before reviewing a direct request, you MUST load the matching installed proposal/task/code reviewer instructions, even in your own session. Read the full request for kind, round, target, protocol, PASS/FAIL recipients and request ID. Recover missing details from the full request and current entity/Team context; if routing is unclear, ask the requester for a corrected request and stop without a verdict.

### VERDICT routing and reviewer duty

A local sub-agent reviewing managed work uses these recipients. For a direct request, use its named recipients:

| Review target | PASS / PASS WITH NOTES | FAIL |
|---------------|-----------------------|------|
| Proposal | Current Idea orchestrator | Product delegate (`productAgentUuid`), else orchestrator |
| Task | Current Idea orchestrator (to verify) | Task developer (logical assignee, not instance UUID) |
| Whole Idea | Current Idea orchestrator | Current Idea orchestrator |

Re-read the entity/Team context before posting. If the request names a recipient whose authority has changed, ask the current authorized dispatcher for a replacement request before posting. Use a new round within the cap; reasking the same round can return the old request. If authority or the routed recipient cannot be resolved, stop and request human repair rather than inventing a recipient. The reviewer never rejects, reopens, approves, verifies or creates tasks — those decisions belong to the authorized orchestrator or human. Put the routed mention before the final literal `VERDICT: PASS`, `VERDICT: PASS WITH NOTES` or `VERDICT: FAIL` line.

Post one comment with exactly one plain final line at column 1: `VERDICT: PASS`, `VERDICT: PASS WITH NOTES`, or `VERDICT: FAIL`. Re-read the entity and Team context before posting. For a direct request, mention only its named recipient for the outcome, including on unmanaged Ideas, and pass its ID as `reviewRequestUuid` to `chorus_add_comment`. For a legacy request with no ID or a local sub-agent review, omit that field. When supplied, also put `Review request ID: <uuid>` before the final verdict line so the caller can match it. If the recorded recipient conflicts with current assignments, ask for a corrected request before posting. Remain read-only; no lifecycle writes.

### Gates, fixes and rounds

- **Task verification:** only the current active orchestrator, with existing permissions and required AC passed, verifies after a **current-round PASS / PASS WITH NOTES** on that task. An older verdict or silence is not a PASS. A design task (`isDesign`) is verified only after its proposal is approved.
- **Proposal approval:** under **server-confirmed human-requested YOLO for this exact Idea**, the current orchestrator may approve with existing permissions only after a **current-round PASS / PASS WITH NOTES**. Without YOLO, after PASS the orchestrator posts **one comment @mentioning the human owner to request approval**, then ends the turn; it does **not** approve. Respect every linked Idea's gate and generation fence; YOLO changes approval, not Team review routing. In a project that requires a design, a proposal that includes UI is approved by a person even under YOLO (the Design gate below): after PASS, request approval once and end the turn.
- **Whole-Idea gate:** PASS / PASS WITH NOTES gates only the **completion report and PR**, not individual task verification. With shared PRs, the [group gate](#shared-pull-request-review) controls when that group's PRs leave draft. The Idea completion report waits for the whole Idea. For an Idea without shared PRs, on FAIL the orchestrator creates tracked fix tasks via `chorus_create_tasks` with `proposalUuid` set to the **current approved proposal** (never standalone), or reopens affected tasks with existing authority. Route fixes through development, AC self-check, task review and verification, then re-run the aggregate review. A failed or cancelled fix stops automation and escalates. No review verdict authorizes push, merge or deployment.
- **Re-review:** request again after resubmission. Chorus prefers the previous eligible reviewer. Keep stable finding IDs. Round 2+ acknowledges every prior finding as `fixed`, `still-open` or `not-verifiable`, citing targeted re-reads/re-runs; never rename IDs or silently close findings.
- **Batching:** list all findings in one review pass/comment (within the existing reviewer finding rules); forward the batch in **one** orchestrator comment, not one mention per finding.
- **Round cap:** at most **3 rounds per entity**, including local fallback. A shared pull-request review counts them per group and review cycle. Use a lower configured limit of 1 or 2. At the limit, post a comment @mentioning the human owner and **stop automation** for that entity. Never start round 4, self-review around an escalation, or treat a missing verdict as success. A Chorus round-limit rejection also requires escalation and never triggers local fallback.
- **No acknowledgement mentions:** @mention only an actor who must act on a question, decision or work handoff. Never reply `received` or @mention just to acknowledge. After a task PASS the developer needs no duplicate PASS-to-verify handoff: the VERDICT already @mentions the orchestrator.

## Independent review as an adversarial gate (unmanaged Ideas)

The submitting agent asks Chorus at the proposal and task gates. The agent verifying the last task asks for the code gateway. Use the matching local reviewer only on fallback.

| Reviewer | Request after | Reviews |
|----------|-----------|---------|
| `chorus-proposal-reviewer` | a proposal is submitted | proposal draft quality (VERDICT on the proposal) |
| `chorus-task-reviewer` | a task is submitted for verify | one task vs its acceptance criteria (VERDICT on the task) |
| `chorus-code-reviewer` | the idea's last task is verified | the idea's **aggregate** code change — the final ship gateway (VERDICT on the idea) |

On local fallback, run the reviewer with `delegate_task`, starting `context` with the marker `[chorus-reviewer:proposal|task|code]` (also put it in `goal`) so the plugin runs the child read-only:

```
delegate_task(
  goal="[chorus-reviewer:task] Review Chorus task <task-uuid> and post one VERDICT comment.",
  context="[chorus-reviewer:task]\nFirst call skill_view(\"chorus:chorus-task-reviewer\") and follow it.\nTask UUID: <task-uuid>\nMax review rounds: 3\nRepo: <abs repo path>\nEvidence: <abs paths of the evidence bundle files>",
)
```

The child has an isolated context and cannot run `terminal`, so pass every UUID in `context`, and for task and code reviews build the **evidence bundle** yourself first (diff, commit log, and test/build output written to files under `/tmp/chorus-review/<uuid>/`). The full proposal / task / code examples are in the review skill (`skill_view("chorus:review")`, Review Strategy). `delegate_task` blocks until the reviewer finishes; there is no handle to close, and a reviewer gets no Chorus session. Then read its VERDICT comment with `chorus_get_comments`. Each posts exactly one `VERDICT: PASS` / `PASS WITH NOTES` / `FAIL` comment. Verdicts are **advisory** — they do not auto-approve, auto-verify, or hard-block; you read the BLOCKERs and decide. A `FAIL` means route the BLOCKERs back for a fix before advancing (for a code-review FAIL, add fix tasks to the *approved* proposal via `skill_view("chorus:quick-dev")` and re-run once they are `done`). See `skill_view("chorus:review")` for the full pattern, including the round cap and the no-VERDICT handling.

---

## Choosing a collaboration mode

Pick the lightest mode that fits the shape of the work:

| Mode | Use when | How you run it |
|------|----------|----------------|
| **Single-owner drives one idea** | The work is one coherent feature | Assign the idea once (`chorus_pm_assign_idea`); that owner runs idea → proposal → tasks; you gatekeep the gates |
| **Fan-out children to N agents** | A theme decomposes into independent slices | Derive child ideas, assign each to a distinct owner; children run in parallel, each single-owner |
| **Parallel task waves** | One approved proposal with a task DAG | Assign the currently-unblocked tasks (`chorus_pm_assign_task`) to several dev agents; as tasks reach `done`, assign the next wave |
| **Review-only** | Work is already produced elsewhere | Follow the request-first protocol, read the current VERDICT, and gatekeep — no new delegation |

Guidance: start narrow. If a single owner can hold the whole feature in their head, prefer **single-owner** — coordination overhead is not free. Reach for **fan-out** only when slices are genuinely independent (separate scope, separable elaboration). Use **parallel task waves** only after a proposal is approved and its DAG is real; respect dependencies — `to_verify` does **not** unblock downstream, only `done` does.

Assigning to other agents (`chorus_pm_assign_idea` / `chorus_pm_assign_task`) wakes them through their own runtime; on Hermes the `chorus` gateway platform wakes an assigned Hermes agent. If you instead execute a wave yourself with in-process workers, run them as a Hermes `delegate_task(tasks=[...])` batch with one Chorus session per worker, as described in `skill_view("chorus:develop")` (Parallel Workers). That only changes how workers are spawned; the delegation, review, and gate rules here stay the same.

---

## Single-owner & concurrency discipline

- **One responsible assignee per idea at a time.** This mirrors the daemon's single-owner semantics: the idea is the authoritative pin root, and its owner's proposals/tasks/wakes inherit that identity. Don't leave an idea ambiguously "owned by the team."
- **Don't race duplicate sessions on the same work.** Two daemon sessions (or two agents) driving the same idea/task will collide on status transitions and produce conflicting wakes. Assign, then let one owner run.
- **Pin with `instanceUuid` when the work is tied to a place.** If a child idea's code lives on a specific host/cwd, pin the assignment to that AgentInstance so every downstream wake lands there instead of a random daemon. You can pin only yourself or an agent with your owner.

---

## Replying to the agent who woke you (advisory)

When an agent wakes a peer on a shared idea or task — an orchestrator dispatching a worker, or any agent `@mention`-ing another — the wake surfaces the **waker's live session anchor**: a note naming the waking agent and telling the woken peer that the waker has an open conversation on this idea. If you are the woken peer, **reply on the same idea/task resource** (comment there rather than opening a brand-new session) and your reply lands back in the waker's existing live session, keeping the collaboration on one thread instead of scattering into a fresh one.

This is **advisory, not routing.** There is no automatic server subscription and nothing is force-delivered — replying on the shared resource is simply *where a reply lands* (via the existing return path), not a guaranteed channel. When the waker's origin is **offline** at wake time, no live anchor is surfaced and the exchange degrades to **notify-only**: the reply reaches the waker as an ordinary notification it picks up on its next turn. Only idea/theme-anchored wakes carry this anchor; ad-hoc wakes with no shared idea do not.

---

## Reversed-Conversation gates (you never auto-ship)

Chorus is **AI proposes, humans verify**. As orchestrator you enforce that, you do not bypass it:

- **Elaboration gate (gateway resolve/skip).** When a child idea you assigned to another agent has its elaboration answered, you can close the elaboration gate yourself via `chorus_pm_validate_elaboration` (or `chorus_pm_skip_elaboration` for a trivially clear idea, after the human agrees) even though you are not the assignee — holding `idea:admin` is enough. This is the MCP parity of the UI Verify-Elaborate: it wakes the **assignee** agent to write the proposal. You gatekeep the gate; the assignee still authors the proposal (Reversed-Conversation preserved).
- **Proposal gate.** For managed work follow [Team review routing](#team-review-routing): current-round PASS first; human approval unless the exact Idea has human-requested YOLO. For unmanaged work, check the current verdict or wait for the submitter’s request and hand the approve/reject decision to the human owner unless human-requested YOLO applies. Do not self-approve just because you *can* (`proposal:admin`).
- **Design gate.** In a project that requires a design (`requireDesign` on `chorus_get_project`), a person approves a proposal that includes UI (`includesUi` on an input idea), even under YOLO; never try to waive a design. After the current-round PASS, ask the person for approval once and end the turn. A design task (`isDesign`) on a draft proposal is routed like any other task, but it does not count in the last-task check (it never starts the whole-Idea review), and it is verified only after its proposal is approved.
- **Verify gate.** On a Team-managed Idea, only its current active orchestrator verifies with existing permissions after a current-round task PASS / PASS WITH NOTES per [Team review routing](#team-review-routing). For unmanaged work, when a task reaches `to_verify`, check the current verdict or wait for the submitter’s request, then let the human verify. Permission to verify is not authorization to rubber-stamp your own coordinated work.
- **Never merge or push.** The orchestrator drives work up to "PR ready" and hands it back to the human — it does not merge, push, or otherwise ship autonomously. One exception: when the task's `delivery` sends its work to the idea's branch, that option being on is the approval to push to that branch and to the task's temporary branch, and to open the draft PR, also when the project started with the option on. The idea's assigned agent may take the shared PRs of its group out of draft when Chorus reports `canLeaveDraft: true`. A person merges the PRs.
- **Update the branch before final review.** Follow the [shared pull-request review](#shared-pull-request-review) steps for each group. Merge the current base into the group's PR branches, test and push them under the shared-branch exception. Reviewers stay read-only.
- **Don't wait in a loop for a pull request.** **Record the pull request, look at `watch.active` in the answer, and end the turn.** When it is `true`, Chorus wakes the agents named in `watch.wakes` when the pull request needs them, so never wait in a loop for a review, for checks or for a merge. When it is `false` with a `watch.reason`, or the answer has no `watch` (an older server), Chorus doesn't watch the pull request: do what `next` says, and check the pull request yourself. For a shared pull request, Chorus wakes the Idea's assigned agent. First go on with everything else that is ready. A task that needs someone else's pull request waits with the blocked flag and the link of that pull request ("Blocked by Something Outside Chorus" in the develop skill).

@mention the owner at each gate so the handoff is explicit and auditable.

---

## Shared pull-request review

Use this workflow for `reviewGroups[]` from `chorus_get_idea`. Each group is one shared branch, with its PRs across repositories, including replacements. With the option off, use the whole-Idea workflow above. Re-read the Idea and Team context when resuming. The active orchestrator retains managed review routing. For unmanaged work, the agent who verifies the group's last task asks for that group's review. The Idea's assigned agent records the final review and handles the shared PRs under the push exception. If a person holds the Idea, an agent of that person may record a final review for it under the tool's existing permission. Reviewers stay read-only.

1. **Prepare the group.** Refresh `reviewGroups[]` and match tasks to the shared branch using their `delivery.branch` and branch records. For the Idea's branch include set 1, tasks without a set and linked Quick Tasks belonging to that Idea. Exclude design tasks and tasks whose records all belong outside the group. An earlier set gets its own review while later sets are waiting. When each task of this group is `to_verify`, `done` or `closed`, managed review can run alongside the task reviews. The draft gate still waits until every task of the group is `done` or `closed`. For each open PR, fetch the current base and PR branch, merge the base into the PR branch with the existing shared-branch authority, test, then push and report the PR as described below. Follow step 6 of "Deliver to the idea's branch" in the develop skill, using the PR's actual head and base. Pass those names as quoted variables or structured arguments, never as pasted shell source. Resolve a missing PR by recording the right PR or its replacement. A group with no open PR has nothing to submit for shared review. If a branch record represents work that needs no PR, use `chorus_remove_branch_record({ ideaUuid, branchUuid })`. Ask a person if Chorus refuses.
2. **Request the review.** Use `chorus_request_review({ targetType: "idea", targetUuid: ideaUuid, branch, reviewKind, round, note })` with the group's `branch`. Use `full` before a passed review, or `new_commits` when an open PR already has a passed review. For a PR with no `reviewedSha`, review its whole diff even in a `new_commits` request. Provide the exact heads and accessible test evidence in the note. Follow the dispatch outcomes above. On local fallback pass the same branch, review kind, round and PR scope to the reviewer. The last set also checks the Idea as a whole. For each group and review cycle start at round 1, counting only that branch's requests and verdicts since its last recorded pass. After a pass, the next review cycle starts at round 1 with a fresh reading of its scope. A `main_update` record advances the covered head without starting or counting a review round. Match branch, kind, round, request ID and exact reviewed heads before acting. Use the existing lower configured limit if applicable, and cap each cycle at three rounds. Escalate an unresolved failure at the cap to a person.
3. **Record the outcome.** The Idea's assigned agent calls `chorus_record_final_review({ ideaUuid, kind, result, commentUuid, pullRequests: [{ branchUuid, headSha }] })` using the accepted verdict comment, where PASS WITH NOTES counts as `pass`. A `full` record names every PR of this group still open. A `new_commits` record names each reviewed PR. Use the full SHA the reviewer actually reviewed for each PR. On failure create fix tasks in the approved proposal and the same set, with `taskSetUuid` when there is a set. Without an approved proposal, create them as Quick Tasks with the same `ideaUuid`. After their task review and verification, review the group again within its cycle. If a task reviewer reports a failure caused by another task, send that task back if it is `to_verify` and you have authority. If it is `done`, create a fix task in its set. Review and verify that work through the normal task workflow.
4. **Take the group out of draft.** Re-read `chorus_get_idea` after recording, including when a repeated call returns an existing record. Wait for `canLeaveDraft: true` and verify the live heads still match the recorded review. Then run `gh pr ready <number> -R <repo>` for every draft PR in the group and report each PR with fresh facts. On a partial failure report the PRs whose state changed, re-read the group and finish any remaining eligible drafts. If the head changed, cover it first. A person merges the PRs. Continue the Idea normally when the next set is unblocked. Individual task verification follows its own gate; the Idea completion report still waits for the whole Idea.

**Report the PR facts.** After every push to a shared branch with a PR, after taking it out of draft, or when told it was approved or merged, read:

```sh
gh pr view <number> -R <repo> --json state,isDraft,reviewDecision,headRefOid,mergeStateStatus,additions,deletions,changedFiles
```

Use `chorus_record_branch` with the same recorded task or Idea, repository, PR head branch and `pullRequestUrl`. Send the current `status` (`draft`, `open`, `approved`, `merged` or `closed`), `headSha` from `headRefOid`, `changedLines` as additions plus deletions, and `changedFiles`. Set `canMerge: false` for closed, merged or draft PRs. For open non-drafts use true for `CLEAN`, `HAS_HOOKS` or `UNSTABLE`, false for other known states, and omit it for `UNKNOWN` or unavailable values. Omit unavailable facts instead of guessing. Every status report replaces all four facts. Report GitHub approval when it becomes known, even if the head stayed the same.

**When a passed PR gets a new head.** Fetch successfully first so both remote refs are current, pin the fetched PR head and use the PR's base branch for `BASE`. Check that `REVIEWED` (the PR's `reviewedSha`) is an ancestor of the PR head before using the clean-update path. Use the repository's fetched PR head branch for `BRANCH`, including the actual head branch for a replacement PR.

```sh
git fetch origin
git log --no-merges --format='%h %s' "$REVIEWED..origin/$BRANCH" "^origin/$BASE"
git rev-list --merges "$REVIEWED..origin/$BRANCH" "^origin/$BASE"
git show --remerge-diff --format= "$MERGE"
```

Only treat it as a clean update from the base if there are no new non-merge commits outside the base, and each listed merge is a two-parent merge from the base with a successful, warning-free and empty remerge diff. Otherwise request review of the new work. If the reviewed SHA is no longer an ancestor, request a full review. Use review for merges you cannot check, including with Git older than 2.35. If the update is clean, run the tests at the new head and record `kind: "main_update", result: "pass"` with its `branchUuid` and `headSha`, without `commentUuid`. Re-read the group before taking any PR out of draft.

**Three messages from Chorus.** Read the Idea's system comments for earlier messages and act only if fresh state still calls for it. These messages need no reply.

- **Every task on the branch is finished.** Prepare and test that branch, request its final review, record the result and check whether the group can leave draft.
- **A PR has commits that no review covers, or its newest commit is unknown.** Refresh its facts, including the head. If the head remains unavailable, report that limit and leave the draft gate pending. For a clean update from the base run tests and record `main_update`. Otherwise request `new_commits` if the group has a passed review, or `full` if it does not. A PR in the group without a covered commit needs its whole diff reviewed.
- **The final review covers the newest commits.** Re-read the corresponding group. If `canLeaveDraft` is still true and the live heads match, take its PRs out of draft and report them again.

---

## Sets of tasks

A proposal can split its tasks into ordered sets. Each set has a branch of its own and a pull request of its own in each repository. A later set waits until every task of the earlier sets is done or closed and their pull requests are merged. The proposal skill says when a set is allowed, and the develop skill says what a worker does when a start is refused. This section is for the agent that the Idea is assigned to.

Each group has its own final review and draft gate. Run the earlier group's review while later sets wait for its merge. After its tasks are finished and its newest heads are covered, the Idea's assigned agent can take its PRs out of draft when Chorus reports `canLeaveDraft: true`. A person then merges them so later sets can start.

**See the state.** `chorus_get_proposal` returns the sets in `taskSets[]`. `chorus_get_task` returns a task's set in `delivery.taskSet`, with `waiting: true` while it can't start. The Idea's page lists the sets and what each one waits for.

**Two messages from Chorus.** Chorus tells the Idea's assigned agent about two changes, each of them once. A message arrives as a mention from the sender `system:system`, whose name is the name of the product, and Chorus saves the same text as a comment on the Idea. **These messages need no reply.** Do what the message asks, and do not answer it. The wake text of a mention ends with "then respond" and offers a mention of `system:system`: that is not a valid mention and reaches nobody. If you were busy, you get only the newest mention on an Idea, so read the Idea's comments for an earlier message.

- **`Set 2 "<title>" can start`.** Either every task of the earlier sets is finished and the recorded pull requests are merged, or a person let the set start, and then the message gives the name and the reason. Find the set's tasks with `chorus_get_unblocked_tasks` and dispatch them as usual. Their `delivery.branch` is the set's branch, which starts from the updated base branch. If the message names repositories without a recorded pull request, and an earlier set changed one of them, record that pull request before you start. The set then waits again until it is merged.
- **`<pull request> was closed without merging, so set 2 "<title>" keeps waiting`.** Find out why it was closed. If another pull request replaces it, record that one, as described below. If the plan has to change, ask a person. Do not remove the closed record to get past the wait: Chorus refuses that with `TASK_SET_RECORD_IN_USE` while a later set is not finished.

**Record a replacement pull request.** Record the new pull request in the same repository, with a task of the set that the closed one belongs to:

```
chorus_record_branch({ taskUuid: "<task-uuid in that set>", repository: "<Owner/Name>", branch: "<branch of the new pull request>", pullRequestUrl: "<link>", status: "open", headSha: "<full SHA>", canMerge: false, changedLines: 42, changedFiles: 3 })
```

Use the actual status and facts from the PR, as described in [Shared pull-request review](#shared-pull-request-review). The task links the record to its set, also when the new pull request comes from another branch. The closed pull request stops counting when the newer one is merged.

**Move a task to another set.** Only the Idea's assigned agent can, or a person with Editor access to the project, and only while work on the task has not started:

```
chorus_update_task({ taskUuid: "<task-uuid>", taskSetUuid: "<uuid of an active set in taskSets[]>" })
```

- Send the move in a call of its own, without `status`.
- It is refused when the task has started (`TASK_STARTED`), when the dependencies would then point to a later set (`TASK_SET_ORDER`), when the task is the only one of its set (`TASK_SET_EMPTY`), and when the target set is finished and merged (`TASK_SET_MERGED`).
- Moving a waiting task into an earlier set that is still open is a change of plan: the task then ships in that set's pull request. Do it only when the task can really share that pull request, never to get past the wait.

**Ask for a new set.** When tasks of an approved proposal need an earlier PR to merge, or a person asks to split an oversized PR, ask for a new later set. Give the merge dependency or PR size as the reason and include only tasks that have not started:

```
chorus_pm_request_task_set({ proposalUuid: "<proposal-uuid>", title: "<title>", reason: "<one line: merge dependency or PR size>", taskUuids: ["<task-uuid>"] })
```

- The new set is always the last one, and none of its tasks may have started.
- The call raises one approval request on the Idea, with the answers `approve` and `decline`. Do not raise a second request for it. End your turn: the answer wakes you.
- Read the result with `chorus_get_proposal`: `taskSets[]` shows the set as `active` or `declined`.
- **When the set is `declined` although the person approved it,** a rule no longer held at that moment, for example because one of the tasks had started. Call `chorus_pm_request_task_set` again: it refuses and names the rule that no longer holds.
- A release or a deploy that later tasks need is a set of its own, without a pull request (see "Sets of tasks" in the proposal skill).

**Follow-up work after every set is merged** goes into the last set, as a new task: `chorus_create_tasks` with the `taskSetUuid` of the last set. The merged branch is not used again, so the task's `delivery` gives `target: "own_pr"` and the task gets a pull request of its own. Every new task of a proposal that has sets names its set, also a fix task after a review.

**Only a person can let a waiting set start.** No agent can, whatever its permissions, and `force` does not skip the wait. Never start the work somewhere else to get around it. When a set has to start early, for example because a merge was not recorded correctly, raise one approval request on the Idea (`chorus_request_approval`). It asks a person to let the set start on the Idea's page, and it gives your reason. Then end your turn. The answer alone starts nothing: the person lets the set start on the page, and Chorus then sends you the "can start" message.

---

## Derive a child idea vs add a task vs assign directly

| Do this | When |
|---------|------|
| **Derive a new child idea** (`chorus_pm_create_idea` + assign) | The slice is genuinely separate scope that deserves its own elaboration, proposal, and owner — a theme decomposition, or a parallelizable sub-feature. |
| **Add a task to an approved proposal** (`chorus_create_tasks` with `proposalUuid`) | The work is a discrete unit of the **same** feature that already has a proposal — e.g. code-review fix tasks, or a follow-up step in an existing DAG. |
| **Assign the existing idea/task directly** (`chorus_pm_assign_idea` / `chorus_pm_assign_task`) | The work is already scoped and just needs a (different) owner or executor — reassignment, taking over a stalled idea, or distributing existing tasks. |

Rule of thumb: **new scope → child idea; same-proposal unit → task; only the owner changes → assign.**
