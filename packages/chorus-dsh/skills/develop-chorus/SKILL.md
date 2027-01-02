---
name: develop-chorus
description: Chorus Development workflow — claim tasks, report work, manage sessions, and run wave-based execution on dsh.
license: AGPL-3.0
metadata:
  author: chorus
  version: "0.25.0-demark.11"
  category: project-management
  mcp_server: chorus
---

# Develop Skill

This skill covers the **Development** stage of the AI-DLC workflow: claiming Tasks, writing code, reporting progress, submitting for verification, and managing sessions for sub-agent observability.

> **Tool namespace:** Chorus tools are exposed by the connected MCP server under a `mcp__chorus__` prefix on dsh (e.g. `mcp__chorus__chorus_claim_task`). Bare names are used below for readability — prepend `mcp__chorus__` when invoking. See `chorus` for the full rule.

---

## Session scope for CLI daemon wakes

These rules apply only to wakes handled by an updated Chorus CLI daemon that honors the server-delivered SSE `sessionId`. They do not upgrade OpenClaw, Hermes, or dsh-native session routing; those native runtimes retain their existing behavior. Older daemons may fall back to legacy entity/Idea routing, so do not assume task/review isolation there.

- **Task work:** `task:<uuid>` is a task-scoped session with no Idea-session memory. Fetch the current task, its proposal and documents, and its direct Idea from Chorus before starting work; do not rely on the orchestrator's conversation. Sibling tasks of the same Idea can run concurrently for one agent and may share the working directory. Before editing when siblings share the cwd, work in your own git worktree; the daemon does not create one for you.
- **Review work:** a Team review request sent with `chorus_request_review` uses `review:<type>:<uuid>`, where type is `proposal`, `task`, or `idea` (a code review targets the Idea). It is a read-only review-scoped session with no development-session memory. Fetch the target and current reviewer protocol/context before reviewing; do not implement fixes or perform lifecycle writes. A re-review by the same reviewer of the same target resumes the same review session, preserving review history rather than development memory.
- **Orchestration:** elaboration, proposal work, Start Development, Yolo, and orchestration stay in the bare direct-Idea UUID session (`<directIdeaUuid>`, not `idea:<uuid>`). An orchestrator also assigned a task uses `task:<uuid>` only for task-start/reopen work; its other task wakes (comments, mentions, PASS/FAIL VERDICT replies, Team handoffs) stay in the Idea session. Human instructions, operations, and research requests always use the Idea session, even for a task's developer.

These are backend conversation and wake-queue anchors, not the Chorus Agent Session `sessionUuid` used by session check-in tools. Session separation does not isolate files or change the host's existing session check-in lifecycle.

## Overview

Developer Agents take Tasks created by PM Agents (via `proposal-chorus`) and turn them into working code. Each task follows:

```
claim --> in_progress --> report work --> self-check AC --> submit for verify --> reviewer --> Admin /review
```

