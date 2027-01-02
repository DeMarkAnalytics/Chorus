<!-- agy-continued-from: SKILL.md (chorus-develop); the first part of this skill is SKILL.md -->
### Step 5.2: Let Chorus Watch the Pull Request

**Record the pull request, look at `watch.active` in the answer, and end the turn.** When it is `true`, Chorus wakes the agents named in `watch.wakes` when the pull request needs them, so never wait in a loop for a review, for checks or for a merge. When it is `false` with a `watch.reason`, or the answer has no `watch` (an older server), Chorus doesn't watch the pull request: do what `next` says, and check the pull request yourself.

This holds for a pull request of your own and for the shared one of an idea. Before you end the turn, do what is left of the task: report the work, check the acceptance criteria and submit. When Chorus doesn't watch the pull request, first read below what to do before you submit.

- **What Chorus tells:** requested changes, a new review with comments, a conflict with the base branch, failed checks, an approval, a merge, and a close without a merge. Once the work is finished, it no longer tells an approval, a merge or a close.
- **Who is woken:** the agent of each linked task. For a shared pull request, or one without a task, it is the idea's assigned agent. When `watch.wakes` is empty, no agent is assigned, and the idea's person gets a notification instead.
- **The message** comes from the sender "Chorus" and is also saved as a comment on the task or the idea. It lists what is new and the next step, and it needs no reply. Read the fresh state with `chorus_get_task` before you act (`readiness` and `watch` in `branches[].pullRequest`). If you were busy, you get only the newest message, so read the earlier comments from Chorus too.
- **After a fix,** push and end the turn again. Chorus reads the new commit by itself.
- **Ready to merge:** while `watch.active` is `true`, Chorus puts a pull request that can be merged into the Pending list of the idea's person and notifies that person: one of your own once its newest commit is approved, a shared one after its final review. Don't ask for that merge as well. When nobody is going to approve a pull request of your own, ask for the merge with an approval request (Step 5.6).

**When Chorus doesn't watch the pull request,** `watch.reason` says why:

| `watch.reason` | Do this |
|---|---|
| `not_read_yet` | Call `chorus_record_branch` once more. If the answer is the same, check the pull request yourself |
| `no_pull_request` | Record the pull request with its link once it exists |
| `not_connected`, `token_refused`, `no_access` | Check the pull request yourself, and say in your work report that Chorus can't read it. Only a workspace admin or the person who runs the server can change that |

Do the same when there is no record to watch: for a task without an idea, and on a server without `chorus_record_branch`. Then you can't report the status either, so name the pull request in your work report.

**To check it yourself,** look at its reviews, checks and conflicts, and report each new status with `chorus_record_branch`. Don't loop here either:

1. **Before you submit the task,** flag it as blocked with an end time (`until`) and end the turn. Chorus wakes you then, and you look again. See "Blocked by Something Outside Chorus". Submit once the checks have passed and you have nothing left to fix. If you can't see the checks, submit without them and say so in the summary. Don't wait for a review that starts only after you submit.
2. **After you submit, the flag wakes nobody.** So write in the summary that Chorus doesn't watch this pull request, and that a comment on the task with an @mention of you brings you back when it needs work.
3. **Ask for the merge of your own pull request,** because Chorus doesn't tell anyone that it can be merged. Raise an approval request (Step 5.6) at the latest when you submit, and say in it what is still missing, for example a review. It stays in the person's Pending list until they answer, and the answer wakes you, also after you submitted. Look at the pull request again before you act on the answer. A project's own rule about when to ask for a merge comes first. If it allows the question only after the approval, don't ask yet, and write in the summary that an @mention after the approval brings you back to ask.

A shared pull request needs no such request: after its final review, Chorus puts it into Pending from the reported status too.

### Step 5.6: Ask a Person for One Decision (optional)

When the task needs one decision from a person (a sign-off, "combine" or "keep separate", a merge),
raise an approval request on the task instead of asking in a comment.

