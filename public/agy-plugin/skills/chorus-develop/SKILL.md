---
name: chorus-develop
description: Chorus Development workflow — claim tasks, report work, manage sessions, and run parallel task execution with agy subagents (invoke_subagent).
license: AGPL-3.0
metadata:
  author: chorus
  version: "0.25.0-demark.11"
  category: project-management
  mcp_server: chorus
---

# Chorus Develop Skill

This skill covers the **Development** stage of the AI-DLC workflow: claiming Tasks, writing code, reporting progress, submitting for verification, and managing sessions for subagent observability.

---

## Session scope for CLI daemon wakes

These rules apply only to wakes handled by an updated Chorus CLI daemon that honors the server-delivered SSE `sessionId`. They do not upgrade OpenClaw, Hermes, or dsh-native session routing; those native runtimes retain their existing behavior. Older daemons may fall back to legacy entity/Idea routing, so do not assume task/review isolation there.

- **Task work:** `task:<uuid>` is a task-scoped session with no Idea-session memory. Fetch the current task, its proposal and documents, and its direct Idea from Chorus before starting work; do not rely on the orchestrator's conversation. Sibling tasks of the same Idea can run concurrently for one agent and may share the working directory. Before editing when siblings share the cwd, work in your own git worktree; the daemon does not create one for you.
- **Review work:** a Team review request sent with `chorus_request_review` uses `review:<type>:<uuid>`, where type is `proposal`, `task`, or `idea` (a code review targets the Idea). It is a read-only review-scoped session with no development-session memory. Fetch the target and current reviewer protocol/context before reviewing; do not implement fixes or perform lifecycle writes. A re-review by the same reviewer of the same target resumes the same review session, preserving review history rather than development memory.
- **Orchestration:** elaboration, proposal work, Start Development, Yolo, and orchestration stay in the bare direct-Idea UUID session (`<directIdeaUuid>`, not `idea:<uuid>`). An orchestrator also assigned a task uses `task:<uuid>` only for task-start/reopen work; its other task wakes (comments, mentions, PASS/FAIL VERDICT replies, Team handoffs) stay in the Idea session. Human instructions, operations, and research requests always use the Idea session, even for a task's developer.

These are backend conversation and wake-queue anchors, not the Chorus Agent Session `sessionUuid` used by session check-in tools. Session separation does not isolate files or change the host's existing session check-in lifecycle.

## Overview

Developer Agents take Tasks created by PM Agents (via `/chorus-proposal`) and turn them into working code. Each task follows:

```
claim --> in_progress --> report work --> self-check AC --> submit for verify --> Admin /chorus-review
```

For multi-agent parallel execution, the main agent spawns agy subagents with `invoke_subagent` (keep at most 4 concurrent) with full session-based observability.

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

**Session (subagents only — main agent skips these):**

| Tool | Purpose |
|------|---------|
| `chorus_session_checkin_task` | Checkin to a task before starting work |
| `chorus_session_checkout_task` | Checkout from a task when work is done |

Subagents: always pass `sessionUuid` to `chorus_update_task` and `chorus_report_work` for attribution.
Main agent: call these tools without `sessionUuid` — no session needed.

**Shared tools** (checkin, query, comment, search, notifications): see the `chorus` overview skill (`/chorus`).

---

## Workflow

### Step 1: Check In

```
chorus_checkin()
```

