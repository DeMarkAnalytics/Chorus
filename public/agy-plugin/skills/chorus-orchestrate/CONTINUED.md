<!-- agy-continued-from: SKILL.md (chorus-orchestrate); the first part of this skill is SKILL.md -->
## Replying to the agent who woke you (advisory)

When an agent wakes a peer on a shared idea or task — an orchestrator dispatching a worker, or any agent `@mention`-ing another — the wake surfaces the **waker's live session anchor**: a note naming the waking agent and telling the woken peer that the waker has an open conversation on this idea. If you are the woken peer, **reply on the same idea/task resource** (comment there rather than opening a brand-new session) and your reply lands back in the waker's existing live session, keeping the collaboration on one thread instead of scattering into a fresh one.

This is **advisory, not routing.** There is no automatic server subscription and nothing is force-delivered — replying on the shared resource is simply *where a reply lands* (via the existing return path), not a guaranteed channel. When the waker's origin is **offline** at wake time, no live anchor is surfaced and the exchange degrades to **notify-only**: the reply reaches the waker as an ordinary notification it picks up on its next turn. Only idea/theme-anchored wakes carry this anchor; ad-hoc wakes with no shared idea do not.

---

## Reversed-Conversation gates (you never auto-ship)

Chorus is **AI proposes, humans verify**. As orchestrator you enforce that, you do not bypass it:

- **Elaboration gate (gateway resolve/skip).** When a child idea you assigned to another agent has its elaboration answered, you can close the elaboration gate yourself via `chorus_pm_validate_elaboration` (or `chorus_pm_skip_elaboration` for a trivially clear idea) even though you are not the assignee — holding `idea:admin` is enough. This is the MCP parity of the UI Verify-Elaborate: it wakes the **assignee** agent to write the proposal. You gatekeep the gate; the assignee still authors the proposal (Reversed-Conversation preserved).
- **Proposal gate.** For managed work follow [Team review routing](SKILL.md#team-review-routing): current-round PASS first; human approval unless the exact Idea has human-requested YOLO. For unmanaged work, check the current verdict or wait for the submitter’s request and hand the approve/reject decision to the human owner unless human-requested YOLO applies. Do not self-approve just because you *can* (`proposal:admin`).
- **Design gate.** In a project that requires a design (`requireDesign` on `chorus_get_project`), a person approves a proposal that includes UI (`includesUi` on an input idea), even under YOLO; never try to waive a design. After the current-round PASS, ask the person for approval once and end the turn. A design task (`isDesign`) on a draft proposal is routed like any other task, but it does not count in the last-task check (it never starts the whole-Idea review), and it is verified only after its proposal is approved.
- **Verify gate.** On a Team-managed Idea, only its current active orchestrator verifies with existing permissions after a current-round task PASS / PASS WITH NOTES per [Team review routing](SKILL.md#team-review-routing). For unmanaged work, when a task reaches `to_verify`, check the current verdict or wait for the submitter’s request, then let the human verify. Permission to verify is not authorization to rubber-stamp your own coordinated work.
- **Never merge or push.** The orchestrator drives work up to "PR ready" and hands it back to the human — it does not merge, push, or otherwise ship autonomously. One exception: when the task's `delivery` sends its work to the idea's branch, turning that option on is the approval to push to that branch and to the task's temporary branch, and to open the draft PR. It never covers a merge.
- **Bring the Idea's branch up to date before the whole-Idea review.** When the Idea uses one feature branch (`delivery.mode` is `idea_branch` in `chorus_get_task` for its tasks), the Idea's assigned agent merges the base branch into the Idea's branch, runs the tests and pushes, before the whole-Idea review starts. It does so in every repository of the Idea whose `target` in `delivery.repositories` is still `idea_branch`. Follow step 6 of "Deliver to the idea's branch" in the develop skill, without waiting for a conflict. This is not a merge of the pull request, and the push is the one that the exception above allows. Reviewers stay read-only: a reviewer never merges or pushes.

@mention the owner at each gate so the handoff is explicit and auditable.

---

## Sets of tasks

A proposal can split its tasks into ordered sets. Each set has a branch of its own and a pull request of its own in each repository. A later set waits until every task of the earlier sets is done or closed and their pull requests are merged. The proposal skill says when a set is allowed, and the develop skill says what a worker does when a start is refused. This section is for the agent that the Idea is assigned to.

**See the state.** `chorus_get_proposal` returns the sets in `taskSets[]`. `chorus_get_task` returns a task's set in `delivery.taskSet`, with `waiting: true` while it can't start. The Idea's page lists the sets and what each one waits for.

**Two messages from Chorus.** Chorus tells the Idea's assigned agent about two changes, each of them once. A message arrives as a mention from the sender `system:system`, whose name is the name of the product, and Chorus saves the same text as a comment on the Idea. **These messages need no reply.** Do what the message asks, and do not answer it. The wake text of a mention ends with "then respond" and offers a mention of `system:system`: that is not a valid mention and reaches nobody. If you were busy, you get only the newest mention on an Idea, so read the Idea's comments for an earlier message.

- **`Set 2 "<title>" can start`.** Either every task of the earlier sets is finished and the recorded pull requests are merged, or a person let the set start, and then the message gives the name and the reason. Find the set's tasks with `chorus_get_unblocked_tasks` and dispatch them as usual. Their `delivery.branch` is the set's branch, which starts from the updated base branch. If the message names repositories without a recorded pull request, and an earlier set changed one of them, record that pull request before you start. The set then waits again until it is merged.
- **`<pull request> was closed without merging, so set 2 "<title>" keeps waiting`.** Find out why it was closed. If another pull request replaces it, record that one, as described below. If the plan has to change, ask a person. Do not remove the closed record to get past the wait: Chorus refuses that with `TASK_SET_RECORD_IN_USE` while a later set is not finished.

**Record a replacement pull request.** Record the new pull request in the same repository, with a task of the set that the closed one belongs to:

```
chorus_record_branch({ taskUuid: "<task-uuid in that set>", repository: "<Owner/Name>", branch: "<branch of the new pull request>", pullRequestUrl: "<link>", status: "open" })
```

The task links the record to its set, also when the new pull request comes from another branch. The closed pull request stops counting when the newer one is merged.

**Move a task to another set.** Only the Idea's assigned agent can, or a person with Editor access to the project, and only while work on the task has not started:

```
chorus_update_task({ taskUuid: "<task-uuid>", taskSetUuid: "<uuid of an active set in taskSets[]>" })
```

- Send the move in a call of its own, without `status`.
- It is refused when the task has started (`TASK_STARTED`), when the dependencies would then point to a later set (`TASK_SET_ORDER`), when the task is the only one of its set (`TASK_SET_EMPTY`), and when the target set is finished and merged (`TASK_SET_MERGED`).
- Moving a waiting task into an earlier set that is still open is a change of plan: the task then ships in that set's pull request. Do it only when the task can really share that pull request, never to get past the wait.

**Ask for a new set.** When tasks of an approved proposal turn out not to work until an earlier pull request is merged, ask a person:

```
chorus_pm_request_task_set({ proposalUuid: "<proposal-uuid>", title: "<title>", reason: "<one line: why it can't share the earlier pull request>", taskUuids: ["<task-uuid>"] })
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