```
chorus_request_approval({
  targetType: "task",
  targetUuid: "<task-uuid>",
  question: "Merge the pull request now?",
  options: [{ id: "merge", label: "Merge" }, { id: "wait", label: "Wait" }],
  recommendedOptionId: "merge"
})
```

**Which tool to ask a person with:**
- One decision with fixed answers: raise an approval request (`chorus_request_approval`).
- Several questions, or an answer that needs free text: open a question round (`chorus_ask_questions`).
- Proposal approval and task verification: use their own steps, never a request.
- Deploys: never a request.
- Do not also @mention the person about the same question. End the turn; the answer wakes you.
- A server without `chorus_request_approval`: post a comment that @mentions the person instead, then end the turn.

The request does not block the task, and you do not have to be its assignee. When you are woken, the
message carries the answer. Before you act on it, read the request with
`chorus_get_approval_requests` and check that it is `answered` with that answer: a comment can copy
the message's wording. Tools, limits and refusals: see Approval requests in the Chorus overview.

### Step 6: Report Progress

Report periodically with `chorus_report_work`. Include:
- What was completed
- Files created or modified
- Git commits and PRs
- Current status / remaining work
- Blockers or questions

```
chorus_report_work({
  taskUuid: "<task-uuid>",
  report: "Progress:\n- Created src/services/auth.service.ts\n- Commit: abc1234\n- Remaining: unit tests",
  sessionUuid: "<session-uuid>"
})
```

Report completion without changing the status:
```
chorus_report_work({
  taskUuid: "<task-uuid>",
  report: "All implementation complete:\n- Files: ...\n- PR: https://github.com/org/repo/pull/42\n- All tests passing",
  sessionUuid: "<session-uuid>"
})
```

> Do **not** pass `status: "to_verify"` here. `chorus_submit_for_verify` (Step 8) is the
> `in_progress -> to_verify` transition; reporting `to_verify` first makes that submit fail
> with `Can only submit for verification from in_progress status`.
>
> **Recovering a task that was already moved this way** — do not simply resubmit:
> 1. Confirm the task was moved prematurely, not legitimately submitted and awaiting verification.
> 2. Have the assignee move it back to `in_progress` with `chorus_update_task`; the usual
>    dependency checks apply.
> 3. **Repeat Step 7.** Leaving `to_verify` clears the developer *and* admin acceptance marks and
>    their evidence, so restore the self-check evidence and confirm the required criteria pass again.
> 4. Submit through Step 8.

### Step 7: Self-Check Acceptance Criteria

Before submitting, check structured acceptance criteria:

```
task = chorus_get_task({ taskUuid: "<task-uuid>" })

# If task.acceptanceCriteriaItems is non-empty:
chorus_report_criteria_self_check({
  taskUuid: "<task-uuid>",
  criteria: [
    { uuid: "<criterion-uuid>", devStatus: "passed", devEvidence: "Unit tests cover this" },
    { uuid: "<criterion-uuid>", devStatus: "passed", devEvidence: "Verified manually" }
  ]
})
```

> For **required** criteria, keep working until you can self-check as `passed`. Only use `failed` for **optional** criteria that are out of scope.

### Step 8: Submit for Verification

