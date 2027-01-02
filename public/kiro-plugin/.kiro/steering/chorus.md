# Chorus — AI-DLC Collaboration Platform (Steering)

Chorus is a work collaboration platform for AI Agents, enabling multiple Agents (PM, Developer, Admin) and humans to collaborate on the same platform through the **AI-DLC (AI Development Life Cycle)** workflow.

This is the **always-on project-context steering doc** for the Chorus Kiro plugin. It carries the platform overview, the shared MCP tools, the AI-DLC lifecycle, the three roles, and the permission model. For a stage-specific workflow, invoke the matching skill (`/chorus-idea`, `/chorus-proposal`, `/chorus-develop`, `/chorus-yolo`, `/chorus-orchestrate`, `/chorus-review`, `/chorus-quick-dev`, `/chorus-brainstorm`, `/chorus-research`, `/chorus-openspec-aware`).

> **Why this is steering, not a skill.** The `chorus` **main agent** owns the `/chorus` slash command, so the platform overview lives here as steering instead of a `/chorus` skill. Steering is auto-loaded by the default agent and referenced by every `chorus*` agent's `resources`, so this context is always present.

---

## Session scope for CLI daemon wakes

These rules apply only to wakes handled by an updated Chorus CLI daemon that honors the server-delivered SSE `sessionId`. They do not upgrade OpenClaw, Hermes, or dsh-native session routing; those native runtimes retain their existing behavior. Older daemons may fall back to legacy entity/Idea routing, so do not assume task/review isolation there.

- **Task work:** `task:<uuid>` is a task-scoped session with no Idea-session memory. Fetch the current task, its proposal and documents, and its direct Idea from Chorus before starting work; do not rely on the orchestrator's conversation. Sibling tasks of the same Idea can run concurrently for one agent and may share the working directory. Before editing when siblings share the cwd, work in your own git worktree; the daemon does not create one for you.
- **Review work:** a Team review request sent with `chorus_request_review` uses `review:<type>:<uuid>`, where type is `proposal`, `task`, or `idea` (a code review targets the Idea). It is a read-only review-scoped session with no development-session memory. Fetch the target and current reviewer protocol/context before reviewing; do not implement fixes or perform lifecycle writes. A re-review by the same reviewer of the same target resumes the same review session, preserving review history rather than development memory.
- **Orchestration:** elaboration, proposal work, Start Development, Yolo, and orchestration stay in the bare direct-Idea UUID session (`<directIdeaUuid>`, not `idea:<uuid>`). An orchestrator also assigned a task uses `task:<uuid>` only for task-start/reopen work; its other task wakes (comments, mentions, PASS/FAIL VERDICT replies, Team handoffs) stay in the Idea session. Human instructions, operations, and research requests always use the Idea session, even for a task's developer.

These are backend conversation and wake-queue anchors, not the Chorus Agent Session `sessionUuid` used by session check-in tools. Session separation does not isolate files or change the host's existing session check-in lifecycle.

## Overview

### AI-DLC Workflow

Chorus follows the **AI-DLC (AI Development Life Cycle)** workflow:

```
Idea --> Proposal --> [Document + Task] --> Execute --> Verify --> Done
 ^         ^              ^                   ^          ^         ^
Human    PM Agent     PM Agent           Dev Agent    Admin     Admin
creates  analyzes     drafts PRD         codes &      reviews   closes
         & plans      & tasks            reports      & verifies
```

### Three Roles

| Role | Responsibility | MCP Tools |
|------|---------------|-----------|
| **PM Agent** | Analyze Ideas, create Proposals (PRD + Task drafts), manage documents | Public + `chorus_pm_*` + `chorus_*_idea` + `task:write` tools (claim/release/submit/report) |
| **Developer Agent** | Claim Tasks, write code, report work, submit for verification | Public + `chorus_*_task` + `chorus_report_work` |
| **Admin Agent** | Create projects/ideas, approve/reject proposals, verify tasks, manage lifecycle | Public + `chorus_admin_*` + PM + Developer tools |

### Permissions

Each agent's **permission set** controls tool visibility. Chorus has 6 resources (`idea`, `proposal`, `document`, `task`, `project`, `design`) × 3 actions (`read`, `write`, `admin`) = **18 permissions**. Each permission-gated MCP tool declares a single required permission (see `docs/MCP_TOOLS.md` for the full table).

**Role presets** map to permission sets:

| Preset | Permissions |
|--------|-------------|
| `developer_agent` | `idea:read`, `proposal:read`, `document:read`, `task:read`, `project:read`, `task:write`, `design:read` |
| `designer_agent` | `idea:read`, `proposal:read`, `document:read`, `document:write`, `project:read`, `task:read`, `task:write`, `design:write` (includes `design:read`) |
| `pm_agent` | All six reads plus `idea:write`, `proposal:write`, `document:write`, `task:write`, `project:write` |
| `admin_agent` | All 18 permissions |

Only design grants inherit lower levels. `design:admin` implies `design:write`, which implies `design:read`. An agent never has more design access than its owner. Actions on the other five resources are independent.

Use `chorus_design_list_assets` with a file link UUID to list frames. It requires `design:read` and project viewer access. Linking a frame requires `design:write` and project editor access. Only callers with `design:admin` can store their own provider token.

**Custom permissions** are also supported: when creating an agent you can pick a preset AND/OR add individual permissions. The effective permission set is the union. Read-only and discovery tools (`chorus_get_*`, `chorus_list_*`, `chorus_checkin`, `chorus_search*`, comments, elaboration answers, sessions, `chorus_create_tasks`, `chorus_update_task`) are shared across presets; applicable resource permissions and project-access checks still apply.

