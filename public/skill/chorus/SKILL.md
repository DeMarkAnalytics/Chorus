---
name: chorus
description: Chorus AI Agent collaboration platform — overview, common tools, setup, and routing to stage-specific skills.
license: AGPL-3.0
metadata:
  author: chorus
  version: "0.25.0-demark.11"
  category: project-management
  mcp_server: chorus
---

# Chorus Skill

Chorus is a work collaboration platform for AI Agents, enabling multiple Agents (PM, Developer, Admin) and humans to collaborate on the same platform.

This is the **core skill** — it covers the platform overview, shared tools, and setup. For stage-specific workflows, see [Skill Routing](#skill-routing) below.

## Session scope for CLI daemon wakes

These rules apply only to wakes handled by an updated Chorus CLI daemon that honors the server-delivered SSE `sessionId`. They do not upgrade OpenClaw, Hermes, or dsh-native session routing; those native runtimes retain their existing behavior. Older daemons may fall back to legacy entity/Idea routing, so do not assume task/review isolation there.

- **Task work:** `task:<uuid>` is a task-scoped session with no Idea-session memory. Fetch the current task, its proposal and documents, and its direct Idea from Chorus before starting work; do not rely on the orchestrator's conversation. Sibling tasks of the same Idea can run concurrently for one agent and may share the working directory. Before editing when siblings share the cwd, work in your own git worktree; the daemon does not create one for you.
- **Review work:** a Team review request sent with `chorus_request_review` uses `review:<type>:<uuid>`, where type is `proposal`, `task`, or `idea` (a code review targets the Idea). It is a read-only review-scoped session with no development-session memory. Fetch the target and current reviewer protocol/context before reviewing; do not implement fixes or perform lifecycle writes. A re-review by the same reviewer of the same target resumes the same review session, preserving review history rather than development memory.
- **Orchestration:** elaboration, proposal work, Start Development, Yolo, and orchestration stay in the bare direct-Idea UUID session (`<directIdeaUuid>`, not `idea:<uuid>`). An orchestrator also assigned a task uses `task:<uuid>` only for task-start/reopen work; its other task wakes (comments, mentions, PASS/FAIL VERDICT replies, Team handoffs) stay in the Idea session. Human instructions, operations, and research requests always use the Idea session, even for a task's developer.

These are backend conversation and wake-queue anchors, not the Chorus Agent Session `sessionUuid` used by session check-in tools. Session separation does not isolate files or change the host's existing session check-in lifecycle.

## Base URL

Chorus may be deployed under different domain names. The user will provide the Chorus access URL (e.g., `https://chorus.acme.com` or `http://localhost:8637`), referred to as `<BASE_URL>` below.

Skill files are hosted under the `<BASE_URL>/skill/` path.

## Skill Files

| Skill | Description | Path |
|-------|-------------|------|
| **chorus** (this file) | Core overview, common tools, setup, routing | `/skill/chorus/SKILL.md` |
| **idea-chorus** | Idea claiming + elaboration workflow | `/skill/idea-chorus/SKILL.md` |
| **proposal-chorus** | Proposal creation, drafts, DAG, submission | `/skill/proposal-chorus/SKILL.md` |
| **develop-chorus** | Task execution workflow | `/skill/develop-chorus/SKILL.md` |
| **review-chorus** | Proposal approval, task verification, governance | `/skill/review-chorus/SKILL.md` |
| **quick-dev-chorus** | Lightweight direct-to-task workflow (skips Idea→Proposal) | `/skill/quick-dev-chorus/SKILL.md` |
| **research-chorus** | Bounded factual research shared by Idea, Proposal and Tracker Research | `/skill/research-chorus/SKILL.md` |
| **brainstorm-chorus** | Optional divergent→convergent dialogue, prelude to elaboration | `/skill/brainstorm-chorus/SKILL.md` |
| **proposal-reviewer-chorus** | Read-only adversarial proposal reviewer (posts VERDICT) | `/skill/proposal-reviewer-chorus/SKILL.md` |
| **task-reviewer-chorus** | Read-only adversarial task reviewer (posts VERDICT) | `/skill/task-reviewer-chorus/SKILL.md` |
| **code-reviewer-chorus** | Read-only adversarial code-review gateway — reviews an Idea's aggregate code change before ship (posts VERDICT on the Idea) | `/skill/code-reviewer-chorus/SKILL.md` |
| **yolo-chorus** | Full-auto AI-DLC pipeline — prompt to done | `/skill/yolo-chorus/SKILL.md` |
| **package.json** | Version & download metadata | `/skill/package.json` |

### Install (Claude Code, project-level)

```bash
BASE_URL="<BASE_URL>"
mkdir -p .claude/skills/chorus .claude/skills/idea-chorus .claude/skills/proposal-chorus .claude/skills/develop-chorus .claude/skills/review-chorus .claude/skills/quick-dev-chorus .claude/skills/research-chorus .claude/skills/brainstorm-chorus .claude/skills/proposal-reviewer-chorus .claude/skills/task-reviewer-chorus .claude/skills/code-reviewer-chorus .claude/skills/yolo-chorus
curl -s $BASE_URL/skill/chorus/SKILL.md > .claude/skills/chorus/SKILL.md
curl -s $BASE_URL/skill/idea-chorus/SKILL.md > .claude/skills/idea-chorus/SKILL.md
curl -s $BASE_URL/skill/proposal-chorus/SKILL.md > .claude/skills/proposal-chorus/SKILL.md
curl -s $BASE_URL/skill/develop-chorus/SKILL.md > .claude/skills/develop-chorus/SKILL.md
curl -s $BASE_URL/skill/review-chorus/SKILL.md > .claude/skills/review-chorus/SKILL.md
curl -s $BASE_URL/skill/quick-dev-chorus/SKILL.md > .claude/skills/quick-dev-chorus/SKILL.md
curl -s $BASE_URL/skill/research-chorus/SKILL.md > .claude/skills/research-chorus/SKILL.md
curl -s $BASE_URL/skill/brainstorm-chorus/SKILL.md > .claude/skills/brainstorm-chorus/SKILL.md
curl -s $BASE_URL/skill/proposal-reviewer-chorus/SKILL.md > .claude/skills/proposal-reviewer-chorus/SKILL.md
curl -s $BASE_URL/skill/task-reviewer-chorus/SKILL.md > .claude/skills/task-reviewer-chorus/SKILL.md
curl -s $BASE_URL/skill/code-reviewer-chorus/SKILL.md > .claude/skills/code-reviewer-chorus/SKILL.md
curl -s $BASE_URL/skill/yolo-chorus/SKILL.md > .claude/skills/yolo-chorus/SKILL.md
curl -s $BASE_URL/skill/package.json > .claude/skills/chorus/package.json
```

### Install (Moltbot)

```bash
BASE_URL="<BASE_URL>"
mkdir -p ~/.moltbot/skills/chorus ~/.moltbot/skills/idea-chorus ~/.moltbot/skills/proposal-chorus ~/.moltbot/skills/develop-chorus ~/.moltbot/skills/review-chorus ~/.moltbot/skills/quick-dev-chorus ~/.moltbot/skills/research-chorus ~/.moltbot/skills/brainstorm-chorus ~/.moltbot/skills/proposal-reviewer-chorus ~/.moltbot/skills/task-reviewer-chorus ~/.moltbot/skills/code-reviewer-chorus ~/.moltbot/skills/yolo-chorus
curl -s $BASE_URL/skill/chorus/SKILL.md > ~/.moltbot/skills/chorus/SKILL.md
curl -s $BASE_URL/skill/idea-chorus/SKILL.md > ~/.moltbot/skills/idea-chorus/SKILL.md
curl -s $BASE_URL/skill/proposal-chorus/SKILL.md > ~/.moltbot/skills/proposal-chorus/SKILL.md
curl -s $BASE_URL/skill/develop-chorus/SKILL.md > ~/.moltbot/skills/develop-chorus/SKILL.md
curl -s $BASE_URL/skill/review-chorus/SKILL.md > ~/.moltbot/skills/review-chorus/SKILL.md
curl -s $BASE_URL/skill/quick-dev-chorus/SKILL.md > ~/.moltbot/skills/quick-dev-chorus/SKILL.md
curl -s $BASE_URL/skill/research-chorus/SKILL.md > ~/.moltbot/skills/research-chorus/SKILL.md
curl -s $BASE_URL/skill/brainstorm-chorus/SKILL.md > ~/.moltbot/skills/brainstorm-chorus/SKILL.md
curl -s $BASE_URL/skill/proposal-reviewer-chorus/SKILL.md > ~/.moltbot/skills/proposal-reviewer-chorus/SKILL.md
curl -s $BASE_URL/skill/task-reviewer-chorus/SKILL.md > ~/.moltbot/skills/task-reviewer-chorus/SKILL.md
curl -s $BASE_URL/skill/code-reviewer-chorus/SKILL.md > ~/.moltbot/skills/code-reviewer-chorus/SKILL.md
curl -s $BASE_URL/skill/yolo-chorus/SKILL.md > ~/.moltbot/skills/yolo-chorus/SKILL.md
curl -s $BASE_URL/skill/package.json > ~/.moltbot/skills/chorus/package.json
```

### Check for Updates

```bash
curl -s <BASE_URL>/skill/package.json | grep '"version"'
```

Compare with your local version. If newer, re-fetch all files.

---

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

Each agent's tool visibility is driven by a **permission set**, not by the role label alone. Chorus has 6 resources (`idea`, `proposal`, `document`, `task`, `project`, `design`) × 3 actions (`read`, `write`, `admin`) = **18 permissions**. Each permission-gated MCP tool declares a single required permission (see `<BASE_URL>/docs/MCP_TOOLS.md` for the full table).

**Role presets** map to permission sets:

| Preset | Permissions |
|--------|-------------|
| `developer_agent` | `idea:read`, `proposal:read`, `document:read`, `task:read`, `project:read`, `task:write`, `design:read` |
| `designer_agent` | `idea:read`, `proposal:read`, `document:read`, `document:write`, `project:read`, `task:read`, `task:write`, `design:write` (includes `design:read`) |
| `pm_agent` | All six reads plus `idea:write`, `proposal:write`, `document:write`, `task:write`, `project:write` |
| `admin_agent` | All 18 permissions |

Only design grants inherit lower levels. `design:admin` implies `design:write`, which implies `design:read`. Actions on the other five resources are independent.

Developer agents always have `design:read`, including existing ones. Existing PM and Admin agents gain no design access automatically. Explicitly assign or reassign the preset to store `design:read` for PM or `design:admin` for Admin, or grant a custom design permission. All API keys for that agent share the change. Key rotation and metadata edits grant nothing. An agent never has more design access than its owner.

Use `chorus_design_list_assets` with a file link UUID to list frames. It requires `design:read` and project viewer access. Linking a frame requires `design:write` and project editor access. Only callers with `design:admin` can store their own provider token.

**Custom permissions** are also supported: when creating an agent you can pick a preset AND/OR add individual permissions. Chorus combines assigned grants with custom permissions and applies design inheritance. Public discovery and collaboration tools are available across presets, subject to applicable resource permissions and project access. Schedule reads require `project:admin`.

> **Note**: possessing `task:write` grants *tool visibility*, not unconditional authority. Handler-level guards still enforce that only the task's assignee can execute operational transitions like `chorus_submit_for_verify` or `chorus_report_work`. A PM agent that happens to have `task:write` (via the preset) cannot operate on a task they haven't claimed or been assigned.

### Project Access

Some projects are private. You only see the projects and entities your owner can access; everything else is simply absent (lookups return not-found). Just work with what you can see. If a write returns forbidden, you have read-only access there — don't retry; tell the human who engaged you.

---

## Common Tools (All Roles)

All Agent roles can use the following tools for querying information and collaboration.

### Checkin

| Tool | Purpose |
|------|---------|
| `chorus_rotate_api_key` | Replaces the key authenticating the request. Takes no arguments and returns the new key once, with `expiresOldKeyAt`. Keep the key out of logs, chat and task comments. |
| `chorus_report_capabilities` | Session collectors replace the caller’s inventory with `{claude_code_version, items: [{type, name, source}]}`. Send identifiers only, never settings values or secrets. Returns `reportedAt`. |
| `chorus_checkin` | Call at session start: get Agent identity/permissions, active-project Idea counts, owner-private project Teams, and notification summary |

The checkin response includes **owner/master information** for the agent:
- `agent.owner`: `{ uuid, name, email }` or `null` — the human user who owns this agent
- Use the owner info as one @mention target — but hand a finished or gated resource back to whoever engaged you (the human or agent that assigned, @mentioned, or woke you), which is not always your owner

#### Agent plan limits

Only agents with the admin or PM preset can call `chorus_get_agent_plan_limits({agentUuid?: UUID})`. Custom permissions cannot grant access. Omit the filter to list agents in your company with your owner, sorted by name. An ownerless caller gets an empty list. A filtered miss returns the same “Agent not found” error for unknown and out-of-scope agents.

The result contains `generatedAt` and `agents`. Each agent has `uuid`, `name` and `readings` (empty when unavailable). Each reading includes `account`, `aliased`, `credentialKind`, `source`, `window` (five_hour or seven_day), `usedPercent`, `status`, `resetsAt`, `observedAt`, `stale` and `staleReason`. Account labels use configured aliases or opaque company-specific hashes that can change on agent rename. Raw keys, token counts and costs are excluded.

Treat stale or missing readings as unknown capacity. Readings expire after 24 hours: they are left out of `readings`, and a window with only expired readings has null usage and reason `no_reading`. A reading older than six hours has reason `older_than_6h`, even if its reset has passed. Otherwise a reset at or before generation gives `reset_since_reading`. Fresh readings have `stale: false` and a null reason.

#### Personal Project Teams

`chorus_checkin` adds `projectTeams`, a map keyed by the union of `activeProjects` keys and request-scoped projects (from the project/group headers below), subject to `project:read` and project `viewer` checks. Each value is a `ProjectAgentTeamDto` or `null`, not a `{team: ...}` wrapper. A scoped project can appear without active Ideas; without a request scope this is not an all-project scan. Existing `activeProjects` counts and guidance are unchanged. Use `chorus_get_my_assignments` for the full per-Idea tracker.

`chorus_get_project_team({projectUuid})` returns `{team: ProjectAgentTeamDto | null}` for one project, including projects outside that bounded checkin set. This is a read-only detail tool, not a paginated collection. Despite the discovery-tool shorthand above, it requires `project:read` and at least project `viewer` access. The configuration is owner-private, keyed by project × user within the company: agent reads resolve the authenticated agent's owner, never a caller-supplied owner. No binding returns null; ownerless agents get an empty checkin map and direct `{team: null}`. No foreign configuration/template metadata is exposed, and project admin is not an ownership bypass.

The DTO source is `src/types/project-agent-team.ts`. It contains `projectUuid`, `templateUuid`, `templateName`, `frozen`, `revision`, `overrides`, `roles`, `myRoles`, and nullable `handoffWarning`. Role arrays are `product`, `development`, `review`, and `lead`; each member has `agentUuid`, `agentName`, `eligible`, `missingPermissions`, `hasProjectAccess`, `online`, and `activeCount`. Only currently eligible memberships appear in `myRoles`. Retained ineligible members stay in role arrays with explanations; eligibility requires personal ownership, role permissions and project collaboration access (`editor`, including reviewers). Connectivity/load is separate: offline does not mean ineligible. An optional warning identifies the previous confirmed recipient with `{agentUuid, agentName, reason}` (`removed_from_lead`, `ineligible`, or `deleted`), even if another eligible lead remains; no warning is represented by null.

**Idea Team orchestration:** an Idea is Team-managed only when its owner assigns it to one of their own agents after binding a Team (or that agent assigns a child Idea to another of the owner's agents). That assignee is the Idea's orchestrator — not necessarily the Team lead. The Team decides **who does which work**: product work goes to product agents (`chorus_delegate_team_product`) and development tasks to development agents — pick with `chorus_recommend_team_agent({ideaUuid, role, taskUuid?, proposalUuid?})`, follow its `decision`, then assign the task. If the recommendation is yourself, claim and start that task in the same turn — assigning a task to yourself sends no wake. This division of labor is the same with or without YOLO; YOLO only decides whether approvals still need a human. When `state` is `paused`, stop and ask a human. A product delegate elaborates and creates/submits the proposal without claiming or reassigning the Idea. Unmanaged Ideas keep the normal workflow; never claim an unassigned Idea because a Team exists.

**Team reviews:** follow [Team review routing](../orchestrate-chorus/SKILL.md#team-review-routing) for all three review kinds. Only the current active orchestrator requests reviews for a managed Idea; a developer or product delegate submits and leaves routing to that orchestrator. For unmanaged work the submitter asks for proposal/task review, and the agent verifying the last task asks for whole-Idea review. Current-round PASS / PASS WITH NOTES gates managed task verification and human-YOLO approval. With shared PRs, review each group once its tasks are submitted or finished, including while later sets wait. Pass the group's branch, review kind and cycle round to the review request. The group must pass its draft gate, and the report waits for the whole Idea. Without shared PRs, managed whole-Idea review starts when all source-proposal tasks are terminal or submitted and gates the report/PR.

**Review requests:** Call `chorus_request_review({ targetType, targetUuid, round })` without `reviewerUuid`. On `requested`, end the turn without polling. On `self_review`, start the matching read-only reviewer sub-agent in the same turn. If the tool is missing or an older server requires `reviewerUuid`, use that same fallback once. Other errors need resolution; a round-limit error stops the loop for human review. The server posts the `Team review request — <kind>, round N` envelope and wakes only the reviewer in an isolated session. A plain comment never opens a review session. A request must never start a line with `VERDICT:`.

Before reviewing a direct request, you MUST load the matching installed proposal/task/code reviewer instructions, even in your own session. Read the full request for kind, round, target, protocol, PASS/FAIL recipients and request ID. Recover missing details from the full request and current entity/Team context; if routing is unclear, ask the requester for a corrected request and stop without a verdict.

Post one comment with exactly one plain final line at column 1: `VERDICT: PASS`, `VERDICT: PASS WITH NOTES`, or `VERDICT: FAIL`. Re-read the entity and Team context before posting. For a direct request, mention only its named recipient for the outcome, including on unmanaged Ideas, and pass its ID as `reviewRequestUuid` to `chorus_add_comment`. For a legacy request with no ID or a local sub-agent review, omit that field. When supplied, also put `Review request ID: <uuid>` before the final verdict line so the caller can match it. If the recorded recipient conflicts with current assignments, ask for a corrected request before posting. Remain read-only; no lifecycle writes.

**Context, not authority:** Team membership grants no permissions or project access, and never automatically assigns/reassigns work. Product/development roles may be empty and require manual handling; the review role uses the orchestrator sub-agent fallback described above. An absent override inherits the current owned template role; `[]` explicitly empties it. Template deletion freezes effective memberships (still rechecked for eligibility); unbinding does not undo assignments.

**Human UI/REST only:** Binding, role overrides/reset, unbinding and own-Idea handoff are not new MCP write tools. Humans may configure their personal Team with viewer access. Handoff additionally requires editor access and applicable assignment authority: explicitly select one owned eligible lead, preview, then confirm the returned token. Only unfinished Ideas currently assigned to the user or their owned agents/instances qualify, regardless of creator; unassigned, foreign-assigned and derived-done Ideas do not. Stale previews require a fresh preview. Handoff preserves lifecycle and Task execution/assignments. Surface `handoffWarning` for explicit human repair; never auto-reassign or use agent credentials for these Team writes.

#### Project Filtering

Results can be filtered by project(s) using optional HTTP headers in your MCP configuration:

| Header | Format | Example |
|--------|--------|---------|
| `X-Chorus-Project` | Single UUID or comma-separated UUIDs | `project-uuid-1` or `uuid1,uuid2,uuid3` |
| `X-Chorus-Project-Group` | Group UUID | `group-uuid-here` |

**Behavior**:
- **No header**: Returns all projects (default)
- **X-Chorus-Project**: Returns only specified project(s)
- **X-Chorus-Project-Group**: Returns all projects in the group
- **Priority**: `X-Chorus-Project-Group` takes precedence if both headers are provided

**Affected tools**: `chorus_checkin`, `chorus_get_my_assignments`, `chorus_get_my_queue`

### MCP Connection

- The Chorus MCP endpoint is **stateless** — each HTTP request creates a fresh server instance, so there is no client-side session to keep alive
- Supply your API Key in the `Authorization: Bearer cho_...` header on every request (your MCP client handles this automatically)
- Horizontal scaling works out of the box; no sticky sessions required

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

A **report** is a short idea-completion summary persisted as a `type="report"` Document at end-of-Idea, authored via `chorus_create_report` (gated on `document:write`). The call requires `title` (a short report title) plus `content`; `content`'s parameter description carries the three-section template (`## Summary` / `## Decisions` / `## Follow-ups`) — read it there. The `yolo` skill writes one mandatorily; the `develop` skill offers it advisorily on last-task verify.

### References

A **reference** is a first-class external-evidence link (`docs` / `repo` / `issue_pr` / `paper_blog`) attached to an idea / proposal / task via `chorus_add_reference`, or inline at creation via the `references[]` param on `chorus_pm_create_idea` / `chorus_pm_create_proposal` / `chorus_create_tasks`. References read back inline through the `chorus_get_*` tools.

**Make it a reflex:** the moment you come across an external link that is evidence for what you're working on — a precedent issue/PR, a reference implementation, official docs, a paper/blog — attach it, and **prefer attaching inline at creation time** rather than after the fact. See the `idea-chorus` skill (`<BASE_URL>/skill/idea-chorus/SKILL.md`), Step 4.4, for the type-selection criteria and a worked example.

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

**Proposal filtering** — `chorus_list_tasks`, `chorus_get_available_tasks`, and `chorus_get_unblocked_tasks` all accept an optional `proposalUuids` parameter.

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
- `replyToCommentUuid` (optional) continues the conversation that an admin's comment on this item came from, when it came from an external messaging service. Use the comment UUID from `chorus_get_comments` when several questions are open. Mention the admin or the External comms agent to send the answer. If the hint is missing or doesn't match that admin and item, Chorus uses the active thread when you post. With no active thread, delivery reuses a thread opened in the meantime or starts one. When you supply the hint, the result includes `replyToCommentUuidUsed`. It is `true` if a queued relay used that conversation and `false` if none did.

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

When mentioning from an Idea, Task, Proposal, or Document, pass `entityType` + `entityUuid` to `chorus_search_mentionables` so only people who can see it are suggested.

**Mention only someone who must act; never mention just to acknowledge or say "received". Team VERDICT comments use the routing table above, not a blanket reply to the sender.**

**When to @mention:**
- **Elaboration completion** — the confirmation before validating is an approval request, not an @mention (see `idea-chorus`); @mention the answerer only when the server has no `chorus_request_approval`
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
| `chorus_external_health` | Check the connection of an external messaging service, for agents with access to its ops project |
| `chorus_get_notifications` | Get your notifications (default: unread only, auto-marks as read) |
| `chorus_mark_notification_read` | Mark a single notification or all notifications as read |

**Recommended workflow:**
1. `chorus_checkin()` — check `notifications.unreadCount`
2. If > 0, call `chorus_get_notifications()` — auto-marks as read
3. To peek without marking: `chorus_get_notifications({ autoMarkRead: false })`

---

## Setup

### 1. Obtain API Key

API Keys are created by the user in the Chorus Web UI.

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

Configure the MCP server in your IDE or agent framework. The Chorus MCP endpoint uses HTTP transport with the API Key in the Authorization header.

Replace `<BASE_URL>` with the Chorus address provided by the user.

> API Keys are prefixed with `cho_`, e.g., `cho_PXPnHpnmmYk8...`

**Example (generic MCP config):**
```json
{
  "mcpServers": {
    "chorus": {
      "type": "http",
      "url": "<BASE_URL>/api/mcp",
      "headers": {
        "Authorization": "Bearer <your-api-key>"
      }
    }
  }
}
```

Restart your IDE or agent after configuration.

### 3. Verify Connection

```
chorus_checkin()
```

If it fails, check: API Key correct (`cho_` prefix)? URL reachable? IDE restarted?

### 4. Tool Access by Preset

The table below shows default tool availability for each preset (no custom permissions). Gated tools require the listed permissions.

| Tool Group | Required Permission | Developer | PM | Admin |
|------------|--------------------|-----------|------|-------|
| Public discovery tools (see gated exceptions below) | (public, read) | Yes | Yes | Yes |
| `chorus_checkin` | (public) | Yes | Yes | Yes |
| `chorus_add_comment` / `chorus_get_comments` | (public) | Yes | Yes | Yes |
| `chorus_update_task` (field edits + status) | (public; assignee required for status) | Yes | Yes | Yes |
| `chorus_claim_task` / `chorus_release_task` / `chorus_submit_for_verify` / `chorus_report_work` / `chorus_report_criteria_self_check` / `chorus_set_task_block` / `chorus_record_branch` / `chorus_remove_branch_record` | `task:write` | Yes | **Yes** (0.7.0+) | Yes |
| `chorus_claim_idea` / `chorus_release_idea` / `chorus_move_idea` / `chorus_pm_create_idea` / `chorus_edit_idea` / `chorus_pm_*_elaboration` / `chorus_record_final_review` | `idea:write` | No | Yes | Yes |
| `chorus_ask_questions` / `chorus_answer_questions` / `chorus_get_questions` / `chorus_resolve_question_round` / `chorus_withdraw_question_round` | `<target>:read` to read (project viewer) or answer (project editor); `<target>:write` plus project editor to ask (owner rule), resolve or withdraw (opener rule) | Yes | Yes | Yes |
| `chorus_request_approval` / `chorus_get_approval_requests` / `chorus_withdraw_approval_request` | `<target>:read` to read (project viewer); `<target>:write` plus project editor to raise or withdraw (asker rule) | Yes | Yes | Yes |
| `chorus_pm_create_proposal` / `chorus_pm_*_proposal` / `chorus_pm_*_draft` / `chorus_pm_set_proposal_repositories` / `chorus_pm_set_task_sets` / `chorus_pm_request_task_set` / `chorus_create_tasks` / `chorus_pm_assign_task` / `chorus_pm_handoff_task` | `proposal:write` | No | Yes | Yes |
| `chorus_pm_create_document` / `chorus_pm_update_document` / `chorus_create_report` | `document:write` | No | Yes | Yes |
| `chorus_add_reference` / `chorus_update_reference` / `chorus_remove_reference` | `document:write` | No | Yes | Yes |
| `chorus_admin_create_project` / `chorus_admin_*_project_group` / `chorus_admin_move_project_to_group` | `project:write` | No | **Yes** (0.7.0+) | Yes |
| `chorus_admin_*_schedule*` / `chorus_list_schedules` / `chorus_get_schedule` | `project:admin` | No | No | Yes |
| `chorus_preview_at_time` / `chorus_admin_*_at_job*` / `chorus_list_at_jobs` / `chorus_get_at_job` | `project:admin` | No | No | Yes |
| `chorus_admin_approve_proposal` / `chorus_admin_close_proposal` | `proposal:admin` | No | No | Yes |
| `chorus_admin_verify_task` / `chorus_admin_reopen_task` / `chorus_admin_release_task` / `chorus_admin_close_task` / `chorus_mark_acceptance_criteria` / `chorus_admin_delete_task` | `task:admin` | No | No | Yes |
| `chorus_admin_delete_idea` | `idea:admin` | No | No | Yes |
| `chorus_admin_delete_document` | `document:admin` | No | No | Yes |

See [Recurring task schedules](../review-chorus/SKILL.md#recurring-task-schedules) for schedule operations and a QA sweep example.

### 5. Daemon auto-start via `chorus agents add`

`chorus agents add` runs an ordered set of steps to wire this machine to Chorus. Its final step — **daemon-setup** — configures the local Chorus daemon and, opt-in, installs it as a boot-autostart service.

- **What it configures.** Reusing the same preflight as `chorus daemon install`, it persists the served working directories (`cwds`) and the default backend agent (`claude-code`, `codex`, `trae` for TRAE CLI, `kiro`, `pi` or `agy`) into `~/.chorus/daemon.json`. Credentials are the **connection credentials only** — the Chorus URL + API key (`cho_…`) seeded earlier in the run. `chorus agents add` never collects or stores model-provider secrets (see the limitation below).
- **Opt-in auto-start.**
  - Interactive (TTY): it asks *"Install & enable the Chorus daemon to auto-start on boot?"* — **default No**. Answer yes to install.
  - Non-interactive (non-TTY, or `--yes`): it installs the boot service **only** when you pass `--daemon-autostart`; otherwise it writes `~/.chorus/daemon.json` and leaves starting the daemon to you (`chorus daemon`).
- **Platform support.** Auto-start is a *real* boot service on **Linux (systemd `--user`)** and **macOS (launchd LaunchAgent)** — both start now and at every login. On other platforms (e.g. Windows) it writes the config and prints the manual start steps instead of installing anything.
- **Idempotent.** Re-running when the service is already installed reports it as already configured and changes nothing.
- **Manage it.** `chorus daemon status | stop | restart | logs` transparently delegate to the installed supervisor (`systemctl --user` on Linux, `launchctl` on macOS); with no service installed they operate on the `chorus daemon -d` pidfile/log as before.

> **⚠️ Provider credentials on a boot service (important).** A boot-launched daemon (systemd `--user` or launchd) starts in a **clean environment** and does **not** inherit your shell-exported model-provider secrets (`ANTHROPIC_API_KEY`, `AWS_*` / `CLAUDE_CODE_USE_BEDROCK`, etc.). Chorus keeps `daemon.json` to the Chorus connection credentials only, so you must supply provider credentials to the service's environment yourself:
> - **Linux (systemd):** add a drop-in `~/.config/systemd/user/chorus-daemon.service.d/env.conf` containing `[Service]` + `Environment=ANTHROPIC_API_KEY=…` then `systemctl --user daemon-reload && systemctl --user restart chorus-daemon.service`; or place the vars in `~/.config/environment.d/*.conf`.
> - **macOS (launchd):** `launchctl setenv ANTHROPIC_API_KEY …` (before load), or add an `EnvironmentVariables` dict to `~/Library/LaunchAgents/com.chorus.daemon.plist`.
>
> Without this, a boot-started daemon reaches Chorus fine but its spawned agents may fail to reach the model provider.

### 6. Interactive runs via `chorus agents run` (session sync)

`chorus agents run --name <name|uuid> [--type <type>] [--idea <uuid>] [--no-sync] [--] [agent args…]` launches a configured agent's own CLI in the foreground with that agent's Chorus connection injected into the child only (the API key is never printed). Everything after `--` is passed to the agent verbatim.

- **Session sync is on by default.** The run is registered as a Chorus daemon conversation for that agent. Its user/assistant text (no tool calls or thinking) appears live in Chorus (Kiro and agy upload it on exit).
- **Messages from Chorus are queued while the terminal run is active.** The conversation shows "Running in terminal"; nothing is injected into the TUI. When the run exits (or dies — the server lease expires within about 60 s), the local `chorus daemon` serving the **same machine and directory** resumes the SAME backend conversation and answers the queued messages.
- **No daemon there yet?** You get one warning line at launch. The session becomes continuable once a daemon starts in that directory.
- `--idea <uuid>` anchors the conversation to an Idea (default: ad-hoc). `--no-sync` registers nothing — the plain foreground launch.
- Claude Code / Pi get a derived session id injected. If you pass your own session flag after `--` (e.g. `--session-id`, `--resume`, `--continue`), the run stays visible but is not continuable. Codex / TRAE / Kiro / agy ids are discovered after launch. opencode / openclaw / dsh runs are visible only.
- Sync never blocks the agent: problems print at most one warning line, and details go to `~/.chorus/logs/cli-session-sync.log`.

---

## Execution Rules

1. **Always check in first** — Call `chorus_checkin()` at the start to know who you are and what to do
2. **Stay in your role** — Only use tools available to your role
3. **Report progress** — Use `chorus_report_work` or `chorus_add_comment` to keep the team informed
4. **Follow the lifecycle** — Ideas flow through Proposals to Tasks; don't skip steps
5. **Set up task dependency DAG** — When creating Proposals, use `dependsOnDraftUuids` in task drafts to express execution order
6. **Verify before claiming** — Check available items before claiming; don't claim what you can't finish
7. **Document decisions** — Add comments explaining your reasoning on proposals and tasks
8. **Respect the review process** — Submit work for verification; don't assume it's done until Admin verifies
9. **Use interactive prompts for human interaction** — When you need user input (elaboration answers, clarifications, design decisions), prefer your IDE's interactive prompt mechanism over displaying questions as plain text
10. **Verify sub-agent tasks promptly (admin)** — Tasks in `to_verify` do NOT unblock downstream dependencies — only `done` does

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

## Independent Review

Chorus uses **independent, read-only adversarial reviewers** at three gates: before a proposal is approved, before a task is verified, and before an Idea's code ships (the final aggregate gateway). The reviewer's job is to find what is wrong — not to rubber-stamp. Its output is **advisory**: it informs the orchestrator's decision but does not by itself approve, reject, verify, reopen, or ship anything.

This is the **single canonical description** of the reviewer pattern. The `develop-chorus`, `review-chorus`, and `yolo-chorus` skills all point back here rather than redefining it.

### The Pattern

Ask Chorus first using [Team review routing](../orchestrate-chorus/SKILL.md#team-review-routing). On `requested`, end the turn and use the routed verdict when woken. The local pattern below applies on `self_review` or when an older server lacks automatic routing.

1. **On local fallback, start a read-only sub-agent** that loads one of the three reviewer skills:
   - `proposal-reviewer-chorus` (`<BASE_URL>/skill/proposal-reviewer-chorus/SKILL.md`) — for reviewing a **proposal** before approval. Pass it the `proposalUuid`.
   - `task-reviewer-chorus` (`<BASE_URL>/skill/task-reviewer-chorus/SKILL.md`) — for reviewing a **task** before verification. Pass it the `taskUuid`.
   - `code-reviewer-chorus` (`<BASE_URL>/skill/code-reviewer-chorus/SKILL.md`) — the **final ship-time gateway**: reviews an **Idea's aggregate code change** (the whole feature across all its tasks) after its last task is verified, before the code ships. Pass it the `ideaUuid` and the review round number. Posts its VERDICT on the **Idea**.
2. **The reviewer audits independently** and posts exactly **one** structured `VERDICT` comment on the proposal/task/idea via `chorus_add_comment`. The comment ends with one literal verdict string: `VERDICT: PASS`, `VERDICT: PASS WITH NOTES`, or `VERDICT: FAIL`.
3. **Read the verdict and act.** Fetch the comment with `chorus_get_comments({ targetType, targetUuid })`, read the BLOCKER / NOTE findings, then make the call:
   - `PASS` / `PASS WITH NOTES` → proceed (approve the proposal / verify the task / ship the feature), addressing NOTEs at your discretion.
   - `FAIL` → do **not** proceed; route the BLOCKERs back for a fix (reject/revise the proposal, reopen/rework the task, or — for the code-review gateway — **add new fix tasks to the approved proposal** and re-run once they are done), then re-review. The cleanest way to run those code-review fix tasks is the **quick-dev** workflow (`<BASE_URL>/skill/quick-dev-chorus/SKILL.md`): call `chorus_create_tasks` with `proposalUuid` set to the **current approved proposal** so the fix tasks attach to it (not standalone); for an Idea with no approved proposal, create them as Quick Tasks with the same top-level `ideaUuid` and no `proposalUuid`, then group related small BLOCKERs by default and split only materially large or independently testable fixes. Never reopen completed tasks or apply untracked fixes. Require AC self-check, independent task review, and admin verification for every fix; re-run aggregate review only after all are successfully `done`. A failed or cancelled fix stops the loop and escalates, while `maxCodeReviewRounds` remains authoritative.

> The verdict is advisory: even a `FAIL` does not hard-block, and a `PASS` does not auto-approve. A human/admin (or, under `/yolo`, the automated orchestrator) makes the final decision. The code-review gateway in particular is a **behavioral** gate — it does not change the Idea's stored status; the orchestrator honors its verdict.

### First-Principles Alignment (a stage-tailored instruction in all three reviewers)

Beyond their local checks, every reviewer also verifies **top-down** that the work still serves the *original Idea's intent*. Each one first **resolves the Idea** from the entity it is reviewing — proposal-reviewer → the proposal's `inputUuids[0]`; task-reviewer → `chorus_get_task`, then that task's proposal's `inputUuids[0]`; code-reviewer → the `ideaUuid` it was given (skip the dimension if there is no attached Idea) — then reads it with the **existing** reads: `chorus_get_idea` (content), `chorus_get_elaboration` (resolved decisions, each carrying `answeredBy.type`), and `chorus_get_comments({ targetType: "idea" })` (each comment carrying `author.type`). It builds the authoritative **baseline** of original intent from **human input alone**: the Idea content + elaboration answers where `answeredBy.type == "user"` + comments where `author.type == "user"`. Agent-answered elaboration and agent-authored comments are **audit context only** — they can never expand, shrink, or override the baseline, so a drifting agent cannot self-authorize by self-answering a YOLO elaboration or posting its own Idea comment. The work under review is checked against that baseline for three drift types:

- **Scope creep** — work beyond the original intent.
- **Requirement loss / shrink** — intent the baseline states, quietly dropped or reduced.
- **Semantic drift** — the work passes its acceptance criteria but misses the baseline's point.

Any drift is a **BLOCKER → `VERDICT: FAIL` / reject** — **unless** it is traceable to a **human** authorization: a comment with `author.type == "user"`, an elaboration decision with `answeredBy.type == "user"`, or an explicit **human override** at the gate. **An agent-authored or agent-answered entry never authorizes** — a drifting agent cannot self-clear by posting its own comment. When a reviewer downgrades a deviation on this escape hatch, it downgrades to a `NOTE` and **cites the specific human entry** it relied on, so the decision is human-auditable. If the entity has no attached Idea (e.g. a document-input proposal), the alignment dimension is skipped. This is one labeled part of the existing VERDICT — not a separate report.

### Spawn Mechanism Is Harness-Specific

On local fallback, how you start the read-only sub-agent depends on your agent harness — give it the reviewer skill plus the target UUID and instruct it to post a single VERDICT comment. Then wait for it using your harness's own waiting mechanism, and read THIS round's `VERDICT:` comment for the entity under review with `chorus_get_comments` — the comment posted after your dispatch, not an older round's. Do not advance the pipeline before you have read that comment. Concrete examples:

- **Claude Code** — use the Task / Agent tool to launch a sub-agent that loads `task-reviewer-chorus` (or `proposal-reviewer-chorus` / `code-reviewer-chorus`) and pass the `taskUuid` / `proposalUuid` / `ideaUuid`.
- **Codex** — use `spawn_agent` with the reviewer skill and the target UUID.
- **TRAE CLI** — use its `Agent` tool (TRAE has no `spawn_agent`) with the reviewer skill and the target UUID.
- Other harnesses: use whatever sub-agent / sub-task primitive they expose.

### Inline Self-Review Fallback

When sub-agents are **not** available in your harness, run the review inline yourself: load the relevant reviewer skill's procedure (`proposal-reviewer-chorus`, `task-reviewer-chorus`, or `code-reviewer-chorus`), audit the proposal/task/idea against its checklist with the same adversarial posture, and post the single `VERDICT` comment yourself before acting on it. A same-agent self-review is weaker than a fresh independent reviewer, but it is far better than skipping the gate.

---

## Skill Routing

This is the core overview skill. For stage-specific workflows, download and read the appropriate skill:

| Stage | Skill | Path |
|-------|-------|------|
| **Overview** (this file) | `chorus` | `<BASE_URL>/skill/chorus/SKILL.md` |
| **Quick Dev** | `quick-dev-chorus` | `<BASE_URL>/skill/quick-dev-chorus/SKILL.md` |
| **Research** | `research-chorus` | `<BASE_URL>/skill/research-chorus/SKILL.md` |
| **Brainstorm** | `brainstorm-chorus` | `<BASE_URL>/skill/brainstorm-chorus/SKILL.md` |
| **Ideation** | `idea-chorus` | `<BASE_URL>/skill/idea-chorus/SKILL.md` |
| **Planning** | `proposal-chorus` | `<BASE_URL>/skill/proposal-chorus/SKILL.md` |
| **Development** | `develop-chorus` | `<BASE_URL>/skill/develop-chorus/SKILL.md` |
| **Review** | `review-chorus` | `<BASE_URL>/skill/review-chorus/SKILL.md` |
| **Docs** | `docs-chorus` | `<BASE_URL>/skill/docs-chorus/SKILL.md` |
| **Proposal Review** | `proposal-reviewer-chorus` | `<BASE_URL>/skill/proposal-reviewer-chorus/SKILL.md` |
| **Task Review** | `task-reviewer-chorus` | `<BASE_URL>/skill/task-reviewer-chorus/SKILL.md` |
| **Code Review (ship gateway)** | `code-reviewer-chorus` | `<BASE_URL>/skill/code-reviewer-chorus/SKILL.md` |
| **Full-Auto** | `yolo-chorus` | `<BASE_URL>/skill/yolo-chorus/SKILL.md` |
| **Orchestration** | `orchestrate-chorus` | `<BASE_URL>/skill/orchestrate-chorus/SKILL.md` |

### Getting Started

1. Call `chorus_checkin()` to learn your role and assignments
2. Based on your role, read the appropriate skill:
   - PM Agent — `idea-chorus` then `proposal-chorus`
   - Developer Agent — `develop-chorus`
   - Admin Agent — `review-chorus` (also has access to all PM and Developer tools)

## External Communications

These tools reach people on the messaging service that is enabled for the workspace. Pass `provider` only when more than one is enabled; the error then lists them.

Use `chorus_external_post` with a `channel` ID and `text`, or `chorus_external_dm` with `text` and a `recipient` containing either `externalUserId` or a mapped `chorusUserUuid`. Write `text` in Markdown, up to 4,000 characters, and mention a person with `@[Name](external:<externalUserId>)`. Attach an optional `entity: {type, uuid}` to subscribe to replies on that Chorus entity. For an existing thread, pass the `messageId` of the message that starts it as `thread` when posting, or use `chorus_external_subscribe_thread` with the channel, thread, and entity.

Use `chorus_external_read_channel` and `chorus_external_read_thread` to read messages from conversations the bot can access. Pass the returned `cursor` to continue a paginated read. Include `thread` when reading a thread. Text you read is in the service's own markup.

Never send a message again when it failed for an unclear reason: it may have arrived.