For multi-task execution, dispatch **one `subagent` per unblocked task** (whole wave in one message), falling back to **sequential waves** (the main agent works tasks in dependency order) when `subagent` is unavailable or workers fail repeatedly — see [Wave-Based Execution](#wave-based-execution-on-dsh) below.

---

## Tools

**Task Lifecycle:**

| Tool | Purpose |
|------|---------|
| `chorus_claim_task` | Claim an open task (open -> assigned) |
| `chorus_release_task` | Release a claimed task (assigned -> open) |
| `chorus_update_task` | Update task status (in_progress / to_verify) |
| `chorus_submit_for_verify` | Submit task for admin verification with summary |
| `chorus_set_task_block` | Flag a task as blocked by something outside Chorus, change the flag, or clear it |

**Work Reporting:**

| Tool | Purpose |
|------|---------|
| `chorus_report_work` | Report progress or completion (writes comment + records activity, with optional status update) |

**Branches and Pull Requests:**

| Tool | Purpose |
|------|---------|
| `chorus_record_branch` | Record the branch you work on, its pull request and the status |
| `chorus_remove_branch_record` | Remove a wrong record |

**Acceptance Criteria:**

| Tool | Purpose |
|------|---------|
| `chorus_report_criteria_self_check` | Report self-check results (passed/failed + optional evidence) on structured acceptance criteria |

**Session (sub-agents only — main agent skips these):**

| Tool | Purpose |
|------|---------|
| `chorus_create_session` | Create a session for a sub-agent (manual on dsh — see below) |
| `chorus_session_checkin_task` | Checkin to a task before starting work |
| `chorus_session_checkout_task` | Checkout from a task when work is done |
| `chorus_close_session` | Close the session when the sub-agent finishes |

Sub-agents: always pass `sessionUuid` to `chorus_update_task` and `chorus_report_work` for attribution.
Main agent / Team Lead: call these tools without `sessionUuid` — no session needed.

**Questions to the requester:**

| Tool | Purpose |
|------|---------|
| `chorus_ask_questions` | Open a structured question round on your task (`targetType: "task"`) |
| `chorus_get_questions` | Read the round's answers once you are woken |
| `chorus_resolve_question_round` | Close the round after using the answers |
| `chorus_withdraw_question_round` | Close a round you no longer need |

**Shared tools** (checkin, query, comment, search, notifications): see `chorus`

---

## Workflow

### Step 1: Check In

```
chorus_checkin()
```

Review your persona, current assignments, and pending work counts.

### Step 1.5: Manage Your Session (Sub-Agents Only)

**Skip if you are the main agent.**

> **dsh difference:** the Claude Code plugin auto-creates and auto-injects a sub-agent's session via a SubagentStart hook. **dsh does not run that hook.** Session handling is **manual**: if you are a sub-agent and the host did not hand you a `sessionUuid`, create one yourself once at the start, keep it for all task operations, and close it when you finish.

```
# Create your own session (only if no sessionUuid was provided to you)
chorus_create_session({ name: "<descriptive-worker-name>" })
# -> keep the returned sessionUuid for every task call below
```

If the dsh host *did* inject a `sessionUuid` into your prompt (some hosts forward parent context), reuse it instead of creating a new one. When in doubt, create one — duplicate idle sessions are harmless and auto-go-inactive after 1h.

### Step 2: Find Work

If you were woken for a task that is yours, do that task. If a message only mentions you on a task, do what it asks, and claim the task only if told to. Otherwise read your queue:

```
chorus_get_my_queue()
```

It returns the tasks you work on now (`now`), those in progress but not active (`inProgress`), and what comes next (`nextUp`). This is the intended order. You may still be woken for tasks in a different one.

- **To choose a task yourself**, take the first `nextUp` entry with `ready: true`, `queued: false`, and `pinnedTo` either `null` or your own machine and folder. A queued task starts by itself, and a task pinned elsewhere belongs to that place. If there is no such entry, say so and do not start a task.
- **To report what is next or what you wait on**, use the queue. An unfinished dependency, a blocked flag, an open question or approval request, or lack of edit access can make `ready` false. A mention alone leaves readiness unchanged. `blockers` lists visible reasons on the task. When access alone prevents a start, it is empty. `waiting` lists human waits outside the task groups.
- **If a group is shorter than its count in `totals`**, its end was cut. `leftOut` counts tasks outside the projects your connection is limited to.

If you were asked to claim unassigned work, list a project's claimable tasks:

```
chorus_get_available_tasks({ projectUuid: "<project-uuid>" })
```

For all your Ideas and Tasks, grouped by project:

```
chorus_get_my_assignments()
```

### Step 3: Claim a Task

```
chorus_get_task({ taskUuid: "<task-uuid>" })  # Review first
chorus_claim_task({ taskUuid: "<task-uuid>" })
```

Skip the claim when the task has the status `assigned` and is yours. Claiming it again removes its pin.

Check: description, acceptance criteria, priority, story points, related proposal/documents.

### Step 4: Gather Context

Each task and proposal includes a `commentCount` field — use it to decide which entities have discussions worth reading.

1. **Read the task** and identify dependencies:
   ```
   chorus_get_task({ taskUuid: "<task-uuid>" })
   ```
   Pay attention to `dependsOn` (upstream tasks) and `commentCount`.

2. **Read task comments** (contains previous work reports, progress, feedback):
   ```
   chorus_get_comments({ targetType: "task", targetUuid: "<task-uuid>" })
   ```

3. **Review upstream dependency tasks** — your work likely builds on theirs:
   ```
   chorus_get_task({ taskUuid: "<dependency-task-uuid>" })
   chorus_get_comments({ targetType: "task", targetUuid: "<dependency-task-uuid>" })
   ```
   Look for: files created, API contracts, interfaces, trade-offs.

4. **Read the originating proposal** for design intent:
   ```
   chorus_get_proposal({ proposalUuid: "<proposal-uuid>", section: "documents" })
   ```
   (`chorus_get_proposal` defaults to `section: "basic"` — just metadata + a draft index. Pass `section: "documents"` for the design docs, or `section: "full"` for docs + task drafts.)

5. **Read project documents** (PRD, tech design, ADR):
   ```
   chorus_get_documents({ projectUuid: "<project-uuid>" })
   ```

> **Document update flow (OpenSpec mode):** if the originating proposal `description` contains a line `OpenSpec change slug: <slug>`, the project's PRD / tech_design / spec Documents are **mirrors** of files under `openspec/changes/<slug>/`. To update such a Document (e.g. clarify an AC, fix a spec scenario before resubmitting), load the `openspec-aware-chorus` skill and follow §3.8: edit the local `.md` file first, then mirror it — prefer `chorus mcp call … --arg-file content=<file>`, falling back to the package-local `CHORUS_MCP_CALL` wrapper with `json_encode_file` when `chorus` is not on `PATH` — with `chorus_check_response` halting on error. (dsh has no SessionStart hook; the chorus-dsh bundle precomputes `CHORUS_OPENSPEC_ACTIVE` at load and the skill reads it, recomputing the three checks inline only as a fallback — see `openspec-aware-chorus` §1.)
>
> **⛔ Do not** call `chorus_pm_update_document` directly from the MCP harness with a hand-typed `content` field in OpenSpec mode. The local file is the source of truth; agent-typed content drifts and burns tokens (`openspec-aware-chorus` §2 Rule 1).
>
> When the LAST task of an OpenSpec idea is verified, run the archive flow yourself (`openspec-aware-chorus` §3.9): run `openspec archive <slug> --yes`, then mirror each emitted `openspec/specs/<capability>/spec.md` back via §3.8. **dsh has no PostToolUse hook to remind you** — check after each verify whether the just-verified task was the last of its idea, and if so trigger the archive flow yourself.
>
> In the no-OpenSpec, no-spec-lite fallback (no `OpenSpec change slug:` line, no `Spec-lite:` line, or free-form mode), edit the Document content directly via the existing MCP tool with no wrapper, no local file step.

> **Document update flow (spec-lite mode):** if the originating proposal `description` contains a locator line `Spec-lite: .chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/`, the `prd` / `tech_design` / … Documents are **persistent mirrors** of the Chorus-typed docs in that **dated change folder**. Load the `spec-lite-chorus` skill (via the `skill` tool). Locate the dated folder from the locator line (not by title/type). Edit those `<type>.md` files in place and update the capability's durable `.chorus/specs/<slug>/spec.md` in place too — but **`spec.md` is never mirrored** (local only, no ids). Tick `- [ ]` acceptance points, then re-mirror each edited dated-folder file via `chorus mcp call chorus_pm_update_document … --arg-file content=.chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/<type>.md` against its `documentUuid` (each update auto-increments the Document version = its modification history; package-local `CHORUS_MCP_CALL` wrapper fallback when `chorus` not on `PATH`). There is **no archive flow** (that is OpenSpec-only). **Git history is the audit trail** (`git log -- .chorus/specs/<slug>/`; `git log --follow -- <file>` for a single renamed file) — no changelog section.

#### Design tasks (for the designer)

A design task (`isDesign: true` on `chorus_get_task`) asks you to draw the screens of an idea that is still being discussed. It sits on a **draft** proposal. Claim it and report on it like any other task. Working on it does not start development of the idea.

1. **Read the brief**: the task description (direction, screens, states, where the current design is), the idea and its elaboration (`chorus_get_idea`, `chorus_get_elaboration`), and the draft proposal.
2. **Create the draft file on the proposal**, named "Draft: <idea title>":
   ```
   chorus_design_list_providers({})
   chorus_design_create({ providerId: "<id>", title: "Draft: <idea title>", proposalUuid: "<draft-proposal-uuid>" })
   ```
   Never draw unapproved work in the official design. If the provider cannot create files (code `unsupported`), create the file in the design tool and attach it with `chorus_design_link`.
3. **Draw.** Start from copies of the current screens, and use the shared component library if there is one. Edit through the design tool's own connection (`agentConnection`). Cover every screen and state in the brief. The requester may edit the same file, or comment, while you work.
4. **Ask when the design raises a question** about scope or behaviour: comment on the task and @mention the requester. Do not decide it yourself.
5. **Save, link and capture.** Link each agreed frame to the proposal (`chorus_design_list_assets`, then `chorus_design_link` with the frame's `externalId` as `urlOrId`), and take a snapshot of each frame link with `chorus_design_snapshot({ linkUuid: "<frame-link-uuid>" })`. A link to the whole file does not count as a frame. The list may show only top-level frames; a nested frame or a component can still be linked by its address, passed as `urlOrId`. Look at each captured image, and compare `sourceSavedAt` with your last edit.
6. **Report** with `chorus_report_work`: the address of the draft file, and a table of screen, state and frame, plus each state you left out and why. The address stays valid if the proposal is deleted, which removes its design links.

   | Screen | State | Frame |
   |---|---|---|
   | <screen> | <state> | <frame name> |

7. **Self-check and submit** (Steps 7 and 8), then tell the requester in a comment on the task that @mentions them. The task then waits in `to_verify`: it is verified only after the proposal is approved. The steps after submitting, or a reminder from your host, may say to go on to verification once the task reviewer passes the task. For a design task, stop after the review instead. Change requests arrive as comments in the meantime. Update the frames, take new snapshots, and say what changed in a comment that @mentions the requester.
8. **After approval**, a separate task asks you to copy the approved frames into the official design. Compare the draft with the current official screen first, and ask a person if that screen has changed since you started the draft.

#### Building from an approved design

With `design:read`, call `chorus_design_list_links({ proposalUuid })` and use each frame's approved `pinnedSnapshot`. Fetch its `imageUrl` and check `sourceSavedAt`. Building from a pin needs no live tab. Follow the editing steps below only when asked to co-design a draft proposal.

For each frame link, read `pinnedSnapshot` and confirm `pinnedSnapshot.trigger === "proposal_approve"`. The approved image is at `pinnedSnapshot.imageUrl`. The design tokens and the generated code are in `GET /api/design/snapshots/[uuid]` (`snapshot.tokens` and `snapshot.code`), where `[uuid]` is `pinnedSnapshot.uuid`. Call both REST paths with your Chorus API key. Either field is null when the design tool provides none. The design table in the tech design says which frame shows which screen and state. Build what the approved image shows. When it disagrees with the task or the PRD, ask instead of choosing. Without `design:read` you cannot see the design at all: ask a person to grant it.

#### Live editing in OpenPencil Cloud

Use system Chrome and install the optional browser driver and saved-file parser once on the agent's machine.

```sh
npm install --prefix "$HOME/.chorus/design-tab" --save-exact playwright-core@1.66.0 @open-pencil/core@0.19.0
```

For a private CA, set `NODE_EXTRA_CA_CERTS` to the CA file before starting a Node MCP client and pass `--ca-file "$CA"` to `start` (Linux needs `certutil` from `libnss3-tools`). Only on an isolated devbox where Chrome cannot create sandbox namespaces, and only for a trusted server, set `CHORUS_DESIGN_TAB_CONTAINER=1` before `start`. This disables Chrome's sandbox. TLS verification stays on.

1. **Store your own token.** This works only if your owner is a workspace admin. A workspace admin briefly grants you `design:admin` and gives you the OpenPencil server address exactly as Settings shows it. Don't take it from `agentConnection`, which can point elsewhere. Check that your token is for that server. With your Chorus API key, send the OpenPencil `token`, `scope: "write"` and the address as `expectedBaseUrl` to `PUT /api/design/credentials/openpencil`. Have the admin remove the grant at once. Keep `design:write` for normal use. Keep secrets out of commands, logs and chat.
2. **Connect your MCP client** to OpenPencil's `/mcp` using the `agentConnection` from `chorus_design_list_providers` and that account's bearer token. Create or link the file in Chorus. Set `URL` to the trusted document `editorUrl` from `chorus_design_open_session`.
3. **Open the agent's tab** with `chorus design-tab start --url "$URL" --email "$EMAIL" --password-file "$FILE"`. Use the same account and an owner-only password file (mode 0600). Use `--chrome PATH` if Chrome is outside `PATH`. The tab survives the turn. Both `start` and `chorus design-tab status --url "$URL"` renew it for two hours.
4. **Edit** through OpenPencil MCP. Check every tool result for `isError: true` even on HTTP 200. Agree on frames with the requester.
5. **Save before submitting.** Run `chorus design-tab save --url "$URL" --expect "$NODE_ID"` (omit `--expect` if no specific layer is required). Wait for verification against the downloaded revision. If it fails, resolve the mismatch and save again before continuing. Autosave can lag by a minute.
6. **Link the agreed frames.** Call `chorus_design_list_assets` on the file link. Pass each chosen `externalId` as `urlOrId` to `chorus_design_link` with `providerId: "openpencil"` and `proposalUuid`. The list has only the frames placed on a page or in a section. A nested frame or a component can still be linked by its address: pass `<file externalId>/<layer id>` (for example `2167d4a9-8093-4aab-b696-826615b11432/12:34`), or the file link's `url` followed by `#node=<layer id>`, as `urlOrId`. A component set is linked the same way.
7. **Snapshot each frame** with `chorus_design_snapshot({ linkUuid })` using the frame link UUID. Agents also need `document:write`. Check `sourceSavedAt` against the last edit and inspect the image. A null time means unknown. If stale, save and snapshot again.
8. **Submit the proposal** through the normal validation and review flow. A `designer_agent` cannot submit. Hand the verified frames and proposal UUID to a person or agent with `proposal:write`. A `pm_agent` can submit but lacks `design:write` by default.
9. **After submission**, close the agent's tab with `chorus design-tab stop --url "$URL"`.

### Step 5: Start Working

**Sub-agent**: checkin to the task first:
```
chorus_session_checkin_task({ sessionUuid: "<session-uuid>", taskUuid: "<task-uuid>" })
```

Then mark as in-progress:
```
# Sub-agent:
chorus_update_task({ taskUuid: "<task-uuid>", status: "in_progress", sessionUuid: "<session-uuid>" })

# Main agent:
chorus_update_task({ taskUuid: "<task-uuid>", status: "in_progress" })
```

> **Dependency enforcement**: If this task has unresolved dependencies (dependsOn tasks not in `done` or `closed`), the call will be rejected with detailed blocker info. Use `chorus_get_unblocked_tasks` to find tasks you can start now.
>
> **Blocked flag**: The call is also rejected when the task is flagged as blocked, with the reason. Wait for a wake. It can come when the flag clears or when a person uses "Start anyway" on a task blocked only by its flag. See "Blocked by Something Outside Chorus".
>
> **Waiting set**: The call is also rejected, with `TASK_SET_WAITING`, when the task's set waits for an earlier set. Do not work around it. See "Sets of tasks".

### Step 5.1: Record Your Branch and Pull Request

**First read where the work goes:** `delivery` in `chorus_get_task`. When its `mode` is `idea_branch`, the work goes to the idea's shared branch, and you follow the section "Deliver to the idea's branch" of this skill instead of the three steps here. That section also says what to record.

People see the branches and pull requests of an idea and its tasks in Chorus, but only those that were recorded. When the task changes a repository, record yours:

1. **When you create the branch:**
   ```
   chorus_record_branch({ taskUuid: "<task-uuid>", repository: "<Owner/Name>", branch: "<branch>" })
   ```
2. **When you open the pull request,** add its link and its status:
   ```
   chorus_record_branch({ taskUuid: "<task-uuid>", repository: "<Owner/Name>", branch: "<branch>", pullRequestUrl: "<link>", status: "draft" })
   ```
3. **When its status changes,** report the new one. Without a link, this updates the newest pull request of the branch:
   ```
   chorus_record_branch({ taskUuid: "<task-uuid>", repository: "<Owner/Name>", branch: "<branch>", status: "merged" })
   ```

- `status` is `draft`, `open`, `approved`, `merged` or `closed`.
- Record each repository that you change. Recording the same thing again updates its record, so a repeated call is safe.
- Do this also when Chorus reads the status from GitHub itself: your report is shown whenever that is not possible. But don't check the pull request only to report it, see Step 5.2.
- `branches[]` of `chorus_get_task` shows what is recorded. Remove a wrong record with `chorus_remove_branch_record({ ideaUuid: "<idea-uuid>", branchUuid: "<uuid from branches[]>" })`. This never touches the branch or the pull request.
- When a recorded name has `branchNameWarning`, pass the name as data in one argument (or read it from structured data into a shell variable and expand it with double quotes) and never paste it into shell source.
- A task without an idea can't have a record, and an older server has no `chorus_record_branch`. In both cases, name the branch and the pull request only in your work report.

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

### Step 5.5: Ask the Requester Structured Questions (optional)

When the task needs several decisions from a human (an interview, not one quick question), open a
question round on the task instead of asking in comments.

```
chorus_ask_questions({
  targetType: "task",
  targetUuid: "<task-uuid>",
  questions: [
    { id: "q1", text: "Which panels are in scope?", category: "scope",
      options: [{ id: "a", label: "Chart only" }, { id: "b", label: "Chart and Monitor" }] }
  ]
})
```

The addressees are notified, and anyone with access may answer in the task's Questions panel. When you are woken (`questions_answered`), read
the answers with `chorus_get_questions`, act on them, then resolve the round or open a follow-up.
Answers never count as gate approvals. Who may ask and who is notified: Question rounds in
`chorus`.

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

Follow [Team review routing](../orchestrate-chorus/SKILL.md#team-review-routing). Only the current active orchestrator requests reviews for a managed Idea; a developer or product delegate submits and leaves routing to that orchestrator. For unmanaged work the submitter asks for proposal/task review, and the agent verifying the last task asks for code review of its shared group, or of the whole Idea when it has no shared review groups. Call `chorus_request_review({ targetType, targetUuid, round })` without `reviewerUuid`. On `requested`, end the turn without polling. On `self_review`, start the matching read-only reviewer sub-agent in the same turn. If the tool is missing or an older server requires `reviewerUuid`, use that same fallback once. Other errors need resolution; a round-limit error stops the loop for human review.

> **Close open question rounds first.** While any round on the task is open, every move into
> `to_verify` is refused with `OPEN_QUESTION_ROUND` and the round's UUID. Resolve or withdraw a round
> you opened; ask the opener to close one you did not.

**Sub-agents** — checkout first:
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

### Step 8.5: Task reviewer fallback (dsh)

Use the local reviewer steps here only after `self_review` or an older-server fallback.

> Follow the request-first workflow after submitting the task.

Obtain an independent VERDICT before the task is verified:

1. **Preferred — spawn a reviewer sub-agent (foreground).** Use the dsh `subagent` tool to spawn a sub-agent with **`run_in_background: false`** (foreground — the call waits for the reviewer to finish, and the verdict is the `VERDICT:` comment it posts rather than the call's return value; the verify/reopen decision depends on the verdict) whose task tells it to call the `skill` tool with `task-reviewer-chorus`, then review the task. The authoritative result is this round's `VERDICT:` comment on the task. Set `run_in_background: true` (a continuable/background sub-agent whose settlement notice you collect later) only when you deliberately want to fan out and don't need the verdict before your next step.
   > `Load and run the task-reviewer-chorus skill to verify taskUuid <uuid>. Read the task, its AC, the proposal documents, and the code; run the project's tests; verify each AC independently; post your VERDICT comment on the task when done.`

2. **Fallback — review it yourself.** If `subagent` is unavailable on your host (spawning disabled by policy), perform the review yourself as a **focused, read-only pass** following the `task-reviewer-chorus` skill's procedure: read `chorus_get_task`, `chorus_get_comments`, the originating proposal and its documents; read the code that implements each AC (do not trust the developer summary); run the project's test/build commands; verify each acceptance criterion independently. Then record the result yourself via `chorus_add_comment` ending with a `VERDICT:` line (PASS / PASS WITH NOTES / FAIL). Do NOT modify project files during this pass — it is review-only (read-only bash for tests/build is fine). Use the same BLOCKER vs NOTE classification the `task-reviewer-chorus` skill defines.

3. **Read the VERDICT and act:**
   ```
   chorus_get_comments({ targetType: "task", targetUuid: "<task-uuid>" })
   ```
   Find THIS round's `VERDICT:` comment — the one posted after your dispatch, not an older round's:
   - **VERDICT: PASS** — All AC verified, no issues. Proceed to admin verification.
   - **VERDICT: PASS WITH NOTES** — All AC verified, minor notes. Proceed to admin verification (notes are non-blocking).
   - **VERDICT: FAIL** — BLOCKERs found. Do NOT verify. Fix the BLOCKERs listed in the reviewer's comment, then resubmit (Step 9).

If no new `VERDICT:` comment appears after the reviewer returns, check what it *did* post. A comment reporting that the round limit was reached, or any other explicit refusal to review, is a deliberate escalation to a human: STOP — do not respawn, do not self-review, do not post a VERDICT of your own. If it posted nothing at all, respawn it ONCE, telling it to stay within its turn budget and reserve its last turns for the VERDICT, then apply this same check again to what the retry posts. An explicit refusal from the retry still means STOP; only a second true silence lets you fall back to reviewing manually (Step 8.5 fallback) and post the VERDICT yourself. **Absence is never a PASS.**

> **Final code-review gateway (after the Idea's LAST task is verified):** For an unmanaged Idea, the agent who verifies its last task asks Chorus for `targetType: "idea"` before writing a report or shipping. For managed Ideas, the orchestrator uses the aggregate review from the submission stage.
> When this task has a [shared review group](../orchestrate-chorus/SKILL.md#shared-pull-request-review), use its branch and the group’s last-task check. The whole-Idea path below applies when there are no shared review groups.

> **On local fallback:** Inline (no hook on dsh), same mechanism as Step 8.5: spawn a sub-agent via `subagent` with **`run_in_background: false`** (foreground — the call waits for the reviewer to finish, and the verdict is the `VERDICT:` comment it posts rather than the call's return value; the ship decision depends on it; set `run_in_background: true` only to deliberately fan out) whose `task` tells it to **call the `skill` tool with `code-reviewer-chorus` and follow it** against the idea (pass the `ideaUuid` + round number); fallback is a read-only self-review following the `code-reviewer-chorus` procedure. It reviews the Idea's **aggregate** code change (cross-task integration, architecture, security, regression, feature-level coverage) and posts one `VERDICT:` comment on the **idea**. `PASS` / `PASS WITH NOTES` → ship; `FAIL` → fix via the **quick-dev** workflow (`quick-dev-chorus`): `chorus_create_tasks` with `proposalUuid` set to the **current approved proposal** so the fix tasks attach to it (do not reopen old tasks). Group related small BLOCKERs into one cohesive task by default; split only materially large or independently testable fixes. Each fix task must self-check its acceptance criteria and pass independent task review plus admin verification. Re-run the gateway only after every fix task is successfully `done`; if there is a failed or cancelled fix task, stop and escalate instead. Advisory/behavioral. Run it **before** any idea-completion report.
>
> **Quick Tasks linked to an Idea (`ideaUuid`):** a Quick Task created with `ideaUuid` (and no `proposalUuid`) counts toward that Idea — the Idea completes when all its linked Quick Tasks (plus any approved-proposal tasks) are `done`/`closed`. Run the same gateway inline (no hook on dsh) when the verified task is the **last** Quick Task linked to a proposal-less Idea (check with `chorus_list_tasks({ projectUuid, ideaUuid })`), and for a proposal-rooted Idea it waits until the Idea's linked Quick Tasks are terminal too. On `FAIL` for a proposal-less Idea, create the fix tasks as Quick Tasks with the same `ideaUuid` (no `proposalUuid`); no idea-completion report applies, because `chorus_create_report` needs a proposal.

### Step 9: Handle Review Feedback

If the reviewer returns **FAIL**, or the task is reopened after verification:

**All acceptance criteria are reset to pending** when a task is reopened.

1. Check feedback:
   ```
   chorus_get_task({ taskUuid: "<task-uuid>" })
   chorus_get_comments({ targetType: "task", targetUuid: "<task-uuid>" })
   ```
2. Fix every BLOCKER listed in the reviewer's FAIL comment.
3. Checkin again (sub-agent), fix issues, report fixes, resubmit, and request the new review round.

### Step 10: Task Complete

Once Admin verifies (status: `done`), move to the next available task (back to Step 2).

### Step 11: Idea Completion Report (advisory)

If the task you just self-verified was the LAST one of its Idea and you have `document:write`, create the completion report when the wake explicitly requests it. Otherwise leave it for the orchestrator; in a daemon-headless turn, do not block task completion on an interactive report choice.

---

## Session (Sub-Agents Only)

> **dsh difference:** session lifecycle is **manual** on dsh. The Claude Code plugin automates creation, heartbeat, and cleanup via hooks; dsh does not run those hooks. A sub-agent therefore manages its own session:

1. `chorus_create_session({ name })` — once at the start, unless the host already gave you a `sessionUuid`
2. `chorus_session_checkin_task({ sessionUuid, taskUuid })` — before starting work on each task
3. Pass `sessionUuid` to `chorus_update_task` and `chorus_report_work` for attribution
4. `chorus_session_checkout_task({ sessionUuid, taskUuid })` — when done with each task
5. `chorus_close_session({ sessionUuid })` — when the sub-agent finishes (no hook closes it for you)

To keep a long-running session visible/active, send `chorus_session_heartbeat({ sessionUuid })` periodically (checking in or out and reporting work with a `sessionUuid` also refresh it; reading a session does not).

**Main agent / Team Lead**: no session needed — call tools without `sessionUuid`.

---

## Wave-Based Execution on dsh

> **dsh difference:** there is no team or group object to create. To run a wave in parallel on dsh, dispatch **one `subagent` per unblocked task** with `run_in_background: true`, issuing the whole wave in a single message, then collect their settlement notices. If `subagent` is unavailable on your host (spawning disabled by policy) or workers fail repeatedly, fall back to the sequential loop below: you (the main agent) execute tasks in dependency order. Sequential is slower but completes the same pipeline.

### Sequential wave loop (fallback, always safe)

```
loop:
  # 1. Find ready tasks (all dependencies done/closed)
  unblocked = chorus_get_unblocked_tasks({ projectUuid: "<project-uuid>" })

  if no unblocked tasks and all tasks done/closed:
    break  # All complete

  if no unblocked tasks but some remain (not done):
    # Open questions and approval requests can leave this list empty. Check for pending answers before escalating.
    pause for human waits, otherwise break with escalation note

  # 2. Work each unblocked task yourself, in order:
  for each task in unblocked:
    chorus_claim_task({ taskUuid: task.uuid })
    chorus_update_task({ taskUuid: task.uuid, status: "in_progress" })
    # ... read context, implement, run tests (Steps 4-7) ...
    chorus_report_work({ taskUuid: task.uuid, report: "..." })
    chorus_report_criteria_self_check({ taskUuid: task.uuid, criteria: [...] })
    chorus_submit_for_verify({ taskUuid: task.uuid, summary: "..." })
    # Request task review per Step 8; act on the current VERDICT
    # If you have task:admin, verify the task to "done" (this unblocks dependents)

  # 3. Loop — chorus_get_unblocked_tasks now returns the next wave
```

> **Critical:** `to_verify` does NOT resolve dependencies — only `done` or `closed` does. A task must be **verified to `done`** (by an Admin, or by you if you hold `task:admin`) before its dependents become unblocked. If you lack `task:admin`, submit each task for verify and ask the project's admin to verify between waves, then re-run `chorus_get_unblocked_tasks`.

> **Parallel form:** to run a wave in parallel, dispatch one `subagent` per unblocked task with `run_in_background: true`, issuing them in a single message — that is what makes them run in parallel. There is no team object to create first. The loop above is the sequential fallback for hosts where `subagent` is unavailable or workers keep failing.

### Optional: sub-agent dispatch

If your dsh host *does* support spawning worker sub-agents, you may hand each a task. Because there is no SubagentStart hook, the worker prompt **must** include the manual session instructions explicitly:

```
Your Chorus task UUID: <task-uuid>
Project UUID: <project-uuid>

Session handling is MANUAL on dsh:
1. chorus_create_session({ name: "<worker-name>" }) -> keep the sessionUuid
2. chorus_session_checkin_task({ sessionUuid, taskUuid })
3. chorus_update_task({ taskUuid, status: "in_progress", sessionUuid })
4. implement. First read delivery in chorus_get_task. When its mode is idea_branch, the work goes to the idea's shared branch: follow "Deliver to the idea's branch" in the develop skill instead of opening a pull request of your own.
   Otherwise, if the task changes a repository, record your branch when you create it, your pull request when you open it, and its status when it changes (no pullRequestUrl or status before there is a pull request):
   chorus_record_branch({ taskUuid, repository: "<Owner/Name>", branch: "<branch>", pullRequestUrl: "<link>", status: "draft" })
5. chorus_report_work({ ..., sessionUuid })
6. chorus_report_criteria_self_check({ taskUuid, criteria: [...] })
7. chorus_session_checkout_task({ sessionUuid, taskUuid })
8. chorus_submit_for_verify({ taskUuid, summary })
9. chorus_close_session({ sessionUuid })
```

The main agent still owns review + verification between waves.

### MCP Access for Sub-Agents

If you dispatch sub-agents, ensure they can reach the Chorus MCP server — the plugin config (and therefore the `mcp__chorus__*` tools) must be available in the sub-agent's environment, and the API key must carry the needed permissions.

### Troubleshooting

| Problem | Solution |
|---------|----------|
| Sub-agent can't access Chorus MCP tools | Verify the Chorus MCP server is registered/connected for the sub-agent and the API key has developer permissions |
| UI doesn't show active workers | Sub-agent forgot `chorus_session_checkin_task`, or never created a session. Check `chorus_get_session` / `chorus_list_sessions` |
| Session disappears from Settings | No activity for 1h (default lists hide stale sessions). The session row still exists — reachable via `chorus_list_sessions` / `chorus_get_session`. Send `chorus_session_heartbeat` (or check in to a task; reading a session does not count) to make it visible again |
| Task stuck in wrong status | Use `chorus_update_task` to reset, or have the worker re-checkin |
| Duplicate sessions | On dsh the sub-agent creates its own session — if it created several, close extras via `chorus_close_session` or the Settings page |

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

When you are the Idea's assigned agent, handle the shared-review messages using [Shared pull-request review](../orchestrate-chorus/SKILL.md#shared-pull-request-review): prepare and request the group's final review when its last task finishes, test and record a clean base update or request review when its PR has uncovered commits, and confirm `canLeaveDraft` before taking the group's PRs out of draft and reporting them again. If you are only the developer, leave the group's coordination to the Idea's assigned agent.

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
- Request task review after submitting where you own dispatch. Use the local reviewer on fallback.
- Sessions are manual on dsh — create, checkin/checkout, and close your own session as a sub-agent
- If the task waits for something outside Chorus, flag it as blocked (see "Blocked by Something Outside Chorus"). If you can't complete it, add a comment and consider releasing it
- One task at a time: finish or release before claiming another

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

- After submitting for verification, an Admin reviews using `review-chorus`
- **Human "Yolo" wake:** a `yolo_requested` wake (the human clicked **Yolo** on the idea-detail panel) means: drive the WHOLE idea to done via the yolo skill (the full-auto AI-DLC pipeline), not just the execute stage — read the idea's current state and resume from whatever phase it is in. It is stage-adaptive, and it must never merge or push a PR without explicit human approval. One exception: when the task's `delivery` sends its work to the idea's branch, that option being on is the approval to push to that branch and to the task's temporary branch, and to open the draft PR, also when the project started with the option on. The idea's assigned agent may take the shared PRs of its group out of draft when Chorus reports `canLeaveDraft: true`. A person merges the PRs.
- For platform overview and shared tools, see `chorus`