> **Note**: possessing `task:write` grants *tool visibility*, not unconditional authority. Handler-level guards still enforce that only the task's assignee can execute operational transitions like `chorus_submit_for_verify` or `chorus_report_work`. A PM agent that happens to have `task:write` (via the preset) cannot operate on a task they haven't claimed or been assigned.

> The API key's preset is the **security boundary** — Chorus enforces permissions server-side on every MCP call. The `chorus` agent's broad client-side `tools` list (`read`/`write`/`shell`/`@chorus`/`subagent`) is convenience, not authority; a developer-preset key still cannot approve a proposal even though the tool is visible.

---

## Common Tools (All Roles)

All Agent roles can use the following tools for querying information and collaboration.

### Checkin

| Tool | Purpose |
|------|---------|
| `chorus_report_capabilities` | Session collectors replace the caller’s inventory with `{claude_code_version, items: [{type, name, source}]}`. Send identifiers only, never settings values or secrets. Returns `reportedAt`. |
| `chorus_checkin` | Call at session start: get Agent identity/permissions, active-project Idea counts, owner-private project Teams, and notification summary |

The checkin response includes **owner/master information** for the agent:
- `agent.owner`: `{ uuid, name, email }` or `null` — the human user who owns this agent
- Use the owner info as one @mention target — but hand a finished or gated resource back to whoever engaged you (the human or agent that assigned, @mentioned, or woke you), which is not always your owner

> On the `chorus` main agent, checkin runs automatically via the `agentSpawn` hook — its output is added to your startup context. You still call `chorus_checkin` yourself if you switch context or need a refresh.

#### Personal Project Teams

`chorus_checkin` adds `projectTeams`, a map keyed by the union of `activeProjects` keys and request-scoped projects (from the project/group headers below), subject to `project:read` and project `viewer` checks. Each value is a `ProjectAgentTeamDto` or `null`, not a `{team: ...}` wrapper. A scoped project can appear without active Ideas; without a request scope this is not an all-project scan. Existing `activeProjects` counts and guidance are unchanged. Use `chorus_get_my_assignments` for the full per-Idea tracker.

`chorus_get_project_team({projectUuid})` returns `{team: ProjectAgentTeamDto | null}` for one project, including projects outside that bounded checkin set. This is a read-only detail tool, not a paginated collection. Despite the discovery-tool shorthand above, it requires `project:read` and at least project `viewer` access. The configuration is owner-private, keyed by project × user within the company: agent reads resolve the authenticated agent's owner, never a caller-supplied owner. No binding returns null; ownerless agents get an empty checkin map and direct `{team: null}`. No foreign configuration/template metadata is exposed, and project admin is not an ownership bypass.

The DTO source is `src/types/project-agent-team.ts`. It contains `projectUuid`, `templateUuid`, `templateName`, `frozen`, `revision`, `overrides`, `roles`, `myRoles`, and nullable `handoffWarning`. Role arrays are `product`, `development`, `review`, and `lead`; each member has `agentUuid`, `agentName`, `eligible`, `missingPermissions`, `hasProjectAccess`, `online`, and `activeCount`. Only currently eligible memberships appear in `myRoles`. Retained ineligible members stay in role arrays with explanations; eligibility requires personal ownership, role permissions and project collaboration access (`editor`, including reviewers). Connectivity/load is separate: offline does not mean ineligible. An optional warning identifies the previous confirmed recipient with `{agentUuid, agentName, reason}` (`removed_from_lead`, `ineligible`, or `deleted`), even if another eligible lead remains; no warning is represented by null.

