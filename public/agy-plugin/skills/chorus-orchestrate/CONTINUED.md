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