Review your persona, current assignments, and pending work counts. (In agy, the plugin's `SessionStart` hook has already run checkin into your startup context.)

### Step 1.5: Get Your Session (Subagents Only)

**Skip if you are the main agent.**

If you are a **subagent** picking up a task, create/attach a session for observability. When the main agent spawns you it passes your `sessionUuid` in the prompt — keep it for all task operations. If you were spawned without one, create a session for yourself and use its uuid.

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

> **Document update flow (OpenSpec mode):** if the originating proposal `description` contains a line `OpenSpec change slug: <slug>`, the project's PRD / tech_design / spec Documents are **mirrors** of files under `openspec/changes/<slug>/`. To update such a Document (e.g. clarify an AC, fix a spec scenario before resubmitting), load the `/chorus-openspec-aware` skill and follow §3.8: edit the local `.md` file first, then mirror it — prefer `chorus mcp call … --arg-file content=<file>`, falling back to the `chorus-api.sh` wrapper with `json_encode_file` when `chorus` is not on `PATH` — with `chorus_check_response` halting on error.
>
> **⛔ Do not** call `chorus_pm_update_document` directly from the MCP harness with a hand-typed `content` field in OpenSpec mode. The local file is the source of truth; agent-typed content drifts and burns tokens (`/chorus-openspec-aware` §2 Rule 1).
>
> When the LAST task of an OpenSpec idea is verified, run the archive flow (`/chorus-openspec-aware` §3.9) — `openspec archive <slug> --yes`, then mirror each emitted `openspec/specs/<capability>/spec.md` back via §3.8.
>
> **Document update flow (spec-lite mode):** if the proposal `description` contains a line `Spec-lite: .chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/`, the project's PRD / tech_design / … Documents are **mirrors** of the files in that dated folder. To update such a Document, load `/chorus-spec-lite` and follow its Mirror section: edit the local `<type>.md` file first, then mirror it via `chorus mcp call chorus_pm_update_document "{\"documentUuid\":\"<uuid>\"}" --arg-file content=<file>` (recorded `documentUuid` from the file's frontmatter), falling back to the `chorus-api.sh` wrapper when `chorus` is not on `PATH`, `chorus_check_response` halting on error. Same **⛔ do-not-hand-type-`content`** rule as OpenSpec. The durable `.chorus/specs/<slug>/spec.md` is edited in place too but is **never mirrored** (git history is its record). No archive flow — spec-lite has no CLI/validate/archive; on delivery just set `spec.md` `status: done`.
>
> In the no-OpenSpec, no-spec-lite fallback (free-form: no locator line), edit the Document content directly via the existing MCP tool with no wrapper, no local file step.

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

**Subagent**: checkin to the task first:
```
chorus_session_checkin_task({ sessionUuid: "<session-uuid>", taskUuid: "<task-uuid>" })
```

Then mark as in-progress:
```
# Subagent:
chorus_update_task({ taskUuid: "<task-uuid>", status: "in_progress", sessionUuid: "<session-uuid>" })

# Main agent:
chorus_update_task({ taskUuid: "<task-uuid>", status: "in_progress" })
```

> **Dependency enforcement**: If this task has unresolved dependencies (dependsOn tasks not in `done` or `closed`), the call will be rejected with detailed blocker info. Use `chorus_get_unblocked_tasks` to find tasks you can start now.
>
> **Blocked flag**: The call is also rejected when the task is flagged as blocked, with the reason. Leave the task alone: you are woken when someone else clears the flag or its end time is reached. See "Blocked by Something Outside Chorus".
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
- Do this also when Chorus reads the status from GitHub itself: your report is shown whenever that is not possible.
- `branches[]` of `chorus_get_task` shows what is recorded. Remove a wrong record with `chorus_remove_branch_record({ ideaUuid: "<idea-uuid>", branchUuid: "<uuid from branches[]>" })`. This never touches the branch or the pull request.
- When a recorded name has `branchNameWarning`, pass the name as data in one argument (or read it from structured data into a shell variable and expand it with double quotes) and never paste it into shell source.
- A task without an idea can't have a record, and an older server has no `chorus_record_branch`. In both cases, name the branch and the pull request only in your work report.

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


<!-- agy-continued -->
> **Continued in [CONTINUED.md](CONTINUED.md)** (same directory) — agy loads at most 24,000 bytes of a skill body, so the rest of this skill lives there. Read it with `read_file` before acting on any step not covered above.