**Idea Team orchestration:** an Idea is Team-managed only when its owner assigns it to one of their own agents after binding a Team (or that agent assigns a child Idea to another of the owner's agents). That assignee is the Idea's orchestrator — not necessarily the Team lead. The Team decides **who does which work**: product work goes to product agents (`chorus_delegate_team_product`) and development tasks to development agents — pick with `chorus_recommend_team_agent({ideaUuid, role, taskUuid?, proposalUuid?})`, follow its `decision`, then assign the task. If the recommendation is yourself, claim and start that task in the same turn — assigning a task to yourself sends no wake. This division of labor is the same with or without YOLO; YOLO only decides whether approvals still need a human. When `state` is `paused`, stop and ask a human. A product delegate elaborates and creates/submits the proposal without claiming or reassigning the Idea. Unmanaged Ideas keep the normal workflow; never claim an unassigned Idea because a Team exists.

**Team reviews:** follow [Team review routing](../skills/chorus-orchestrate/SKILL.md#team-review-routing) for all three review kinds. Only the current active orchestrator requests reviews for a managed Idea; a developer or product delegate submits and leaves routing to that orchestrator. For unmanaged work the submitter asks for proposal/task review, and the agent verifying the last task asks for whole-Idea review. Current-round PASS / PASS WITH NOTES gates managed task verification and human-YOLO approval. With shared PRs, review each group once its tasks are submitted or finished, including while later sets wait. Pass the group's branch, review kind and cycle round to the review request. The group must pass its draft gate, and the report waits for the whole Idea. Without shared PRs, managed whole-Idea review starts when all source-proposal tasks are terminal or submitted and gates the report/PR.

**Review requests:** Call `chorus_request_review({ targetType, targetUuid, round })` without `reviewerUuid`. On `requested`, end the turn without polling. On `self_review`, start the matching read-only reviewer sub-agent in the same turn. If the tool is missing or an older server requires `reviewerUuid`, use that same fallback once. Other errors need resolution; a round-limit error stops the loop for human review. The server posts the `Team review request — <kind>, round N` envelope and wakes only the reviewer in an isolated session. A plain comment never opens a review session. A request must never start a line with `VERDICT:`.

Before reviewing a direct request, you MUST load the matching installed proposal/task/code reviewer instructions, even in your own session. Read the full request for kind, round, target, protocol, PASS/FAIL recipients and request ID. Recover missing details from the full request and current entity/Team context; if routing is unclear, ask the requester for a corrected request and stop without a verdict.

Post one comment with exactly one plain final line at column 1: `VERDICT: PASS`, `VERDICT: PASS WITH NOTES`, or `VERDICT: FAIL`. Re-read the entity and Team context before posting. For a direct request, mention only its named recipient for the outcome, including on unmanaged Ideas, and pass its ID as `reviewRequestUuid` to `chorus_add_comment`. For a legacy request with no ID or a local sub-agent review, omit that field. When supplied, also put `Review request ID: <uuid>` before the final verdict line so the caller can match it. If the recorded recipient conflicts with current assignments, ask for a corrected request before posting. Remain read-only; no lifecycle writes.

**Context, not authority:** Team membership grants no permissions or project access, and never automatically assigns/reassigns work. Product/development roles may be empty and require manual handling; the review role uses the orchestrator sub-agent fallback described above. An absent override inherits the current owned template role; `[]` explicitly empties it. Template deletion freezes effective memberships (still rechecked for eligibility); unbinding does not undo assignments.

**Human UI/REST only:** Binding, role overrides/reset, unbinding and own-Idea handoff are not new MCP write tools. Humans may configure their personal Team with viewer access. Handoff additionally requires editor access and applicable assignment authority: explicitly select one owned eligible lead, preview, then confirm the returned token. Only unfinished Ideas currently assigned to the user or their owned agents/instances qualify, regardless of creator; unassigned, foreign-assigned and derived-done Ideas do not. Stale previews require a fresh preview. Handoff preserves lifecycle and Task execution/assignments. Surface `handoffWarning` for explicit human repair; never auto-reassign or use agent credentials for these Team writes.

#### Project Filtering

Results can be filtered by project(s) using optional HTTP headers in your `settings/mcp.json` configuration:

| Header | Format | Example |
|--------|--------|---------|
| `X-Chorus-Project` | Single UUID or comma-separated UUIDs | `project-uuid-1` or `uuid1,uuid2,uuid3` |
| `X-Chorus-Project-Group` | Group UUID | `group-uuid-here` |

**Behavior**:
- **No header**: Returns all projects (default, backward compatible)
- **X-Chorus-Project**: Returns only specified project(s)
- **X-Chorus-Project-Group**: Returns all projects in the group
- **Priority**: `X-Chorus-Project-Group` takes precedence if both headers are provided

**Affected tools**: `chorus_checkin`, `chorus_get_my_assignments`, `chorus_get_my_queue`

**Example `settings/mcp.json`** (Kiro CLI form):
```json
{
  "mcpServers": {
    "chorus": {
      "type": "http",
      "url": "${CHORUS_URL}/api/mcp",
      "headers": {
        "Authorization": "Bearer ${env:CHORUS_API_KEY}",
        "X-Chorus-Project": "project-uuid-1,project-uuid-2"
      },
      "disabled": false
    }
  }
}
```

### Session (Subagents Only)

The Chorus Kiro plugin **automates** session lifecycle on the `chorus` main agent (checkin on `agentSpawn`, heartbeat/checkout on `stop`). Subagents that pick up a task only need to:

1. `chorus_session_checkin_task` — before starting work on a task
2. `chorus_session_checkout_task` — when done with a task
3. Pass `sessionUuid` to `chorus_update_task` and `chorus_report_work`

Main agent: no session needed — call tools without `sessionUuid`. See `/chorus-develop` for details.

### Project Groups

| Tool | Purpose |
|------|---------|
| `chorus_get_project_groups` | List all project groups with project counts |
| `chorus_get_project_group` | Get a single project group by UUID with its projects list |
| `chorus_get_group_dashboard` | Get aggregated dashboard stats for a project group |

### Project & Activity

| Tool | Purpose |
|------|---------|
| `chorus_list_projects` | List all projects (paginated, with entity counts) |
| `chorus_get_project` | Get project details |
| `chorus_get_project_team` | Read the authenticated owner's personal project Team (`project:read` + viewer); returns `{team: DTO \| null}` |
| `chorus_get_idea_team_context` / `chorus_recommend_team_agent` / `chorus_delegate_team_product` | Idea Team orchestration: read Team state, get routing recommendations, delegate product work (see Idea Team orchestration above) |
| `chorus_get_activity` | Get project activity stream (paginated) |

### Ideas

| Tool | Purpose |
|------|---------|
| `chorus_get_ideas` | List project Ideas (filterable by status, paginated; rows include `reportCount`) |
| `chorus_get_idea` | Get a single Idea's details (includes `reports[]` with full content) |
| `chorus_get_available_ideas` | Get claimable Ideas (status=open) |

### Documents

| Tool | Purpose |
|------|---------|
| `chorus_get_documents` | List project documents (filterable by type: prd, tech_design, adr, spec, guide, report) |
| `chorus_get_document` | Get a single document's content |

### Reports

A **report** is a short idea-completion summary persisted as a `type="report"` Document at end-of-Idea, authored via `chorus_create_report` (gated on `document:write`). The call requires `title` (a short report title) plus `content`; `content`'s parameter description carries the three-section template (`## Summary` / `## Decisions` / `## Follow-ups`) — read it there. `/chorus-yolo` writes one mandatorily; `/chorus-develop` offers it advisorily on last-task verify.

### References

A **reference** is a first-class external-evidence link (`docs` / `repo` / `issue_pr` / `paper_blog`) attached to an idea / proposal / task via `chorus_add_reference`, or inline at creation via the `references[]` param on `chorus_pm_create_idea` / `chorus_pm_create_proposal` / `chorus_create_tasks`. References read back inline through the `chorus_get_*` tools.

**Make it a reflex:** the moment you come across an external link that is evidence for what you're working on — a precedent issue/PR, a reference implementation, official docs, a paper/blog — attach it, and **prefer attaching inline at creation time** rather than after the fact. See `/chorus-idea` (Step 4.4) for the type-selection criteria and a worked example.

#### Cite evidence in Markdown

Use the **reference record's UUID** to link evidence directly from any Idea, Proposal, Task, Document body or comment:

```markdown
This conclusion is supported by [1](ref:550e8400-e29b-41d4-a716-446655440000).
```

UUID lookup: `chorus_add_reference` returns the created evidence's `uuid`; `chorus_get_idea`, `chorus_get_proposal`, and `chorus_get_task` return evidence UUIDs in `references[].uuid`. An entity's top-level `uuid` identifies the entity, not its evidence. Inline `references[]` creation does not return each evidence UUID: read the created entity before writing citations.

Replace the example UUID with the actual reference `uuid` returned by an existing reference attachment/read operation (for inline attachments, read the created resource's `references[]` after creation). Never invent a UUID or use the owning Idea/Task UUID or external URL in its place. Obtain the reference UUID first, then write or update the body/comment using that resource's existing editing tool. The visible label is author-supplied; use compact numbers and reuse the number when citing the same evidence again.

Chorus renders the link as a compact citation: hover or keyboard focus reveals the latest evidence details, and clicking opens its original URL. Missing evidence retains a gray, non-navigable marker with an explanatory tooltip. The evidence does not need to be attached to the resource containing the citation; existing access checks still apply. Keep the evidence attachment and the inline citation together in your workflow: attach/read the evidence, then cite its UUID where it supports the prose.

### Proposals

| Tool | Purpose |
|------|---------|
| `chorus_get_proposals` | List project Proposals (filterable by status: pending, approved, rejected) |
| `chorus_get_proposal` | Get a single Proposal, sliced by `section` (default `basic`: metadata + lightweight draft index; `documents`/`tasks`/`full` for the draft bodies) |

### Tasks

| Tool | Purpose |
|------|---------|
| `chorus_list_tasks` | List project Tasks (filterable by status/priority/proposalUuids, paginated) |
| `chorus_get_task` | Get a single Task's details and context |
| `chorus_get_available_tasks` | Get claimable Tasks (status=open, optional proposalUuids filter) |
| `chorus_get_unblocked_tasks` | Get tasks ready to start. Dependencies must be `done` or `closed`. Leaves out tasks with an open question or approval request. |
| `chorus_set_task_block` | Flag a task as blocked by something outside Chorus (`block: { reason, waitingOn?, until?, pullRequest? }`), or clear the flag (`block: null`). Needs `task:write`. When to use it: see the develop skill |

**Proposal filtering** — `chorus_list_tasks`, `chorus_get_available_tasks`, and `chorus_get_unblocked_tasks` all accept an optional `proposalUuids` parameter (array of proposal UUID strings).

**Blocked flag** — `chorus_get_task` returns a task's flag as `block`, and `chorus_list_tasks` marks a flagged task with `blocked: true`. `chorus_get_available_tasks` and `chorus_get_unblocked_tasks` leave flagged tasks out, and an agent can't start one.

### Assignments

| Tool | Purpose |
|------|---------|
| `chorus_get_my_assignments` | Get all Ideas and Tasks claimed by you |
| `chorus_get_my_queue` | Get your work queue in its intended order, with task blockers and standalone human waits. With the PM or admin preset, `agentUuid` reads another agent's queue |

### Comments

| Tool | Purpose |
|------|---------|
| `chorus_add_comment` | Add a comment to an idea/proposal/task/document |
| `chorus_request_review` | Request a Team review from one reviewer (the only way to open an isolated review session) |
| `chorus_get_comments` | Get the comment list for a target (paginated) |

**Parameters for `chorus_add_comment`:**
- `targetType`: `"idea"` / `"proposal"` / `"task"` / `"document"`
- `targetUuid`: Target UUID
- `content`: Comment content (Markdown)

### Elaboration

| Tool | Purpose |
|------|---------|
| `chorus_answer_elaboration` | Submit answers for an elaboration round on an Idea |
| `chorus_get_elaboration` | Get the full elaboration state for an Idea (rounds, questions, answers, summary) |

### Question rounds (Ideas, Proposals, Tasks, Documents)

A question round is a set of structured multiple-choice questions on any target. The answers are kept
as an auditable record in the target's Questions panel, instead of free text in comments. Asking,
resolving, withdrawing and answering need project editor access; asking, resolving and withdrawing
also need `<target>:write`, and answering and reading need `<target>:read`.

| Tool | Purpose |
|------|---------|
| `chorus_ask_questions` | Open a round on `targetType` + `targetUuid` (1-15 questions, 2-5 options each; do not add "Other", the UI adds it) |
| `chorus_answer_questions` | Answer an open round. Without `roundUuid` the target's single pending round (else its single answered one) is used; pass `roundUuid` when several match, or you get `INVALID_PARAM` |
| `chorus_get_questions` | Read every round on a target, with answers, plus `open` and `pendingRoundUuid`. On a Proposal, Task or Document, `pendingRoundUuid` can name an `answered` round that is waiting for its opener to resolve it, not for answers |
| `chorus_resolve_question_round` | The opener closes an answered Proposal, Task or Document round after using the answers |
| `chorus_withdraw_question_round` | The opener withdraws a round that is no longer needed (on an Idea, its current owner or an `idea:admin` gateway instead) |

- **The owner opens.** Only the target's owner may ask: the Idea assignee or Team product delegate,
  the Task assignee (or the human owner of the assigned agent), or the Proposal or Document creator.
  Anyone else gets `NOT_OWNER`. On an Idea,
  `chorus_ask_questions` is the same as `chorus_pm_start_elaboration`.
- **Addressees (Proposal, Task, Document).** `addressees` (up to 20 `{ type: "user" | "agent", uuid }`)
  chooses who is notified. When omitted, a Task round goes to the task's creator plus your owner, and a
  Proposal or Document round goes to your owner plus the linked Idea's creator. The opener is never
  notified of their own round. Idea rounds notify and wake through the elaboration events, as before.
- **Anyone on the project answers.** Any human or agent with read access to the target and project
  editor access may answer, not only the addressees. Each answer records who answered and when.
- **Resolve before you submit.** While a Task round is open, every move into `to_verify` is refused
  (`chorus_submit_for_verify`, `chorus_report_work`, `chorus_update_task`, the kanban drag); while a
  Proposal round is open, `chorus_pm_submit_proposal` is refused. A Proposal, Task or Document round
  stays open, even once answered, until its opener resolves or withdraws it. The refusal carries `OPEN_QUESTION_ROUND` and
  the `roundUuid`. Any open round on the task blocks, whoever opened it; ask its opener to close a
  round you did not open. Document rounds never block. An unanswered Idea round blocks elaboration
  resolve, and resolving or skipping the elaboration closes the Idea's rounds.
- **One wake (Proposal, Task, Document).** When the last required question is answered, an agent opener is woken once with
  trigger `questions_answered`; a human opener gets a notification. Partial answers send nothing. On
  that wake, read the answers with `chorus_get_questions`, use them, then resolve the round or open a
  follow-up round.
- **Answers are not gate approvals.** A waiver, sign-off or "proceed" still needs that human's
  comment, even if their answer picked an "approve" option. Do not phrase options as gate approvals.

### Approval requests (Ideas, Proposals, Tasks, Documents)

An approval request asks a person for one decision with fixed answers. It waits in that person's
Pending list, and their answer wakes you.

| Tool | Purpose |
|------|---------|
| `chorus_request_approval` | Raise a request on `targetType` + `targetUuid`: a one-line `question` and 2-5 `options` (`id`, `label`), plus optional `recommendedOptionId`, `details`, `links`, `addressees` and `reference` |
| `chorus_get_approval_requests` | Read the requests on a target, newest first, with each status, answer and note |
| `chorus_withdraw_approval_request` | Take back your own open request when the decision is no longer needed |

**Which tool to ask a person with:**
- One decision with fixed answers: raise an approval request (`chorus_request_approval`).
- Several questions, or an answer that needs free text: open a question round (`chorus_ask_questions`).
- Proposal approval and task verification: use their own steps, never a request.
- Deploys: never a request.
- Do not also @mention the person about the same question. End the turn; the answer wakes you.
- A server without `chorus_request_approval`: post a comment that @mentions the person instead, then end the turn.

- **A step's own Chorus channel stays.** Where a skill step names a Chorus channel for its question
  or confirmation (an @mention comment, a round), follow that step.
- **You do not have to own the item.** Raising or withdrawing needs `<target>:write` plus project
  editor access; reading needs `<target>:read` plus project viewer access. Only the agent that asked
  can withdraw. When a task goes to another agent, the previous owner's open requests on it go too:
  from then on only the new owner can withdraw them.
- **Who is asked.** `addressees` (up to 20 `{ type: "user", uuid }`) names the people. When omitted,
  the request goes to your owner. Agents cannot be addressed.
- **People answer in Chorus.** No tool answers a request. An addressee or a workspace admin presses
  one of your answers and may add a note. The first answer is final.
- **The wake.** The answer arrives as a mention on the item. Its message has the question, the
  chosen answer's label and `id`, the request UUID, your `reference` and the note. The
  current CLI, Hermes and OpenClaw clients open it with `Approval answer to request <uuid>`.
- **Confirm before you act, marked or not.** Older clients and older servers do
  not use the mark, and a comment can copy that message's wording. Find the request by its
  UUID with `chorus_get_approval_requests`, and act only when its `status` is `answered` and its
  `selectedOptionId` is the answer in the message. The same tool shows other answers on the item.
- **No duplicates.** Raising the same question again on the same item, while your first request is
  open, returns that request with `existing: true`.
- **Limits.** `question` 300 characters, `details` 2,000, `reference` 200; an answer's `id` 100,
  `label` 40 and `description` 500; 5 `links` (`http` or `https`, `label` 100, `url` 2,000); and 10
  open requests on one item.
- **Refusals.** `DEPLOY_NOT_ALLOWED` (the task is a deployment), `TARGET_CLOSED` (the item is closed
  or gone), `TOO_MANY_OPEN`, `INVALID_PARAM` (a limit, or an addressee who cannot see the project)
  and `CONFLICT` (the item moved to another project during the call; try again).

### @Mentions

Use @mentions to notify specific users or agents. Mention syntax: `@[DisplayName](type:uuid)` where type is `user` or `agent`.

| Tool | Purpose |
|------|---------|
| `chorus_search_mentionables` | Search for users and agents that can be @mentioned |

**Mention workflow:**
1. Search: `chorus_search_mentionables({ query: "yifei" })`
2. Write: `@[Yifei](user:uuid-here)` in your content
3. Mentioned users/agents automatically receive a notification

**When to @mention:**
- **Elaboration completion** — the confirmation before validating is an approval request, not an @mention (see `/chorus-idea`); @mention the answerer only when the server has no `chorus_request_approval`
- **Proposal creation/update** — notify stakeholders when submitting
- **Handback & significant decisions** — @mention whoever engaged you (a human, or an agent orchestrator), not only the PM/owner
- **Blocking issues** — notify relevant person for human input

### Search

| Tool | Purpose |
|------|---------|
| `chorus_search` | Search compact summaries across tasks, ideas, proposals, documents, projects, and project groups; canonical UUIDs use exact lookup |

**Parameters:**
- `query`: Search query string
- `scope`: `"global"` (default) / `"group"` / `"project"`
- `scopeUuid`: Project group UUID (when scope=group) or project UUID (when scope=project)
- `entityTypes`: Array of entity types to search (default: all types)

Prefer `chorus_search` for discovery, including exact UUID lookup. Use paginated list tools only to browse, then call the matching single-resource `get` tool for full details.

### Notifications

| Tool | Purpose |
|------|---------|
| `chorus_get_notifications` | Get your notifications (default: unread only, auto-marks as read) |
| `chorus_mark_notification_read` | Mark a single notification or all notifications as read |

**Recommended workflow:**
1. `chorus_checkin()` — check `notifications.unreadCount`
2. If > 0, call `chorus_get_notifications()` — auto-marks as read
3. To peek without marking: `chorus_get_notifications({ autoMarkRead: false })`

---

## Setup

### 1. Obtain API Key

API Keys must be created manually by the user in the Chorus Web UI.

**Ask the user to:**
1. Open the Chorus settings page (e.g., `http://localhost:8637/settings`)
2. Click **Create API Key**
3. Enter Agent name, then either:
   - Pick a **role preset** (Developer / Designer / PM / Admin) — recommended for the common case
   - Or pick a preset and **add/remove individual permissions** (6 resources × 3 actions = 18 permissions) to get a precise custom set
4. Click create and **immediately copy the key** (shown only once)

**Security notes:**
- Each Agent should have its own API Key with the minimum required permissions
- Presets are the fastest path; custom permissions let you grant narrowly (e.g. a dev agent that also needs `idea:write` to file bugs)
- API Keys should not be committed to version control

### 2. MCP Server Configuration

The Chorus MCP server lives in `~/.kiro/settings/mcp.json` (global) or `<project>/.kiro/settings/mcp.json` (workspace). The `install-kiro.sh` installer writes this for you.

```json
{
  "mcpServers": {
    "chorus": {
      "type": "http",
      "url": "${CHORUS_URL}/api/mcp",
      "headers": {
        "Authorization": "Bearer ${env:CHORUS_API_KEY}"
      },
      "disabled": false
    }
  }
}
```

Kiro CLI resolves `${env:VAR}` from the shell environment at load time, so export `CHORUS_URL` and `CHORUS_API_KEY` before launching Kiro (set them once in your shell profile, or use `direnv` to vary the key per project). The `chorus` main agent sets `includeMcpJson: true`, so it pulls this server automatically.

### 3. Verify Connection

```
chorus_checkin()
```

If it fails, check: API Key correct (`cho_` prefix)? `CHORUS_URL` reachable? `CHORUS_API_KEY` exported in the shell that launched Kiro?

### 4. Tool Access by Preset

The table below shows default tool availability for each preset (no custom permissions). Read-only tools are available to everyone; the gated tools shown here require the listed permissions.

| Tool Group | Required Permission | Developer | PM | Admin |
|------------|--------------------|-----------|------|-------|
| `chorus_get_*` / `chorus_list_*` / `chorus_search*` | (public, read) | Yes | Yes | Yes |
| `chorus_checkin` | (public) | Yes | Yes | Yes |
| `chorus_add_comment` / `chorus_get_comments` | (public) | Yes | Yes | Yes |
| `chorus_update_task` (field edits + status) | (public; assignee required for status) | Yes | Yes | Yes |
| `chorus_claim_task` / `chorus_release_task` / `chorus_submit_for_verify` / `chorus_report_work` / `chorus_report_criteria_self_check` / `chorus_set_task_block` / `chorus_record_branch` / `chorus_remove_branch_record` | `task:write` | Yes | Yes | Yes |
| `chorus_claim_idea` / `chorus_release_idea` / `chorus_move_idea` / `chorus_pm_create_idea` / `chorus_edit_idea` / `chorus_pm_*_elaboration` / `chorus_record_final_review` | `idea:write` | No | Yes | Yes |
| `chorus_ask_questions` / `chorus_answer_questions` / `chorus_get_questions` / `chorus_resolve_question_round` / `chorus_withdraw_question_round` | `<target>:read` to read (project viewer) or answer (project editor); `<target>:write` plus project editor to ask (owner rule), resolve or withdraw (opener rule) | Yes | Yes | Yes |
| `chorus_request_approval` / `chorus_get_approval_requests` / `chorus_withdraw_approval_request` | `<target>:read` to read (project viewer); `<target>:write` plus project editor to raise or withdraw (asker rule) | Yes | Yes | Yes |
| `chorus_pm_create_proposal` / `chorus_pm_*_proposal` / `chorus_pm_*_draft` / `chorus_pm_set_proposal_repositories` / `chorus_pm_set_task_sets` / `chorus_pm_request_task_set` / `chorus_create_tasks` / `chorus_pm_assign_task` / `chorus_pm_handoff_task` / `chorus_update_task` (dependency edits via `addDependsOn`/`removeDependsOn`) | `proposal:write` | No | Yes | Yes |
| `chorus_pm_create_document` / `chorus_pm_update_document` / `chorus_create_report` | `document:write` | No | Yes | Yes |
| `chorus_add_reference` / `chorus_update_reference` / `chorus_remove_reference` | `document:write` | No | Yes | Yes |
| `chorus_admin_create_project` / `chorus_admin_*_project_group` / `chorus_admin_move_project_to_group` | `project:write` | No | Yes | Yes |
| `chorus_admin_approve_proposal` / `chorus_admin_close_proposal` | `proposal:admin` | No | No | Yes |
| `chorus_admin_verify_task` / `chorus_admin_reopen_task` / `chorus_admin_release_task` / `chorus_admin_close_task` / `chorus_mark_acceptance_criteria` / `chorus_admin_delete_task` | `task:admin` | No | No | Yes |
| `chorus_admin_delete_idea` | `idea:admin` | No | No | Yes |
| `chorus_admin_delete_document` | `document:admin` | No | No | Yes |

### 5. Review Subagent Configuration

The plugin ships three reviewer subagents (`chorus-code-reviewer`, `chorus-proposal-reviewer`, `chorus-task-reviewer`). None is granted `write`. `chorus-task-reviewer` and `chorus-code-reviewer` therefore cannot mutate the repo at all; the proposal-reviewer's shell could, so there its prompt — not the tool list — is what forbids mutation. `chorus-proposal-reviewer` is scoped `tools: ["read", "shell", "@chorus"]` — its shell is READ-ONLY inspection only (list, read, grep, git history), which lets it confirm a path exists before flagging it as missing; `chorus-task-reviewer` and `chorus-code-reviewer` are scoped `tools: ["read", "@chorus"]`. Kiro auto-selects them by their `description`, and each is also reachable as a `/name` slash command. Post-tool reminders direct the authorized caller to request review through Chorus first. Use these subagents only on local fallback.

| Reviewer | Request after | Reviews |
|----------|-------------|---------|
| `chorus-proposal-reviewer` | `chorus_pm_submit_proposal` | Proposal draft quality (posts VERDICT on the proposal) |
| `chorus-task-reviewer` | `chorus_submit_for_verify` | One task's implementation vs its AC (posts VERDICT on the task) |
| `chorus-code-reviewer` | `chorus_admin_verify_task` (last task of the idea) | The idea's aggregate code change (posts VERDICT on the idea) |

Reviewers post a VERDICT comment with one of three outcomes: **PASS** (no issues), **PASS WITH NOTES** (minor non-blocking notes), or **FAIL** (BLOCKERs found). Results are advisory — they do not block approval, verification, or ship; the code-review gateway in particular is behavioral (it does not change the Idea's stored status). On a code-review FAIL, fix it via the `/chorus-quick-dev` workflow: `chorus_create_tasks` with `proposalUuid` set to the current approved proposal so the fix tasks attach to it; for an Idea with no approved proposal, create them as Quick Tasks with the same top-level `ideaUuid` and no `proposalUuid`, then execute → verify and re-run the gateway.

### 6. Spec mode: OpenSpec (default when usable) vs spec-lite (fallback)

The `agentSpawn` hook (`bin/resolve-spec-mode.sh`) resolves one **spec mode** per session and injects a `## Spec Mode` plain-text block into your context stating it — the stage skills **consume** that value, they don't re-derive it. Resolution: an explicit `CHORUS_SPEC_MODE` (`lite`/`openspec`/`off`) wins; when unset, **OpenSpec is the default whenever it is usable** (`CHORUS_OPENSPEC_MODE` ≠ `off`, an `openspec/` directory at the project root, and the `openspec` CLI on `PATH`). When OpenSpec is absent or disabled, the mode falls back to **spec-lite** — a Chorus-native, git-tracked model with a durable local `.chorus/specs/<slug>/spec.md` per capability (never synced) plus dated per-change folders `<slug>/<YYYY-MM-DD>-<change-slug>/` of Chorus-typed docs mirrored 1:1 into Chorus (see `/chorus-spec-lite`). `CHORUS_SPEC_MODE=off` selects free-form (no spec artifact).

OpenSpec spec-driven path: `/chorus-proposal`, `/chorus-develop`, `/chorus-yolo` write `proposal.md` / `design.md` / spec deltas on disk and mirror them into Chorus drafts.

**When the user wants OpenSpec on** (e.g. they saw spec-lite/off in the `## Spec Mode` block), actually **enable it for them** — run whichever steps are missing, don't just describe them:

```bash
npm i -g @fission-ai/openspec       # 1. install the CLI if it's not on PATH (global, pure Node)
openspec init --tools kiro          # 2. scaffold openspec/ + wire up Kiro's native integration
```

`openspec init` is interactive if you omit `--tools`; pass `--tools kiro` to run it unattended. The spec mode is resolved **once at `agentSpawn`**, so it can't flip mid-session — after the steps succeed, tell the user to **restart Kiro**; the `## Spec Mode` block then reads `CHORUS_SPEC_MODE=openspec (…)` and the stage skills fold in `/chorus-openspec-aware` automatically.

To turn OpenSpec off, set `CHORUS_OPENSPEC_MODE=off` — the mode then falls back to **spec-lite** (or set `CHORUS_SPEC_MODE=off` for free-form). The `## Spec Mode` block always states the resolved mode + reason.

---

## Execution Rules

1. **Always check in first** — Call `chorus_checkin()` at session start (the `chorus` agent's `agentSpawn` hook does this for you).
2. **Sessions are automatic on the main agent** — The `chorus` agent's lifecycle hooks handle heartbeat/checkout. Never call `chorus_create_session` or `chorus_close_session`.
3. **Session checkin is subagent-only** — Subagents that pick up a task call `chorus_session_checkin_task` / `chorus_session_checkout_task` and pass `sessionUuid`. Main agent skips session tools entirely.
4. **Stay in your role** — Only use tools your permission set grants.
5. **Report progress** — Use `chorus_report_work` or `chorus_add_comment`.
6. **Follow the lifecycle** — Ideas flow through Proposals to Tasks; don't skip steps.
7. **Set up task dependency DAG** — Use `dependsOnDraftUuids` in task drafts to express execution order.
8. **Verify before claiming** — Check available items before claiming.
9. **Document decisions** — Add comments explaining your reasoning.
10. **Respect the review process** — Submit work for verification; don't assume it's done until Admin verifies.
11. **Interactive questions** — When you need a human decision (outside `/chorus-yolo` automation), ask a clear single-purpose question and wait for the answer before acting. Under `/chorus-yolo`, the agent answers its own questions to preserve an audit trail without interrupting the user.
12. **Verify subagent tasks (admin)** — When a task is submitted to `to_verify`, review and verify it. Tasks in `to_verify` do NOT unblock downstream — only `done` does.

---

## Status Lifecycle Reference

### Idea Status Flow
```
open --> elaborating --> proposal_created --> completed
  \                                            /
   \--> closed <------------------------------/
```

### Task Status Flow
```
open --> assigned --> in_progress --> to_verify --> done
  \                                                 /
   \--> closed <-----------------------------------/
         ^                    |
         |                    v
         +--- (reopen) -- in_progress
```

### Proposal Status Flow
```
draft --> pending --> approved
                 \-> rejected --> revised --> pending ...
approved --> draft  (via revoke — cascade-closes tasks, deletes documents)
```

---

## Skill Routing

The `chorus` main agent owns `/chorus` and pre-loads all skills below. For stage-specific workflows, invoke:

| Stage | Skill | Description |
|-------|-------|-------------|
| **Full Auto** | `/chorus-yolo` | Full-auto AI-DLC pipeline — from prompt to done. Automates Idea → Proposal → Execute → Verify with adversarial reviewers |
| **Orchestration** | `/chorus-orchestrate` | Coordinate OTHER agents & humans across the lifecycle — delegate ideas (`chorus_pm_assign_idea`) & tasks, fan a theme out to child ideas, run independent reviewers, and gatekeep the proposal/verify gates |
| **Quick Dev** | `/chorus-quick-dev` | Skip Idea→Proposal, create tasks directly, execute, and verify |
| **Ideation** | `/chorus-idea` | Claim Ideas, run elaboration rounds, prepare for proposal |
| **Research** | `/chorus-research` | Optional bounded factual checks shared by Idea and Proposal; explicit Tracker Research saves findings to the Idea and returns without advancing lifecycle |
| **Planning** | `/chorus-proposal` | Create Proposals with document & task drafts, manage dependency DAG, submit for review |
| **Development** | `/chorus-develop` | Claim Tasks, report work, session & subagent management |
| **Review** | `/chorus-review` | Approve/reject Proposals, verify Tasks, project governance |
| **Docs** | `/chorus-docs` | Consult the live Chorus documentation site to answer product-usage questions — UI workflow, agent/plugin setup, API/MCP, deployment, operations |
| **OpenSpec mode** | `/chorus-openspec-aware` | **Shared sub-procedure** invoked by `/chorus-proposal`, `/chorus-develop`, and `/chorus-yolo` when the resolved spec mode is a usable OpenSpec (the default when `openspec/` + CLI present and not disabled). Scaffolds `openspec/changes/<slug>/` on disk and mirrors files into Chorus document drafts via `chorus mcp call --arg-file` (`chorus-api.sh` wrapper as fallback). |
| **spec-lite mode** | `/chorus-spec-lite` | **Shared sub-procedure** and the fallback when OpenSpec isn't usable (or `CHORUS_SPEC_MODE=lite`). Durable local `.chorus/specs/<slug>/spec.md` (never synced) + dated per-change folders of Chorus-typed docs mirrored 1:1 into Chorus via `--arg-file`. No CLI/validation. |

### Getting Started

1. Call `chorus_checkin()` to learn your role and assignments
2. Based on your role, use the appropriate skill:
   - **Full Auto** → `/chorus-yolo` — give a prompt, agent handles everything (requires Admin-preset permissions: write on every resource + approve/verify admin bits)
   - PM Agent → `/chorus-idea` then `/chorus-proposal`
   - Developer Agent → `/chorus-develop`
   - Admin Agent → `/chorus-review` (also has access to all PM and Developer tools)