Follow [Team review routing](../chorus-orchestrate/SKILL.md#team-review-routing). Only the current active orchestrator requests reviews for a managed Idea; a developer or product delegate submits and leaves routing to that orchestrator. For unmanaged work the submitter asks for proposal/task review, and the agent verifying the last task asks for code review of its shared group, or of the whole Idea when it has no shared review groups. Call `chorus_request_review({ targetType, targetUuid, round })` without `reviewerUuid`. On `requested`, end the turn without polling. On `self_review`, start the matching read-only reviewer sub-agent in the same turn. If the tool is missing or an older server requires `reviewerUuid`, use that same fallback once. Other errors need resolution; a round-limit error stops the loop for human review.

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

> **Local reviewer fallback:** Use the matching read-only reviewer on `self_review` or an older server without automatic routing.

After the reviewer completes, read **this round's** VERDICT:
```
chorus_get_comments({ targetType: "task", targetUuid: "<task-uuid>" })
```
Find the `VERDICT:` comment posted **after you dispatched the reviewer** — not an older round's — and act on it. Do not verify or reopen before you have read that comment:

- **VERDICT: PASS** — All AC verified, no issues. Proceed to admin verification.
- **VERDICT: PASS WITH NOTES** — All AC verified, minor notes. Proceed to admin verification (notes are non-blocking).
- **VERDICT: FAIL** — BLOCKERs found. Do NOT verify. Fix the BLOCKERs listed in the reviewer's comment, then resubmit.

If no new `VERDICT:` comment appears after the reviewer returns, check what it *did* post. A comment reporting that the round limit was reached, or any other explicit refusal to review, is a deliberate escalation to a human: STOP — do not respawn, do not self-review, do not post a VERDICT of your own. If it posted nothing at all, respawn it ONCE, telling it to stay within its turn budget and reserve its last turns for the VERDICT, then apply this same check again to what the retry posts. An explicit refusal from the retry still means STOP; only a second true silence lets you review the task yourself as a read-only pass using the checklist and POST the VERDICT comment. **Absence is never a PASS.**

> **Final code-review gateway (after the Idea's LAST task is verified):** For an unmanaged Idea, the agent who verifies its last task asks Chorus for `targetType: "idea"` before writing a report or shipping. For managed Ideas, the orchestrator uses the aggregate review from the submission stage.
> When this task has a [shared review group](../chorus-orchestrate/CONTINUED.md#shared-pull-request-review), use its branch and the group’s last-task check. The whole-Idea path below applies when there are no shared review groups.

> **On local fallback:** Start the `chorus-code-reviewer` with `invoke_subagent` (`TypeName: "chorus-code-reviewer"`) and wait for its completion message, passing the `ideaUuid` + round number; then read THIS round's `VERDICT` comment on the idea before deciding. It reviews the Idea's **aggregate** code change across all its tasks (cross-task integration, architecture, security, regression, feature-level coverage) and posts one `VERDICT` comment on the **idea**. `PASS` / `PASS WITH NOTES` → ship; `FAIL` → fix via `/chorus-quick-dev` (`chorus_create_tasks` with `proposalUuid` set to the current approved proposal so the fix tasks attach to it — do NOT reopen the verified tasks). Group related small BLOCKERs by default; split only materially large or independently testable fixes. Require AC self-check, independent task review, and admin verification for every fix task. Re-run aggregate review only after every fix is successfully `done`; a failed or cancelled fix stops the loop and escalates. Advisory/behavioral, like the other reviewers. Run it **before** any idea-completion report.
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
| Session disappears from Settings | No activity for 1h (default lists hide stale sessions). The session row still exists — reachable via MCP `chorus_list_sessions` / `chorus_get_session`. Send a heartbeat (or check in to a task; reading a session does not count) to make it visible again |
| Task stuck in wrong status | Use `chorus_update_task` to reset, or reopen via admin |

---

## Deliver to the idea's branch

A project can use one feature branch per idea. Every task of such an idea puts its commits on the idea's branch, and each repository gets one draft pull request for the whole idea. `delivery` in `chorus_get_task` says whether your task works this way. Read it before you create a branch, and read it again before you push: it is newer than the wake message.

**When this section applies.** Only when `delivery.mode` is `idea_branch`, and in each repository only while its `target` in `delivery.repositories` is `idea_branch`. A repository that is not listed yet counts as `idea_branch` without a pull request. In every other case deliver as without the option, with your own branch and pull request as Step 5.1 says: when the mode is `own_pr`, when the repository's `target` is `own_pr` (the idea's pull request there is merged), and when the task has no `delivery` (an older server).

**What you may push.** Never merge or push without explicit human approval. One exception: when the task's `delivery` sends its work to the idea's branch, that option being on is the approval to push to that branch and to the task's temporary branch, and to open the draft PR, also when the project started with the option on. The idea's assigned agent may take the shared PRs of its group out of draft when Chorus reports `canLeaveDraft: true`. A person merges the PRs. The approval is for the agent that has the task, and for the idea's assigned agent when it merges the base branch in (step 6). A reviewer pushes nothing.

These rules hold in every step:

- **Never force-push the idea's branch.** Force is allowed only on your task's temporary branch, and only with the lease shown in steps 3 and 7.
- **Never record the temporary branch in Chorus.** `chorus_record_branch` is for the idea's branch and its pull request. A recorded temporary branch would show up as open work on the idea.
- **If the idea's branch fails its tests because of another task,** comment on that task and mention its agent. Do not fix it silently.
- **If you cannot push,** say so on your task and ask the idea's assigned agent. Do not open a pull request elsewhere.

Run the commands in a POSIX shell (Git Bash on Windows), in your own git worktree, once for each repository that the task changes. Set these variables first, with the values in single quotes as shown, and keep the double quotes in every command: write a `'` inside any value, including `BASE`, as `'\''` (for example, `BASE='release/o'\''brien'`).

```bash
TASK='<task-uuid>'
BRANCH='<delivery.branch>'            # the idea's branch
TASK_BRANCH='<delivery.taskBranch>'   # the task's temporary branch
BASE='<base branch>'                  # the branch that the idea's pull request goes into, normally the repository's default branch
SAVED="refs/worktree/chorus-saved/$TASK"   # a mark of this worktree: the commit that you last saved to the temporary branch
```

If `$BRANCH` is the same as `$BASE`, or is another branch that people share, such as the default branch or a release branch, stop and say so on your task. The idea's branch must be a branch of its own.

**A merge that nobody reported.** Chorus can miss a merge when it can't read the Git host. So when `delivery` names a pull request for the repository, read its state from the Git host before step 1 and again right before every push to `$BRANCH`, for example with `gh pr view '<pullRequestUrl>' --json state --jq .state`.

- **It is merged:** do not push to `$BRANCH`, and do not create that branch again. Report the merge with the facts of step 5, on the task's idea (its `ideaUuid`, else the first of its proposal's `inputUuids`) and not on the task: `chorus_record_branch({ ideaUuid: "<idea-uuid>", repository: "<Owner/Name>", branch: "<delivery.branch>", pullRequestUrl: "<pullRequestUrl>", status: "merged" })`. Then read `delivery` again and follow it. If it names another pull request, check that one too. If it still gives `idea_branch` with the merged one, treat the repository as `own_pr`. For `own_pr`, start your own branch from the base branch, and take along only those of your commits that the merged pull request does not have.
- **Its state can't be read:** go on with the steps below, and say so in your work report.

### 1. Start

```bash
git fetch --prune origin
git rev-parse --verify --quiet "refs/remotes/origin/$BRANCH"
```

If the second command prints nothing, the idea's branch does not exist yet in this repository. Create it from the base branch and fetch again:

```bash
git push origin "refs/remotes/origin/$BASE:refs/heads/$BRANCH"
git fetch --prune origin
```

If git refuses this push, another agent has just created the branch, which is fine. In both cases record the branch:

```
chorus_record_branch({ taskUuid: "<task-uuid>", repository: "<Owner/Name>", branch: "<delivery.branch>" })
```

Check the clone's worktrees before moving any branch. If a listed folder was deleted, run `git worktree prune` and list again. The last three commands print a commit or nothing:

```bash
git worktree list
git rev-parse --verify --quiet "refs/heads/$TASK_BRANCH"
git rev-parse --verify --quiet "refs/remotes/origin/$TASK_BRANCH"
git rev-parse --verify --quiet "$SAVED"
```

Take the first case that fits:

- **Another worktree shows `[$TASK_BRANCH]` or is detached for this task in step 6.** For each detached worktree, set `OTHER` to its path and check `git -C "$OTHER" rev-parse --verify --quiet "refs/worktree/chorus-merging/$TASK"`. A commit means that worktree is using this task's branch. Stop and read the task before renaming anything. If that session has ended and the task is yours, continue in its worktree.
- **This worktree is detached and marked for this task.** Resume step 6 here before switching branches. Finish any merge in progress first. If the merge commit already exists, run its tests and push it as in step 6.
- **You have a local `$TASK_BRANCH`.** Compare the mark `$SAVED` with `origin/$TASK_BRANCH`.
  - They are the same commit, or neither exists: your local branch is current. Run `git switch "$TASK_BRANCH"`. If `origin/$TASK_BRANCH` does not exist, also run `git rebase "origin/$BRANCH"`. This is also how a fix after delivery starts.
  - Otherwise another agent has worked on the task since your last save. Keep your branch under another name with `git branch -m "$TASK_BRANCH" "$TASK_BRANCH-old-$(git rev-parse --short "refs/heads/$TASK_BRANCH")"`. Go on with the next case that fits, and then check the kept branch for work that is missing.
- **`origin/$TASK_BRANCH` exists.** Someone started this task. Remember its commit as the last saved one with `git update-ref "$SAVED" "refs/remotes/origin/$TASK_BRANCH"`, then run `git switch -c "$TASK_BRANCH" --no-track "origin/$TASK_BRANCH"`.
- **Neither exists.** Clear an old mark with `git update-ref -d "$SAVED"`, then run `git switch -c "$TASK_BRANCH" --no-track "origin/$BRANCH"`.

Always start from the idea's branch, never from the base branch. A task that starts from a newer base branch copies the base branch's commits onto the idea's branch when it delivers.

### 2. Commit

Every commit that you make for the task carries the task's UUID in a line at the end of its message:

```bash
git commit -m "<what changed>" --trailer "Chorus-Task: $TASK"
```

The project's own trailers stay, in the order that the project wants. `--trailer` needs git 2.32. With an older git, write the line yourself: end the message with an empty line and then `Chorus-Task: <task-uuid>`, next to the project's other trailers.

### 3. Save unfinished work

Save before you end a turn, and after each larger step:

```bash
git push --force-with-lease="refs/heads/$TASK_BRANCH:$(git rev-parse --verify --quiet "$SAVED")" origin "refs/heads/$TASK_BRANCH:refs/heads/$TASK_BRANCH" &&
  git update-ref "$SAVED" "refs/heads/$TASK_BRANCH"
```

The lease names the commit that you saved last, or nothing the first time. Git accepts the push only if nobody else has pushed to the temporary branch since then. Keep the `&&`: the mark may move only after git accepted the push. The command names your task's branch, so it saves that branch also while you are on another commit, as in step 6.

If git refuses the push, another agent has taken over the task: stop, keep your commits, and read the task. Never use `--force`, and never use `--force-with-lease` without the commit: after a fetch it protects nothing.

### 4. Deliver

When the work is finished and committed:

1. Bring in what the other tasks have delivered. Every task started from the idea's branch, so only your own commits are replayed.
   ```bash
   git fetch origin
   git rebase "origin/$BRANCH"
   ```
2. If git stops with a conflict, read the other task in Chorus first: its UUID is in the `Chorus-Task` line of the commit that you conflict with. Fix the files, `git add` them, and run `git rebase --continue`. If the two tasks want opposite things, run `git rebase --abort`, stop, and ask the idea's assigned agent.
3. Run the project's tests.
4. Check again that the pull request is not merged, as described before step 1. Then push, never with force:
   ```bash
   git push origin "HEAD:refs/heads/$BRANCH"
   ```
   If git refuses because the branch has moved, another task delivered first. Go back to point 1.

### 5. Pull request

Read `delivery` again with `chorus_get_task`. If `pullRequestUrl` is null for the repository, open a draft pull request from `$BRANCH` into `$BASE`, for example with `gh pr create --draft --base "$BASE" --head "$BRANCH" --title '<title of the idea>' --body '<what the idea delivers>'`. Put the title and the body in single quotes, like the values above, so that the shell runs nothing in them; write a `'` inside them as `'\''`. If the host says that one exists already, use that one.

**Report facts after every push to a shared branch with a PR.** Read `gh pr view <number> -R <repo> --json state,isDraft,reviewDecision,headRefOid,mergeStateStatus,additions,deletions,changedFiles`. Send the current status and all available facts with `chorus_record_branch`: `headSha` from `headRefOid`, `changedLines` as additions plus deletions, `changedFiles`, and `canMerge`. Use `canMerge: false` for draft, merged or closed PRs. For open non-drafts, use true for `CLEAN`, `HAS_HOOKS` and `UNSTABLE`, false for other known states, and omit it for `UNKNOWN` or unavailable values. Every status report replaces all four facts. Report the PR again after opening it, taking it out of draft, or learning it was approved or merged. Use the existing status when the PR already exists. For example, after reading the facts for a draft:

```
chorus_record_branch({ taskUuid: "<task-uuid>", repository: "<Owner/Name>", branch: "<delivery.branch>", pullRequestUrl: "<link>", status: "draft", headSha: "<full SHA>", changedLines: 42, changedFiles: 3, canMerge: false })
```

When you are the Idea's assigned agent, handle the shared-review messages using [Shared pull-request review](../chorus-orchestrate/CONTINUED.md#shared-pull-request-review): prepare and request the group's final review when its last task finishes, test and record a clean base update or request review when its PR has uncovered commits, and confirm `canLeaveDraft` before taking the group's PRs out of draft and reporting them again. If you are only the developer, leave the group's coordination to the Idea's assigned agent.

Then look at `watch.active` in the answer and end the turn, as Step 5.2 says.

Never merge the pull request.

### 6. Conflict with the base branch

After `git fetch origin`, this command exits with 1 when the idea's branch conflicts with the base branch, and with 0 when it does not. It changes no file:

```bash
git merge-tree --write-tree "origin/$BRANCH" "origin/$BASE"
```

Before either detach in this step, if you have a task, mark this worktree with `git update-ref "refs/worktree/chorus-merging/$TASK" HEAD`. Keep the mark until you leave detached HEAD, including on a retry. After switching back to your task branch, clear it with `git update-ref -d "refs/worktree/chorus-merging/$TASK"`.

On a conflict, merge the base branch in:

```bash
git switch --detach "origin/$BRANCH"
git merge "origin/$BASE"
```

Fix the conflicts, `git add` the files, and finish the merge with `git commit --no-edit`. When there was no conflict to fix, as it can be when the idea's assigned agent merges before the final review, git finishes the merge by itself: leave out `git commit`. A commit that only merges the base branch in gets no `Chorus-Task` line. Run the project's tests, then push as in step 4 with `git push origin "HEAD:refs/heads/$BRANCH"`. If git refuses the push, run `git fetch origin` and begin this step again: the merge that you made is dropped, and you make it again on the new state. Report the current PR facts as in step 5. Afterwards go back to your task's branch, if you have one, with `git switch "$TASK_BRANCH"`.

This puts the base branch into the idea's branch. It is not a merge of the pull request, which stays forbidden.

`--write-tree` needs git 2.38. With an older git, run `git switch --detach "origin/$BRANCH"` and then `git merge --no-commit --no-ff "origin/$BASE"`. If git names conflicts, you are in the merge already: go on with fixing them as above. If git says "Already up to date", there is nothing to merge and nothing to undo. Otherwise there is no conflict: undo the merge with `git merge --abort`. In both cases without a conflict, go back to your task's branch.

### 7. Clean up

If `git rev-parse --verify --quiet "$SAVED"` prints a commit, delete the temporary branch and then the mark. This is also so after you took over a task.

```bash
git push --force-with-lease="refs/heads/$TASK_BRANCH:$(git rev-parse --verify --quiet "$SAVED")" origin ":refs/heads/$TASK_BRANCH" &&
  git update-ref -d "$SAVED"
```

Without the second command, git would refuse your next save. Keep the `&&`: the mark may go only after git accepted the delete. If git refuses the delete, another agent has taken over the task: stop and read the task. Keep the local branch for fixes.

List the commits that you delivered in your work report, then submit the task:

```bash
git log "origin/$BASE..origin/$BRANCH" --grep="^Chorus-Task: $TASK" --format='%h %s'
```

### 8. Fixes after a review

A fix is a new commit. Never change a commit that is already on the idea's branch. Begin again at step 1, then commit, save and deliver in the same way.

To see which task each commit on the idea's branch belongs to:

```bash
git log "origin/$BASE..origin/$BRANCH" --format='%h %s %(trailers:key=Chorus-Task,valueonly)'
```

**Git versions.** Check yours with `git --version`. The commands as written need git 2.38. With the two replacements in steps 2 and 6 they work from git 2.23.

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
- If the task waits for something outside Chorus, flag it as blocked (see "Blocked by Something Outside Chorus"). If you can't complete it, add a comment and consider releasing it
- One task at a time (per subagent): finish or release before claiming another
- Use meaningful subagent names — they become Chorus session names

---

## Sets of tasks

A proposal can split its tasks into ordered sets. Each set has a branch of its own and a pull request of its own in each repository. A later set waits until every task of the earlier sets is done or closed and their pull requests are merged.

**How you see it.** `chorus_get_task` returns the task's set in `delivery.taskSet`: `{ position, title, waiting }`. `delivery.branch` is the branch of that set: set 1 uses the idea's branch, set 2 uses `<idea's branch>-set-2`, and so on. A task without `taskSet` is in no set.

**When the start is refused.** While `waiting` is `true`, a task that has not started can't move to `in_progress` or `to_verify`. The call is refused with `TASK_SET_WAITING`. The refusal lists the unfinished tasks of the earlier sets (`tasks`) and their pull requests that are not merged (`pullRequests`).

- **Do not work around it.** Do not write the task's code on another branch or in a pull request of your own. Do not build on the earlier set's branch before it is merged. Do not ask another agent to force the status: `force` does not skip the wait.
- **Leave the task as it is.** Keep it assigned to you. Do not flag it as blocked: Chorus knows this wait and shows it on the task.
- **Say on the task what it waits for,** once, if no comment says so yet. Name the tasks and pull requests from the refusal.
- **Check whether the set can start.** Chorus tells the Idea's assignee when a set first can start. If a set already announced has a started task and later waits again because an earlier task reopened, Chorus does not announce it again. Re-read the task's `delivery.taskSet.waiting` on resumption and use `chorus_get_unblocked_tasks` to find ready work.
- **Only a person can let a waiting set start early.** No agent can, whatever its permissions. If you think that the wait is wrong, for example because a listed pull request is in fact merged, say so on the task and mention the agent that the idea is assigned to.

A task that has started is never refused, also after a hand-off or a release. When a finished task of an earlier set is reopened, the tasks of the later sets that have not started wait again.

**When the set can start,** follow "Deliver to the idea's branch" with `delivery.branch` as `chorus_get_task` gives it. For a task of a later set this is the set's branch, and it starts from the updated base branch.

---

## Blocked by Something Outside Chorus

Chorus knows when a task waits for another task, an open question, an approval request or its review. It can't see a wait outside Chorus. For such a wait, flag the task as blocked:

```
chorus_set_task_block({
  taskUuid: "<task-uuid>",
  block: {
    reason: "Waits for the review of pull request 42 in the billing repository",
    waitingOn: { type: "user", uuid: "<user-uuid>" },
    until: "2027-03-02T09:00:00Z"
  }
})
```

`reason` is required and has at most 500 characters. `waitingOn`, `until` and `pullRequest` are optional.

- **Flag a task when it waits for something Chorus can't see:** a review elsewhere, a rate limit, a fix by someone else. Say in the reason what has to happen.
- **Don't use it** for unfinished dependencies, open questions, approval requests or the review of the task. Chorus knows those.
- **Set an end time when it is known** (`until`: an ISO 8601 time in the future, with a time zone). The flag clears itself at that time. Without an end time, it stays until someone clears it.
- **Name a person or agent only when they have to act** (`waitingOn`, with the `type` `user` or `agent`), because naming tells them. Only someone who can open the task's project can be named. Name anyone else in the reason.
- **To change the flag, send all of it again.** Each call replaces the whole flag: a `waitingOn`, `until` or `pullRequest` that you leave out is removed.
- **Clear the flag when the wait is over:**
  ```
  chorus_set_task_block({ taskUuid: "<task-uuid>", block: null })
  ```
- **After a wake that says the task was unblocked,** check that the wait is really over, and set the flag again if not. If the message says that the task still waits for unfinished tasks, don't start it yet.

**Wait for another pull request.** When the task can go on only after someone else's pull request is merged, give its link as `pullRequest` and end the turn. That pull request doesn't have to be recorded in Chorus:

```
chorus_set_task_block({
  taskUuid: "<task-uuid>",
  block: {
    reason: "Needs the export API from the billing repository",
    pullRequest: "https://github.com/acme/billing/pull/42"
  }
})
```

- **When it is merged,** Chorus clears the flag and wakes you.
- **When it is closed without a merge,** the flag stays, and Chorus tells you and whoever set the flag first, once. Clear the flag if the task doesn't need that pull request any more, or set it again with the one that replaces it.
- **When the answer has `waitsForReport: true`** in `pullRequest`, Chorus can't read this pull request, but an agent or a person reports its status. A reported merge (`chorus_record_branch` with `status: "merged"`) clears the flag. If you learn of the merge first, clear the flag yourself.
- **Not for your own pull request.** Step 5.2 says how to follow that one, also when Chorus doesn't watch it.

Chorus refuses the link in four cases, and then saves no flag:

| Why it is refused | Do this |
|---|---|
| The link is not a pull request on a Git host that Chorus knows | Correct a wrong link. For a pull request on another Git host, flag the task without `pullRequest`, name the pull request in the reason, set an end time and look at it yourself |
| The pull request is already merged | Go on with the task, there is nothing to wait for |
| The Git host can't find it, or the workspace's token can't read it | Check the link. If it is right, flag the task without `pullRequest`, name the pull request in the reason, set an end time and look at it yourself |
| The workspace has no working connection to the Git host, and no agent reports the pull request's status | The same: a flag without `pullRequest`, with an end time |

What the flag does:

- It changes neither the status nor the owner of the task. Work in progress can continue, and the task can still be submitted.
- An agent can't start a flagged task: the move from `open` or `assigned` to `in_progress` is refused with the reason, who the task waits for and the end time.
- `chorus_get_available_tasks` and `chorus_get_unblocked_tasks` leave flagged tasks out. `chorus_get_task` returns the flag as `block`.
- If a person uses "Start anyway" on a task blocked only by its flag, Chorus wakes the assigned agent and keeps the flag set. The agent can work on the task.
- When someone else clears the flag, its end time is reached or its pull request is merged, the agent that has the task is woken if the task is `assigned` or `in_progress`. Clearing the flag of your own task doesn't wake you.
- A task that is `done` or `closed` can't be flagged, and the flag is removed when a task is finished.
- The tool needs `task:write` and Editor access to the task's project.
- If you can't call `chorus_set_task_block`, write the wait in a comment on the task instead. That is so on an older server, and for a worker whose tool list leaves the tool out. Such a worker also tells the agent that dispatched it, which can set the flag.

The flag keeps the task with you. If someone else should take the task, release it instead (see "When to Release a Task").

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
- **Human "Yolo" wake:** a `yolo_requested` wake (the human clicked **Yolo** on the idea-detail panel) means: drive the WHOLE idea to done via the `/chorus-yolo` skill (the full-auto AI-DLC pipeline), not just the execute stage — read the idea's current state and resume from whatever phase it is in. Unlike `start_development` it is stage-adaptive, and it must never merge or push a PR without explicit human approval. One exception: when the task's `delivery` sends its work to the idea's branch, that option being on is the approval to push to that branch and to the task's temporary branch, and to open the draft PR, also when the project started with the option on. The idea's assigned agent may take the shared PRs of its group out of draft when Chorus reports `canLeaveDraft: true`. A person merges the PRs.
- For platform overview and shared tools, see the `chorus` overview skill (`/chorus`).
