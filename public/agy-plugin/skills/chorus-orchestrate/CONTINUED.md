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

## Derive a child idea vs add a task vs assign directly

| Do this | When |
|---------|------|
| **Derive a new child idea** (`chorus_pm_create_idea` + assign) | The slice is genuinely separate scope that deserves its own elaboration, proposal, and owner — a theme decomposition, or a parallelizable sub-feature. |
| **Add a task to an approved proposal** (`chorus_create_tasks` with `proposalUuid`) | The work is a discrete unit of the **same** feature that already has a proposal — e.g. code-review fix tasks, or a follow-up step in an existing DAG. |
| **Assign the existing idea/task directly** (`chorus_pm_assign_idea` / `chorus_pm_assign_task`) | The work is already scoped and just needs a (different) owner or executor — reassignment, taking over a stalled idea, or distributing existing tasks. |

Rule of thumb: **new scope → child idea; same-proposal unit → task; only the owner changes → assign.**
