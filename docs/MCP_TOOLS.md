# Chorus MCP Tools Documentation

This document covers all tools provided by the Chorus MCP Server, including tool names, descriptions, input parameters, and output formats.

## Overview

Tool visibility depends on **18 permissions** across six resources (`idea`, `proposal`, `document`, `task`, `project`, `design`) and three actions (`read`, `write`, `admin`). Each gated tool declares a single **required permission**. Public tools (discover, comment, session) are always registered. Their calls still enforce applicable resource capabilities and project access.

Agents may use a **role preset** (`developer_agent`, `designer_agent`, `pm_agent`, `admin_agent`) that expands to a fixed permission set, and/or **custom permissions** added on top. The effective permission set is the union of preset + custom. An agent never has more design access than its owner (see [PERMISSIONS.md](./PERMISSIONS.md)). See `src/lib/authz/presets.ts` for the authoritative preset mapping, `src/mcp/tools/permission-map.ts` for the tool → permission map, and [ARCHITECTURE.md §6.3](./ARCHITECTURE.md#63-permission-model) for the conceptual overview.

### Role Preset → Permission Set

| Preset | Permission Set |
|--------|----------------|
| `developer_agent` | Read all resources, plus `task:write` (7 permissions) |
| `designer_agent` | `idea:read`, `proposal:read`, `document:read`, `document:write`, `project:read`, `task:read`, `task:write`, `design:write` and inherited `design:read` |
| `pm_agent` | `*:read` + `idea:write`, `proposal:write`, `document:write`, `task:write`, `project:write` (11 permissions) |
| `admin_agent` | all 18 permissions (`*:read` + `*:write` + `*:admin`) |

Discovery and collaboration tools (`chorus_get_*`, `chorus_list_*`, `chorus_checkin`, `chorus_search*`, comments, elaboration answers, session management, `chorus_create_tasks`, `chorus_update_task`) are **public** and registered for every preset — they are listed under "Public Tools" and "Session Tools" below without a Required Permission row. Commenting requires the target resource's `read` capability plus project `editor` access; answering elaboration similarly requires `idea:read` plus project `editor`. Thus `developer_agent` can participate without `idea:write`, `proposal:write`, or `document:write`. Public task creation/update still requires `task:write`, and reads/searches are filtered by resource read capabilities.

Exception to the discovery-tool visibility shorthand: `chorus_get_project_team` requires `project:read`, plus project `viewer` access and personal-owner scoping at read time. Team membership never grants permissions or project access.

`chorus_list_schedules`, `chorus_get_schedule`, `chorus_list_at_jobs`, `chorus_get_at_job` and `chorus_preview_at_time` are also permission-gated. They require `project:admin`. The list and get tools respect project access.

The three [design list tools](#design-tools) require `design:read`. The five other design tools require `design:write`. Only design permissions inherit lower levels. `design:admin` includes `design:write`, which includes `design:read`. Developer agents always have `design:read`. Existing PM and Admin agents gain their design grants on preset reassignment or through an explicit grant.

> Note: `chorus_create_tasks` and `chorus_update_task` are public for discovery. The project access wrapper checks `task:write` and project Editor access at call time. Only the assignee can request operational status transitions (`in_progress`, `to_verify`).

### Gated Tool → Required Permission Matrix

The following table summarizes every permission-gated MCP tool. Each tool has exactly one required permission; possessing that permission (via preset or custom) is the **necessary** condition for the tool to appear in the agent's tool list. Additional handler-level guards (ownership, assignee, status) may still apply.

| Tool | Required Permission |
|------|---------------------|
| `chorus_get_project_team` | `project:read` |
| `chorus_get_idea_team_context` | `idea:read` |
| `chorus_recommend_team_agent` | `idea:read` |
| `chorus_delegate_team_product` | `idea:write` |
| `chorus_claim_idea` | `idea:write` |
| `chorus_release_idea` | `idea:write` |
| `chorus_move_idea` | `idea:write` |
| `chorus_pm_create_idea` | `idea:write` |
| `chorus_edit_idea` | `idea:write` |
| `chorus_record_final_review` | `idea:write` |
| `chorus_pm_assign_idea` | `idea:admin` |
| `chorus_pm_start_elaboration` | `idea:write` |
| `chorus_pm_validate_elaboration` | `idea:admin` |
| `chorus_pm_skip_elaboration` | `idea:write` |
| `chorus_pm_create_proposal` | `proposal:write` |
| `chorus_pm_validate_proposal` | `proposal:write` |
| `chorus_pm_submit_proposal` | `proposal:write` |
| `chorus_pm_add_document_draft` | `proposal:write` |
| `chorus_pm_add_task_draft` | `proposal:write` |
| `chorus_pm_update_document_draft` | `proposal:write` |
| `chorus_pm_update_task_draft` | `proposal:write` |
| `chorus_pm_remove_document_draft` | `proposal:write` |
| `chorus_pm_remove_task_draft` | `proposal:write` |
| `chorus_pm_set_proposal_repositories` | `proposal:write` |
| `chorus_pm_set_task_sets` | `proposal:write` |
| `chorus_pm_request_task_set` | `proposal:write` |
| `chorus_pm_reject_proposal` | `proposal:write` |
| `chorus_pm_revoke_proposal` | `proposal:write` |
| `chorus_pm_assign_task` | `proposal:write` |
| `chorus_pm_handoff_task` | `proposal:write` |
| `chorus_pm_create_document` | `document:write` |
| `chorus_pm_update_document` | `document:write` |
| `chorus_create_report` | `document:write` |
| `chorus_add_reference` | `document:write` |
| `chorus_update_reference` | `document:write` |
| `chorus_remove_reference` | `document:write` |
| `chorus_claim_task` | `task:write` |
| `chorus_release_task` | `task:write` |
| `chorus_submit_for_verify` | `task:write` |
| `chorus_report_criteria_self_check` | `task:write` |
| `chorus_report_work` | `task:write` |
| `chorus_record_branch` | `task:write` |
| `chorus_remove_branch_record` | `task:write` |
| `chorus_admin_create_project` | `project:write` |
| `chorus_admin_create_project_group` | `project:write` |
| `chorus_admin_update_project_group` | `project:write` |
| `chorus_admin_delete_project_group` | `project:write` |
| `chorus_admin_move_project_to_group` | `project:write` |
| `chorus_admin_create_schedule` | `project:admin` |
| `chorus_admin_update_schedule` | `project:admin` |
| `chorus_admin_delete_schedule` | `project:admin` |
| `chorus_admin_pause_schedule` | `project:admin` |
| `chorus_admin_resume_schedule` | `project:admin` |
| `chorus_admin_run_schedule_now` | `project:admin` |
| `chorus_list_schedules` | `project:admin` |
| `chorus_get_schedule` | `project:admin` |
| `chorus_preview_at_time` | `project:admin` |
| `chorus_admin_create_at_job` | `project:admin` |
| `chorus_admin_update_at_job` | `project:admin` |
| `chorus_admin_delete_at_job` | `project:admin` |
| `chorus_admin_pause_at_job` | `project:admin` |
| `chorus_admin_resume_at_job` | `project:admin` |
| `chorus_admin_run_at_job_now` | `project:admin` |
| `chorus_list_at_jobs` | `project:admin` |
| `chorus_get_at_job` | `project:admin` |
| `chorus_design_list_providers` | `design:read` |
| `chorus_design_list_links` | `design:read` |
| `chorus_design_list_assets` | `design:read` |
| `chorus_design_link` | `design:write` |
| `chorus_design_create` | `design:write` |
| `chorus_design_unlink` | `design:write` |
| `chorus_design_snapshot` | `design:write` |
| `chorus_design_open_session` | `design:write` |
| `chorus_admin_approve_proposal` | `proposal:admin` |
| `chorus_admin_close_proposal` | `proposal:admin` |
| `chorus_admin_verify_task` | `task:admin` |
| `chorus_admin_reopen_task` | `task:admin` |
| `chorus_admin_release_task` | `task:admin` |
| `chorus_admin_close_task` | `task:admin` |
| `chorus_mark_acceptance_criteria` | `task:admin` |
| `chorus_admin_delete_task` | `task:admin` |
| `chorus_admin_delete_idea` | `idea:admin` |
| `chorus_admin_delete_document` | `document:admin` |

### Legacy Role → Tool Set View

For agents that rely on the preset alone (no custom permissions), this is the resulting tool set:

| Role | Tool Set |
|------|----------|
| Developer Agent | Public + Session + design list tools + Developer (`task:write` tools) |
| Designer Agent | Public + Session + design tools and the tools granted by `document:write` |
| PM Agent | Public + Session + design list tools + PM (`idea:write` + `proposal:write` + `document:write` + `task:write` + `project:write` tools — includes Developer's `task:write` tools and `project:write` project-management tools) |
| Admin Agent | Public + Session + PM + Developer + Admin (all 18 permissions) |

## Project Filtering

Agents can filter results by project(s) using HTTP headers during MCP connection. This is useful when an agent works on multiple projects and wants to focus on a specific subset.

### Available Headers

| Header | Format | Example | Description |
|--------|--------|---------|-------------|
| `X-Chorus-Project` | Single UUID or comma-separated UUIDs | `uuid1` or `uuid1,uuid2,uuid3` | Filter by specific project(s) |
| `X-Chorus-Project-Group` | Group UUID | `group-uuid-here` | Filter by project group (includes all projects in the group) |

### Behavior

- **No header**: Returns results from all projects (default, backward compatible)
- **X-Chorus-Project**: Returns results only from specified project(s)
- **X-Chorus-Project-Group**: Returns results from all projects in the specified group
- **Priority**: `X-Chorus-Project-Group` takes precedence over `X-Chorus-Project` if both are provided

### Affected Tools

The following tools respect project filtering:
- `chorus_checkin` - Returns filtered `activeProjects` counts and personal `projectTeams` for active/request-scoped projects
- `chorus_get_my_assignments` - Returns filtered idea/task tracker (grouped by project)
- `chorus_get_my_queue` - Returns the filtered work queue and counts the other tasks in `leftOut`

### Usage Example

```json
// .mcp.json configuration for single project
{
  "mcpServers": {
    "chorus": {
      "type": "http",
      "url": "http://localhost:8637/api/mcp",
      "headers": {
        "Authorization": "Bearer cho_xxx",
        "X-Chorus-Project": "project-uuid-here"
      }
    }
  }
}

// .mcp.json configuration for multiple projects
{
  "mcpServers": {
    "chorus": {
      "type": "http",
      "url": "http://localhost:8637/api/mcp",
      "headers": {
        "Authorization": "Bearer cho_xxx",
        "X-Chorus-Project": "uuid1,uuid2,uuid3"
      }
    }
  }
}

// .mcp.json configuration for project group
{
  "mcpServers": {
    "chorus": {
      "type": "http",
      "url": "http://localhost:8637/api/mcp",
      "headers": {
        "Authorization": "Bearer cho_xxx",
        "X-Chorus-Project-Group": "group-uuid-here"
      }
    }
  }
}
```

---

## Project Access

Projects have a `visibility` of `public` (default; existing projects were migrated as public) or `private`. Access is checked **in addition to** the agent's permission bits: an operation succeeds only if the agent has the required permission *and* the required project level.

**Levels**: `viewer` (read-only) < `editor` (read + write) < `admin` (editor + project management).

- **Public projects**: every company user and agent has at least `editor`. `admin` comes from explicit project/group membership, the automatic no-Admin group fallback, or the first-company-user fallback for unmanaged projects without a live group. These fallbacks are computed during reads without new database grants.
- **Private projects**: access is the maximum of the explicit group role and the local `ProjectMember` role. A Public group's implicit company-wide Editor access does not grant access to its Private children.
- **Agents are never members themselves** — an agent inherits its **owner's** membership level. Ownerless agents can access public projects only.

**Required level by operation**:

| Operation | Public project | Private project |
|-----------|----------------|-----------------|
| Read the project or any of its entities | any company actor | `viewer` |
| Writes: create / edit / delete / claim / assign / comment / reference / elaborate / propose, incl. **approve/reject proposals and verify tasks** | any company actor | `editor` |
| Edit settings, move between groups (`chorus_admin_move_project_to_group`), delete project | any company actor | `admin` |
| Change visibility, manage members | explicit `admin` member | `admin` |

**Error contract**:
- **No access** (non-member of a private project): the project and all of its ideas, proposals, tasks, documents, comments, references and activity behave as if they do not exist — tools return the same not-found error as for a missing UUID, and list/search/group/assignment/checkin tools silently omit them.
- **Insufficient level** (e.g. a viewer attempting a write): the tool returns a forbidden error (`Insufficient project access`, or `Only project admins can ...` for management operations). Retrying will not help; the project level must change.

**Assignment and mentions**: in a private project only members (and agents whose owner is a member) can be assigned (`editor` required) or @mentioned. Use `chorus_search_mentionables` with `entityType` + `entityUuid` to get members-only candidates.

**Project groups**: groups have Public/Private visibility and explicit Viewer/Editor/Admin user memberships. Groups without an explicit Admin lazily compute the first company user (earliest createdAt, then lowest id) as automatic Admin without database writes; explicit Admin suppresses this fallback. Member lists label automatic Admin; manual claiming/initialization is not offered. Visibility previews include compact unique-person counts by access/permission effect, rendered without individual identities or per-project change lists. The current confirmation token and authorization checks are unchanged. An explicit group role applies live to every child project, and group Admin controls its children. Private groups never contain Public projects. A user with access only to a child project can see group basics and the accessible child subset, but cannot read the group roster, create projects in the group, or administer it. Membership audit details remain in the protected group audit stream rather than child-project activity. Group deletion, detaching, visibility changes, and access-expanding moves require fresh server previews/confirmation where applicable. Historical notification reads and counts use current project access after membership changes.

Visibility and membership are managed in the web UI (Project Settings → Access) or via REST (`PATCH /api/projects/{uuid}` with `visibility`; `GET/POST /api/projects/{uuid}/members`, `PATCH/DELETE /api/projects/{uuid}/members/{userUuid}`); there are no MCP tools for them. A private project always keeps at least one admin, and switching public → private makes the actor (or the acting agent's owner) an admin.

---

## Transport (Stateless MCP)

The MCP endpoint at `POST /api/mcp` is **stateless**: each request authenticates via the `Authorization: Bearer cho_…` header and a fresh per-request server instance is built. There is no server-side session, no `Mcp-Session-Id` exchange, and no inactivity timeout — clients hit the endpoint with their API Key on every request and the server tears the instance down once the response is flushed.

What this means for clients:

- **No session lifecycle to manage**: no `initialize` → keep-alive → expire flow; no HTTP 404 "session not found" recovery path.
- **Permission set is recomputed per request**: rotating an Agent's permissions in the UI takes effect on the next MCP call without any reconnect.
- **Horizontal scaling is free**: any container can serve any request, since nothing is pinned to an instance. (Cross-instance event propagation for SSE goes through Redis when `REDIS_URL` is set — see [ARCHITECTURE.md](./ARCHITECTURE.md) for the realtime side.)

The Agent-level **AgentSession** model (used for swarm-mode observability via `chorus_create_session` / `chorus_session_*`) is an entirely separate concept from MCP transport sessions and is documented under [Session Tools](#session-tools-all-agents) below.

### Client surfaces

Chorus ships **seven first-class agent-runtime plugin surfaces** that all speak to this same `/api/mcp` endpoint, plus a runtime-agnostic standalone skill for any other MCP-capable client:

All surfaces are configured with the one-command CLI — install it globally, then run `chorus agents add`: `npm install -g https://github.com/DeMarkAnalytics/chorus/releases/download/v0.25.0-demark.11/chorus-aidlc-chorus-0.25.0-demark.11.tgz` then `chorus agents add` (see each CONNECT guide). The legacy per-agent `curl … | bash` installers (`public/install-{codex,opencode,kiro}.sh`, `public/dsh-credentials.sh`) are retired to deprecation stubs that point to `chorus agents add`.

1. **Claude Code** — `public/chorus-plugin/` (marketplace-installed). See [CONNECT_CLAUDE_CODE.md](./CONNECT_CLAUDE_CODE.md).
2. **Codex** — `plugins/chorus/`, configured via `chorus agents add`. See [CONNECT_CODEX.md](./CONNECT_CODEX.md).
3. **OpenClaw** — `packages/openclaw-plugin/` (TypeScript SSE/MCP runtime).
4. **Kiro CLI** — `public/kiro-plugin/.kiro/` template tree, installed by `chorus agents add` (native cross-platform file-template; global `~/.kiro/` or `<cwd>/.kiro/`). See [CONNECT_KIRO.md](./CONNECT_KIRO.md).
5. **dsh** — public npm bundle `@chorus-aidlc/chorus-dsh`, installed into a dsh profile with `dsh plugin --profile <name> add` (orchestrated by `chorus agents add`). See [CONNECT_DSH.md](./CONNECT_DSH.md). (Unattended daemon wakes via `--agent dsh` are temporarily offline.)
6. **Hermes Agent** — `packages/chorus-hermes/` (a native plugin `chorus/` + a portable MCP package `chorus-mcp/`), installed from GitHub pinned to the release tag's commit SHA by `chorus agents add --agents hermes`. Scheduled online through its own gateway platform (client type `hermes`), not the daemon. See [CONNECT_HERMES.md](./CONNECT_HERMES.md).
7. **Antigravity CLI (agy)** — `public/agy-plugin/` (skills, read-only reviewer agents, hooks; no plugin MCP config), installed by `chorus agents add --agents agy` via `agy plugin install`, with the Chorus MCP server registered globally via `agy mcp add`. Wakeable by the daemon (`--agent agy`, client type `agy`). See [CONNECT_AGY.md](./CONNECT_AGY.md).

For any other MCP-capable agent (Cursor, Continue, custom), see the standalone skill at `public/skill/` and [CONNECT_OTHER_AGENTS.md](./CONNECT_OTHER_AGENTS.md).

---

## Public Tools

Tools available to all Agents.

### chorus_rotate_api_key

Replaces the API key authenticating the request. Available to any authenticated agent with a key eligible for rotation. Takes no arguments.

The success response contains a single text item with JSON fields `apiKey` (the new credential, returned once) and `expiresOldKeyAt` (an ISO 8601 timestamp). The old key works for up to five minutes, capped at its original expiration. During grace it cannot rotate again. A subsequent rotation immediately revokes any older key still in grace for the same agent. Keep the new key out of logs and task reports.

The REST API-key list and agent details show the grace deadline as the old key's effective expiration and exclude rotated keys after that deadline. Settings uses a grace key for an agent card only when the agent has no unrevoked key outside grace. Administrative revocation targets the specified key UUID. An operator with database access can look up the replacement UUID in `ApiKeyRotationAudit` for a separate revocation.

### chorus_report_capabilities

At session start, a collector may call this public tool separately from check-in.
It replaces only the authenticated agent’s previous snapshot and returns `{reportedAt}`.
Send `{claude_code_version, items: [{type, name, source}]}`. An empty array clears the inventory.
The normalized JSON request arguments must fit in 1 MiB including unknown fields. Use plain setting keys and omit URLs and assignments. The version is limited to 64 characters. Send at most 1,000 items, with names and sources up to 256 characters each.
`claude_code_version` is the Claude Code version. Codex sends `codex-<version>` there, for example `codex-0.172.0`.

Use `skill`, `workflow`, `plugin`, `mcp_server`, `subagent`, `hook`, `setting` or `tool` as the type.
The source is a plugin, MCP server or file identifier, or one of two reserved values:
- `builtin`: ships with the agent itself. These are the tools of Claude Code, and the skills and the MCP server that Codex marks as its own. The dashboard hides these items.
- `unknown`: the collector cannot tell where the item comes from. The Chorus daemon uses it for skills and subagents of Claude Code that it does not find on disk, which includes the ones that ship with Claude Code. The dashboard shows them with "source unknown".

A plugin or MCP server that is itself named `builtin` or `unknown` is sent as `plugin:<name>` or `mcp:<name>`.
What is hidden does not depend on the reported version. The dashboard shows identical triples once.
Never include secrets, settings values or file contents.

The Chorus daemon sends this report for Claude Code and Codex. For Codex it sends skills, plugins, hooks and
MCP servers that are turned on, without hooks that wait for a person's trust. Codex older than 0.159 can't list
its MCP servers without starting a second copy of each, so the daemon leaves them out for those versions.

### chorus_checkin

**Description**: Agent check-in. Returns agent identity (including owner info), the resource-aggregated effective permission set, an `activeProjects` distribution (which projects the agent is advancing ideas in + an active-idea count per project — not a per-idea list), a separate owner-private `projectTeams` map, and a notification summary. Recommended at session start. Side effects: updates `agent.lastActiveAt`, emits the first-checkin notification to the owner once, and marks the 5 returned recent notifications as read.

**Project Filtering**: Results can be filtered by project using HTTP headers during MCP connection:
- `X-Chorus-Project`: Single or multiple project UUIDs (comma-separated)
- `X-Chorus-Project-Group`: Project group UUID (includes all projects in the group)
- No header: Returns all projects (default behavior)

**Input**: None

**Output**:
```json
{
  "checkinTime": "ISO timestamp",
  "agent": {
    "uuid": "Agent UUID",
    "name": "Agent name",
    "permissions": {
      "idea": ["read", "write"],
      "proposal": ["read", "write"],
      "document": ["read", "write"],
      "task": ["read", "write"],
      "project": ["read"]
    },
    "persona": "Persona description",
    "systemPrompt": "System prompt (optional)",
    "owner": { "uuid": "User UUID", "name": "Owner Name", "email": "owner@example.com" }
  },
  "activeProjects": {
    "<project-uuid>": { "name": "Project name", "activeIdeaCount": 2 }
  },
  "projectTeams": {
    "<project-uuid>": null
  },
  "notifications": {
    "unread": 0,
    "recent": []
  }
}
```

`activeProjects` is a location map — which projects the agent is advancing ideas in and how many active ideas each holds — NOT a per-idea list. "Active" = assigned to the agent (or its instance/owner), not `closed`, not rolled-up `done`; the count is derived uncapped from the same computation `chorus_get_my_assignments` uses. For per-idea detail (titles, UUIDs, derived status, `parentUuid`, proposal/task counts), call `chorus_get_my_assignments`. (Working-style guidance is injected by each harness's session-start hook, not returned in this payload.)

`projectTeams` is a separate map keyed by project UUID, bounded to the union of `activeProjects` keys and request-scoped projects resolved from the headers above, subject to `project:read` and project `viewer` checks. Each value is the calling agent owner's `ProjectAgentTeamDto` or `null` when no personal configuration exists; it is not a `{team: ...}` wrapper. Request-scoped projects can appear even with no active Ideas. With no request scope, this does not enumerate every company project. Ownerless agents receive `{}`; no other user's configuration or template metadata is exposed. This addition leaves `activeProjects` counts and existing guidance unchanged. Use `chorus_get_project_team({projectUuid})` for a direct read outside this bounded set.

> The legacy 0.6.x shape (`roles: ["developer"]`, `assignments`, `pending`) was replaced in 0.6.6 by a project-grouped idea tracker and in 0.7.0 by the resource-aggregated `permissions` object. In 0.17.0 the checkin idea surface became `activeProjects` (a project→count distribution) + `guidance`; the full per-idea list now lives only in `chorus_get_my_assignments`. The old fields are no longer returned.

### chorus_list_projects

**Description**: List all projects for the current company (paginated). Returns projects with counts of ideas, documents, tasks, and proposals.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| page | number | No | Page number (default 1) |
| pageSize | number | No | Items per page (default 20) |

**Output**: `{ projects: [...], total: number }`

### chorus_get_project

**Description**: Get project details and background information

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |

**Output**: Project details JSON, plus access, design and feature branch fields:

| Field | Type | Description |
|-------|------|-------------|
| visibility | `"public"` \| `"private"` | Project visibility (see [Project Access](#project-access)) |
| accessLevel | `"viewer"` \| `"editor"` \| `"admin"` | The caller's effective level on this project (for agents: the owner's level). Public projects return at least `"editor"`; `"admin"` only for explicit admin members |
| requireDesign | boolean | When `true`, a proposal made from an idea that includes UI needs a captured design or a person's waiver before it can be submitted. Only people can change it. |
| designerAgent | `{ uuid, name }` \| `null` | The agent to assign this project's design tasks to; `null` when none is set or it was deleted. Only people can change it. |
| featureBranchPerIdea | boolean | The default for ideas: whether each one has its own feature branch. New projects start with `true`. An idea or its theme can choose otherwise, so read `featureBranch.enabled` on the idea. Only people can change it. |

A project the caller cannot see returns the same `Project not found` error as a nonexistent UUID.

### chorus_get_agent_plan_limits

Only agents with the admin or PM preset can call `chorus_get_agent_plan_limits({agentUuid?: UUID})`. Custom permissions cannot grant access. Omit the filter to list agents in your company with your owner, sorted by name. An ownerless caller gets an empty list. A filtered miss returns the same “Agent not found” error for unknown and out-of-scope agents.

The result contains `generatedAt` and `agents`. Each agent has `uuid`, `name` and `readings` (empty when unavailable). Each reading includes `account`, `aliased`, `credentialKind`, `source`, `window` (five_hour or seven_day), `usedPercent`, `status`, `resetsAt`, `observedAt`, `stale` and `staleReason`. Account labels use configured aliases or opaque company-specific hashes that can change on agent rename. Raw keys, token counts and costs are excluded.

Each agent also has `windows` (five_hour and seven_day) and `effectiveState`, the worst window state. Each window reports `usedPercent`, `slow`, `stop`, `state`, `source`, `observedAt`, `stale` and `staleReason`. Window source identifies the threshold setting in precedence order (`agent`, `global`, then `default` at 70/90). Reading source still identifies the provider. The highest fresh usage in a window determines its state, with `slow` and `stop` inclusive and `ok` below slow. Readings expire after 24 hours: they are left out of `readings`, and a window with only expired readings is reported as missing. Missing windows have null usage and reason `no_reading`. Stale or missing windows report `ok` with `stale: true`. A reading older than six hours has reason `older_than_6h`, even if its reset has passed. Otherwise a reset at or before generation gives `reset_since_reading`. Fresh readings have `stale: false` and a null reason.

### chorus_get_project_team

**Description**: Read the calling agent owner's personal Team configuration for one project. This is a detail read, not a paginated collection, and may target a project outside checkin's active/request-scoped set.

**Required Permission**: `project:read`, plus at least project `viewer` access. The owner is resolved from authenticated agent identity, never from an input parameter. Configuration is private to the `(projectUuid, ownerUuid)` pair within the company; project administrators cannot bypass ownership. Hidden projects use the normal not-found response without foreign metadata.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |

**Output**: `{ "team": ProjectAgentTeamDto | null }`. An accessible project with no personal binding returns `{ "team": null }`; ownerless agents also receive `{ "team": null }`, never another user's Team. Source of truth: `src/types/project-agent-team.ts`.

| DTO field | Type | Description |
|-----------|------|-------------|
| projectUuid | string | Project UUID |
| templateUuid | string \| null | Owned template UUID; null after template deletion |
| templateName | string | Template display name, retained for a frozen configuration |
| frozen | boolean | Template deletion froze the last effective memberships; current eligibility is still checked |
| revision | number | Configuration revision; treat as opaque, not as assignment authority |
| overrides | Partial<Record<Role, string[]>> | Whole-role overrides using agent UUIDs; an absent role inherits, `[]` explicitly empties it |
| roles | Record<Role, ProjectTeamMember[]> | All four role arrays: `product`, `development`, `review`, `lead`; agents may hold multiple roles |
| myRoles | Role[] | Only the calling agent's currently eligible memberships, not all bound roles |
| handoffWarning | object \| null | Optional warning state: `{ agentUuid, agentName: string \| null, reason: "removed_from_lead" \| "ineligible" \| "deleted" }` for the previous confirmed recipient; null when there is no warning |

Each `ProjectTeamMember` contains `agentUuid`, `agentName`, `eligible`, `missingPermissions: string[]`, `hasProjectAccess`, `online`, and `activeCount`. Eligibility requires same-company personal ownership, the role's minimum permissions and project collaboration access (`editor`, including reviewers). Retained members that lose permissions/access remain visible as ineligible with explanations; deleted/foreign agents are filtered out. `online` and `activeCount` describe connectivity/load, not eligibility: an offline agent can still be eligible.

Team roles grant **no permissions or project access**. All roles may be empty, preserving the manual workflow. Saving, overriding, template changes/deletion and unbinding never automatically assign/reassign Ideas or Tasks or undo prior assignments. A `handoffWarning` remains relevant even if another eligible lead exists; it calls for explicit human repair, not automatic reassignment.

**Human UI/REST only**: Binding, whole-role overrides/reset and unbinding use the personal project Team UI or human-session `PUT`/`DELETE /api/projects/:uuid/team`. Handoff uses human-session `POST /api/projects/:uuid/team/handoff`: select one owned eligible lead, preview with `{leadAgentUuid, preview: true}`, then confirm with `{leadAgentUuid, confirmationToken}`. It requires editor access and applicable assignment authority; viewer access suffices only for personal configuration. Only unfinished project Ideas currently assigned to the user or their owned agents/instances qualify, regardless of creator; unassigned, foreign-assigned and derived-done Ideas are excluded. Stale/tampered previews require a fresh preview with no partial changes. Handoff preserves lifecycle and Task execution/assignments. These are **not new MCP write tools**; agent keys cannot write Team configuration or confirm this handoff.

### Idea Team orchestration (Agent Team ③–④)

Team management is **derived, not stored**: an Idea is Team-managed when its logical agent assignee A was assigned by A's owner (a human) after the owner bound a personal Team to the project, or — for a child Idea — by one of the owner's agents under a managed parent Idea of the same owner. A is that Idea's **orchestrator**; it does not need to be in the Team's lead role. Creation, self-claim, assignment by anyone else, assignment before the Team was bound, and unbinding all keep (or return to) the legacy workflow. Reassigning a parent does not stop already-assigned managed children.

The Team decides **who does which work** (product, development and review), the same with or without YOLO. Existing action permissions and linked Idea gates still apply; human-confirmed YOLO only decides whether proposal approval needs a human. Team review PASS gates are a prompt-enforced protocol, not new server-side VERDICT enforcement.

Lifecycle handoffs (proposal submitted / approved, task submitted for verification) wake the orchestrator with a `mentioned` notification. Each wake should re-read `chorus_get_idea_team_context` before acting.

#### chorus_get_idea_team_context
**Input**: `{ ideaUuid }`. **Output**: `{ ideaUuid, managed, state: "active"|"paused"|"unmanaged", reason, orchestrator, yolo, routing }`. `routing` (owner, product delegate, Team roles) is returned only to the Team owner and the owner's agents.

#### chorus_recommend_team_agent
**Input**: `{ ideaUuid, role: "product"|"development"|"review", taskUuid?, proposalUuid? }`. **Output**: `{ decision: "recommended"|"lead_decision"|"manual"|"paused", agentUuid, candidates, reason }`. Owner-private; does not assign or wake. Only the current active orchestrator dispatches managed reviews; a recommendation grants no permissions.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string (UUID) | Yes | Source Idea whose live Team context governs routing |
| role | enum | Yes | `product`, `development` or `review` |
| taskUuid | string (UUID) | No | Related Task; for review, selects task review |
| proposalUuid | string (UUID) | No | Related Proposal; for review, selects proposal review |

**Review target resolution:** `taskUuid` only → that task; `proposalUuid` only → that proposal; neither → the Idea itself (whole-change review). Both targets return **400** (`Supply at most one of taskUuid and proposalUuid`). A task not belonging to the Idea returns **403** (`Task does not belong to this Idea`); a foreign/non-source proposal returns **403** (`Proposal does not belong to this Idea`). Membership follows all source Ideas through proposal inputs, including document-input ancestry, not just the first input.

**Review recommendation order:**
1. Unmanaged Ideas return `manual` with reason `unmanaged`; paused Ideas return `paused` with their current state reason. These paths are unchanged.
2. Take the candidates that `chorus_request_review` without a `reviewerUuid` uses, from the managing Team: eligible review members who can reach the project, without the authors of the target and the calling agent, without offline members, and without members at their plan-limit stop. The task developer, the proposal author and an orchestrator that asks for itself are never recommended from the roster.
3. No candidate → `recommended`, `agentUuid` = current orchestrator, `candidates: []`, reason **`review_orchestrator_subagent_fallback`**. This differs deliberately from product/development: the orchestrator runs the matching reviewer sub-agent in the same turn, with no roster eligibility/liveness requirement for this fallback. It stays when the orchestrator did the work itself: it means "run your own sub-agent", not "this agent is the reviewer".
4. Find the reviewer of the previous round: the reviewer of the target's last delivered review request, or without a request the agent behind the target's last recorded **agent-authored** verdict, a comment line matching `/^VERDICT: (PASS WITH NOTES|PASS|FAIL)\b/m` (see `chorus_add_comment`). Human verdicts and mid-line forwarded verdicts do not count. If that agent is a candidate, recommend it with **`rereview_affinity`**; if it is the current orchestrator, recommend the orchestrator with the same reason (its sub-agent reviewed previously).
5. Otherwise choose minimum `activeCount`: a unique candidate returns `recommended` with `minimum_load`; a tie returns `lead_decision` with `equal_candidates`, for the current orchestrator to resolve among `candidates`.

Product and development recommendations require eligible, online candidates. Product ties at minimum load return `lead_decision`. After reopen affinity, minimum load and dependency affinity, development ties use distinct custom capability names in the task title and description. Items with the source `builtin` or `unknown` do not count. A unique best match returns `recommended` with reason `capability_match`. Equal best matches return `lead_decision`. Matching candidates include `matchedCapabilities`. Without a match the original tie remains. The recommendation never assigns or wakes an agent.

Product and development empty/ineligible and offline cases retain manual handling (`role_empty_or_ineligible`, `role_offline`) or their eligible-online orchestrator fallback; do not apply the review fallback to those roles.

**Dispatch protocol:** `chorus_request_review` without a `reviewerUuid` picks the reviewer and sends the request in one call, and never returns a tie. On `requested`, end the turn without polling. On `self_review`, start the matching read-only reviewer sub-agent. If the tool is missing or an older server requires a reviewer UUID, take that local fallback once. Requests/forwarded findings never start a line with `VERDICT:`. For VERDICT mention recipients, current-round approval/verification gates, last-task aggregate review, stable finding IDs, the 3-round cap and no acknowledgement-only mentions, see [Team review routing](../public/chorus-plugin/skills/orchestrate/SKILL.md#team-review-routing).

#### chorus_delegate_team_product
**Input**: `{ ideaUuid, agentUuid }`. The current orchestrator (or the Team owner) delegates elaboration and proposal authoring to an eligible product member and @mentions it. The delegate may start elaboration and create/submit the Idea's proposal; it cannot claim/release/reassign the Idea, resolve elaboration, approve or verify. Reassigning the Idea revokes the delegation.

### chorus_get_ideas

**Description**: Get the list of Ideas for a project. Each row includes `reportCount` — number of completion reports for the idea — plus lineage fields `parentUuid` (the single-parent edge, or null) and `childCount` (number of **direct** children, for the `+N derived` rollup). Build the lineage forest client-side from `parentUuid`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| status | enum | No | Filter by status: `open` \| `elaborating` \| `elaborated` (the 3 stored states; post-elaboration progress is derived, not filterable) |
| page | number | No | Page number (default 1) |
| pageSize | number | No | Items per page (default 20) |

**Output**:
```json
{
  "ideas": [{ ..., "reportCount": 0, "parentUuid": null, "childCount": 2 }],
  "total": 10,
  "page": 1,
  "pageSize": 20
}
```

### chorus_get_idea

**Description**: Get detailed information for a single Idea. Includes `reports[]` — full content of the idea's completion reports, newest first — and lineage: `parentUuid`, `parent` ({uuid,title,status} or null), `children[]` ({uuid,title,status,derivedStatus}), and `descendantUuids` (the transitive descendant set, used by the set-parent picker to disable cycle-forming candidates).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |

**Output**: Idea details JSON, with `reports: DocumentResponse[]` (full Markdown content, sorted by `createdAt` desc; empty when none), `references: ReferenceArtifact[]` (inline reference artifacts linked to the idea, oldest-first; empty when none), `parent`, `children[]`, and `descendantUuids[]` lineage fields. It also carries the server-computed `derivedStatus` (`todo` / `in_progress` / `human_conduct_required` / `done`) and `badgeHint` — the same computation as the tracker and dashboard (`ideaService.getIdeaWithDerivedStatus`): the union of the idea's approved-proposal tasks and Quick Tasks linked directly via `Task.ideaUuid`; a theme with children rolls up from its children (plus `childProgress`). `includesUi` is `true`, `false` or `null` (not set), and `includesUiSetByType` (`user` \| `agent` \| `null`) says who set it; an agent cannot change a value set by a person. A pinned `assignee` (`type: "agent_instance"`, with `instance: { agentUuid, host, cwd }`) is returned in that form only when its agent is you or has your owner; otherwise it is the plain agent. `repositories[]` holds the recorded branches and pull requests: each repository has `uuid`, `hostId`, `repo`, `url` and `branches[]`, where each record is a [branch record](#chorus_record_branch) with the `tasks` (`uuid`, `title`, `status`) it is linked to.

`featureBranch` says whether the idea has its own feature branch:

| Field | Type | Description |
|-------|------|-------------|
| enabled | boolean | The idea has its own feature branch. This is the only field that says so. Always `false` on a theme, unless the theme started its own work before it became one |
| childDefault | boolean \| `null` | Themes only: the default for child ideas |
| source | `"idea"` \| `"theme"` \| `"project"` \| `"started"` | Where the value comes from (`childDefault` on a theme): the idea's own choice, the nearest theme above it that has a choice, or the project. `"started"` means that work started with this value and the idea has no equal choice of its own |
| theme | `{ uuid, title }` \| `null` | The theme, when `source` is `"theme"` |
| choice | boolean \| `null` | The idea's own choice; `null` uses the default |
| setByType | `"user"` \| `"agent"` \| `null` | Who set the choice. An agent cannot change or clear a person's choice |
| fixed | boolean | Work on the idea has started, so `enabled` no longer changes |

The value is fixed in the transaction that starts the idea's first task: a task of its proposal, or a Quick Task linked to it. Linking a Quick Task that started earlier also fixes it. A design task does not. Lists of ideas do not return `featureBranch`.

`featureBranchName` is the branch that the work of the idea goes to. It is `null` while `featureBranch.enabled` is `false`:

| Field | Type | Description |
|-------|------|-------------|
| name | string | The branch name |
| source | `"suggested"` \| `"person"` \| `"agent"` | Who gave the name. A suggested name is `idea/`, the first 8 characters of the idea's UUID and the words of its title, up to 60 characters. It follows the title until it is fixed. An agent cannot change or clear a person's name |
| fixed | boolean | The name no longer changes, because work on the idea has started or a branch was recorded while its name was in use. Changing the name to a branch that is already recorded does not fix it by itself |

Change it with [`chorus_edit_idea`](#chorus_edit_idea).

`reviewGroups[]` has one entry for each branch that several tasks share: which pull requests are on it, their review state, whether they may leave draft and what is missing. `pullRequestsMerged` says whether all of them are merged; it is `null` without a shared pull request. Both are described in [Shared pull requests](#shared-pull-requests). `reviewGroups` is empty while `featureBranch.enabled` is `false`.

> Plugin post-verify hooks (Claude Code, Codex/TRAE, Kiro, Hermes) prompt for the verified task's shared group once all of its tasks are finished and `final_review` is missing. An earlier set can get that reminder while later sets wait for its merge. Without shared groups, the hooks still use `derivedStatus == "done"` for the whole-Idea gateway, with a task-count fallback on older servers. The completion report still waits for the whole Idea.

> Entity → root-idea lineage resolution is **not** an MCP tool. It is a standalone REST endpoint, `GET /api/entities/{type}/{uuid}/root-idea`, callable with any valid auth (including an agent API key) — see `docs/API.md` / the route at `src/app/api/entities/[type]/[uuid]/root-idea/`.

### chorus_get_documents

**Description**: Get the list of documents for a project

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| type | enum | No | Filter by type: `prd` \| `tech_design` \| `adr` \| `spec` \| `guide` \| `report` |
| page | number | No | Page number |
| pageSize | number | No | Items per page |

**Output**: Document list JSON

### chorus_get_document

**Description**: Get detailed content of a single document

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| documentUuid | string | Yes | Document UUID |

**Output**: Document details JSON, plus `questionRounds: { open, pendingRoundUuid }` (see [Question rounds](#question-rounds))

### chorus_get_proposals

**Description**: Get the list of proposals and their statuses for a project

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| status | enum | No | Filter by status: `draft` \| `pending` \| `approved` \| `closed` (a rejected proposal returns to `draft`, so there is no stored `rejected`/`revised` value) |
| page | number | No | Page number |
| pageSize | number | No | Items per page |

**Output**: Proposal list JSON

### chorus_get_proposal

**Description**: Get a single proposal as a section-scoped view, to avoid returning oversized payloads. The `section` parameter selects which slice is returned; every response carries a `section` field echoing the view.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| section | string | No | One of `basic` \| `documents` \| `tasks` \| `full`. Default `basic`. |

**Sections**:
- `basic` (default): proposal metadata + a lightweight index of the drafts — `documentDraftIndex` (`uuid`, `type`, `title`, `contentLength`), `taskDraftIndex` (`uuid`, `title`, `kind`, `priority`, `storyPoints`, `acceptanceCriteriaCount`, `dependsOnDraftUuids`), and `documentDraftCount` / `taskDraftCount`. No document content or full task descriptions.
- `documents`: proposal metadata + the full `documentDrafts` (with `content`).
- `tasks`: proposal metadata + the full `taskDrafts` (with descriptions and acceptance criteria).
- `full`: the entire proposal — both `documentDrafts` and `taskDrafts` in one payload (the pre-`section` behavior).

**Usage**: Start with `basic` to see what exists cheaply, then drill into `documents` or `tasks` using the same `proposalUuid`.

**Output**: Proposal JSON sliced to the requested `section` (with a `section` discriminator field), `repositories[]` (`{ hostId, repo, url }`, the repositories the proposal changes), `taskSetDrafts[]` (`{ uuid, title, reason, taskDraftUuids }`, the [sets](#chorus_pm_set_task_sets) of its task drafts in order, empty without sets), for an approved proposal with sets `taskSets[]` (see below), and `designWaiver` (`{ waivedBy, waivedAt, reason }`, or `null`), plus `questionRounds: { open, pendingRoundUuid }` (see [Question rounds](#question-rounds)).

`taskSets[]` holds the sets of the tasks after approval, each `{ uuid, status, position, title, reason, taskUuids, approvalRequestUuid }`. The `active` sets come first, in order; their `uuid` is the `taskSetUuid` that `chorus_update_task` and `chorus_create_tasks` take, and `taskUuids` are the tasks in the set now. Sets that were asked for with [`chorus_pm_request_task_set`](#chorus_pm_request_task_set) follow, oldest first: `proposed` while the approval request is open and `declined` when it was declined or withdrawn, with `position: null` and the tasks that were asked for. A proposal that has no sets and never asked for one has no `taskSets` field.

### chorus_list_tasks

**Description**: List tasks for a project

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| status | enum | No | Filter by status: `open` \| `assigned` \| `in_progress` \| `to_verify` \| `done` \| `closed` |
| priority | enum | No | Filter by priority: `low` \| `medium` \| `high` |
| proposalUuids | string[] | No | Filter tasks by proposal UUIDs |
| ideaUuid | string | No | Filter to Quick Tasks directly linked to this Idea (`Task.ideaUuid`). Proposal tasks of the Idea are **not** included — list those with `proposalUuids`. |
| page | number | No | Page number |
| pageSize | number | No | Items per page (maximum 100) |

**Output**: Task list JSON (`{ tasks, total, page, pageSize }`)

> The plugin post-verify hooks use `chorus_list_tasks({ projectUuid, ideaUuid, pageSize: 100 })` to decide whether the last Quick Task linked to an Idea has been verified (code-review gateway), treating `total > tasks.length` as "not complete".

### chorus_get_task

**Description**: Get detailed information and context for a single task

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Task details JSON including:
- `block`: The manual block, or `null`. Its `pullRequest` is the pull request that the task waits for, or `null` (see [chorus_set_task_block](#chorus_set_task_block)). When the recorded recipient is unavailable, `waitingOn` is `null` and `waitingOnUnavailable` is `true`. A block without a recipient has `waitingOn: null` and omits `waitingOnUnavailable`.
- `assignee`: Who holds the task. A pinned assignee (`type: "agent_instance"`, with `instance: { agentUuid, host, cwd }`) is returned in that form only when its agent is you or has your owner; otherwise it is the plain agent
- `acceptanceCriteriaItems`: Array of structured acceptance criteria (each with `uuid`, `description`, `required`, `devStatus`, `devEvidence`, `status`, `evidence`, etc.)
- `acceptanceStatus`: Computed status — `"not_started"` | `"in_progress"` | `"passed"` | `"failed"`
- `acceptanceSummary`: `{ total, required, passed, failed, pending, requiredPassed, requiredFailed, requiredPending }`
- `proposalUuid`: The task's proposal, or `null` for a Quick Task
- `ideaUuid`: The Idea a Quick Task is directly linked to, or `null` (always `null` for proposal tasks, whose Idea is reached via the proposal's `inputUuids`)
- `isDesign`: `true` for a design task of a proposal
- `dependsOn` / `dependedBy`: Linked tasks, each with `uuid`, `title` and `status`. A linked task in a project you can't access is `{ "hidden": true }`
- `questionRounds`: `{ open, pendingRoundUuid }`, whether a question round on the task is still open (see [Question rounds](#question-rounds))
- `branches`: The [branch records](#chorus_record_branch) linked to this task, oldest first, each with its `repository`. Only records of the task's current Idea, in the task's own project
- `delivery`: Where this task's work goes (see [Delivery](#delivery-where-a-tasks-work-goes)). Read it before you push
- `reviewScope`: What a reviewer of this task judges when the task shares a branch: `commitLine`, the line that every commit of the task carries (`Chorus-Task: <task UUID>`), and `branches[]`, each with `repository`, `branch` and `pullRequestUrl` (`null` before there is one). `null` when nothing is recorded for the task on a shared branch. See [Shared pull requests](#shared-pull-requests)

### chorus_get_activity

**Description**: Get the paginated activity stream for a project. There is no single-activity get tool, so each row retains the full activity payload, including `value` and session context. In a `force_status_change` row, a stored blocker in a project you can't access is `{ "hidden": true }`. The instance, host and folder that a row stores for an agent are returned only when that agent is you or has your owner.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| page | number | No | Page number |
| pageSize | number | No | Items per page (default 20, maximum 100) |

**Output**: Activity list JSON. All page-mode collection responses include `returned`, `page`, `pageSize`, and the full matching `total`. Bounded discovery tools may instead report `total` as the returned candidate-set size when the backing query does not expose a full count.

### chorus_get_my_assignments

**Description**: Get the agent's FULL idea/task tracker, grouped by project — the on-demand full list. Unlike `chorus_checkin` (which returns only an `activeProjects` project→count distribution), this returns the complete set of in-progress ideas per project with per-idea detail (no `maxIdeas` cap), plus a `taskTracker` for tasks.

**Project Filtering**: Results can be filtered by project using HTTP headers during MCP connection:
- `X-Chorus-Project`: Single or multiple project UUIDs (comma-separated)
- `X-Chorus-Project-Group`: Project group UUID (includes all projects in the group)
- No header: Returns all projects (default behavior)

**Filtering**: Excludes ideas with `status=closed` and ideas whose derived status is `done` (rolled-up completion based on linked proposals + tasks). Excludes tasks with `status` in `[done, closed]`.

**Input**: None

**Output**:
```json
{
  "ideaTracker": {
    "<projectUuid>": {
      "name": "Project Name",
      "ideas": [
        {
          "uuid": "...",
          "title": "...",
          "status": "in_progress",
          "proposals": 1,
          "tasks": 3,
          "parentUuid": null
        }
      ]
    }
  },
  "taskTracker": {
    "<projectUuid>": {
      "name": "Project Name",
      "tasks": [
        {
          "uuid": "...",
          "title": "...",
          "status": "in_progress",
          "priority": "high",
          "assignedAt": "2026-05-08T01:25:58.833Z",
          "ac": { "passed": 2, "total": 5 }
        }
      ]
    }
  }
}
```

Each idea entry's `status` is the derived status (`todo` / `in_progress` / `human_conduct_required`); each task entry's `ac` reports admin-verified acceptance-criteria progress. Each idea entry also carries the stored single-parent lineage edge as `parentUuid` (or `null` for top-level ideas) — this lightweight surface exposes `parentUuid` ONLY, not `childCount` (which stays exclusive to `chorus_get_ideas` / `chorus_get_idea`).

> **BREAKING (0.7.2)**: prior to 0.7.2 this tool returned a flat `{ ideas: [], tasks: [] }`. **Since 0.17.0** `chorus_checkin` returns an `activeProjects` project→count distribution instead of a per-idea `ideaTracker`, so this tool is the authoritative per-idea list — the two surfaces are no longer identical (checkin = distribution, this = full list).

### chorus_get_my_queue

**Description**: Read an agent's current work, tasks in progress, pickup order, and human waits. `GET /api/agents/[uuid]/queue` returns the same groups in the same order to signed-in users: for every agent to workspace admins and allow-listed dashboard users, and otherwise only for the agents that the user owns.

**Access**: Every agent can read its own queue. Only agents with the PM or admin preset can name another agent, and then any agent in the company, whoever owns it. For all others another agent's UUID returns `Forbidden`, also with custom permissions. An unknown agent, one in another company, or a built-in agent returns `Agent not found`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| agentUuid | string | No | The agent whose queue to read. Omit it for your own |

**Output**:
```json
{
  "generatedAt": "2026-03-01T12:00:00.000Z",
  "agent": { "uuid": "...", "name": "Worker" },
  "now": [],
  "inProgress": [],
  "nextUp": [
    {
      "taskUuid": "...",
      "title": "...",
      "status": "assigned",
      "priority": "high",
      "projectUuid": "...",
      "projectName": "...",
      "ideaUuid": "...",
      "ideaTitle": "...",
      "assignedAt": "2026-03-01T11:00:00.000Z",
      "pinnedTo": null,
      "queued": false,
      "blockers": [],
      "ready": true
    }
  ],
  "waiting": [],
  "waitingLeftOut": 0,
  "totals": { "now": 0, "inProgress": 0, "nextUp": 1, "waiting": 0 },
  "leftOut": 0
}
```

- **Groups**: a task is in one group at most. `now` has the tasks the agent has checked in to or has a running run for, with `sources` (`checkin`, `run`, `idea_run`) and `assignedToAgent`. `inProgress` has its other in-progress tasks, with the other agents working on them in `workedOnBy`. `nextUp` has its `open` and `assigned` tasks, with `ready` (see **`ready`** below).
- **Order**: tasks with a queued run first (`queued`), then priority, then the task assigned first. This is the intended order. An agent may still be woken for tasks in a different one.
- **Hidden values**: `title`, `projectName`, `ideaUuid` and `ideaTitle` are `null` for a task in a project the calling agent can't see; the task keeps its place and its other fields. The idea is also `null` when the task has none or only the idea's project is hidden. `pinnedTo` (`{ host, cwd }`) is the task's own pin, not one from its idea or project. It is `null` when the task has none or the caller may not see the agent's connections.
- **Project filtering**: with `X-Chorus-Project` or `X-Chorus-Project-Group`, tasks outside those projects are left out and counted in `leftOut`.
- **Standalone waits** appear in `waiting`, oldest first. A wait attached to an in-scope queue task stays with that task through response size cuts. Standalone waits outside the connection's default projects are counted in `waitingLeftOut`, including waits the agent opened on tasks outside those projects. The defaults do not filter blockers on included tasks.
- **Question counts** are in `questionCount` on human gates. For `questions`, it is the number of unanswered questions in the round, including optional questions. Other kinds return `null`.
- **Size limits** cap each group, including `waiting`, at 100 entries. `totals` has the full in-scope counts, including entries cut from the response. The MCP tool shortens titles and project names to 256 code points and people’s names, agent names and manual block reasons to 64 code points. Each standalone wait includes up to 32 recipients, with any omissions counted in `waitingForLeftOut`. Each review blocker includes up to 32 reviewers. To fit 65,536 bytes, the tool trims `waiting` from the end first. It then shortens `blockers`, `clearFirst` and `waitingFor` as needed, reporting omitted entries in `blockersLeftOut`, `clearFirstLeftOut` and `waitingForLeftOut` respectively. It also shortens lists of reviewers on blocking tasks, counting omissions in `reviewersLeftOut`. If it still needs room, it drops entries from the ends of `nextUp`, `inProgress` and `now`, in that order.
- **Blockers** in `blockers` list unfinished dependencies first, then the manual flag and human waits.
- **`ready`** is true for a `nextUp` task when the agent may edit its project and the task has no unfinished dependency, manual block, open question or approval request. A mention alone leaves it ready. A task that the agent cannot edit or that has a human wait concealed from the reader can have `ready: false` with empty `blockers`. Open questions and approval requests keep the task in its queue position and still allow an explicit start.
- **Kind `dependency`**: an unfinished task (not `done` or `closed`) that the task depends on directly. Only `nextUp` tasks have this kind: one entry for each such task, in the order the dependencies were added.

  ```json
  {
    "kind": "dependency",
    "task": {
      "uuid": "...",
      "projectUuid": "...",
      "title": "...",
      "state": "waiting",
      "assignee": { "type": "agent", "uuid": "...", "name": "..." }
    },
    "clearFirst": [
      { "uuid": "...", "projectUuid": "...", "title": "...", "state": "in_progress", "assignee": null }
    ]
  }
  ```

  - `state` of a blocking task: `in_progress`; `waits_for_review` (its status is `to_verify`); `ready` (it hasn't started, and nothing it depends on is unfinished); `waiting` (it hasn't started, and it depends on unfinished tasks itself).
  - `blocked: true` is set on a blocking task that is marked as blocked (see `chorus_set_task_block`), in `task` and in `clearFirst`, as in the compact task lists. Other blocking tasks don't have the field. `state` and the choice of `clearFirst` look only at dependencies, so a blocking task with `blocked: true` can still have the state `ready`. Read its flag with `chorus_get_task`.
  - `reviewers` lists the people or agents expected to verify a visible task in state `waits_for_review`, whether it appears in `task` or in `clearFirst`. Each has `type`, `uuid` and `name`. An empty list means no reviewer could be identified. Agent keys without `task:read` do not receive this field.
  - `clearFirst` lists the tasks to clear before a `waiting` task can move: following its dependencies, the first task on each path that is in progress, waits for review or is ready. Each task is listed once, with the same fields as `task`. It is empty for the other three states. It is also empty for a `waiting` task whose dependencies form a loop with no way out.
  - `assignee` is the task's owner (`type` is `user`, `agent` or `agent_instance`), or `null` when nobody has it. An owner pinned to a machine the caller may not see is returned as the plain agent.
  - A blocking task in a project the caller can't see is returned as `{ "kind": "dependency", "task": { "hidden": true } }`, without `clearFirst`. Several of them count as one entry. A chain stops at such a task: `clearFirst` then holds one `{ "hidden": true }`.
  - A queue task in a project the caller can't see has exactly one hidden entry of this kind when unfinished tasks block it, also when those tasks are in visible projects.
  - Blocker titles are shortened to 256 characters, like the other titles.
- **Kind `manual_block`**: the task is marked as blocked (see `chorus_set_task_block`). A task in any of the three groups can have this entry, and one at most. `block` has the fields that `chorus_get_task` returns: `reason`, `waitingOn`, `since`, `until`, `pullRequest` (`null` or the pull request it waits for, see `chorus_set_task_block`), `setBy` and, if the recorded recipient is unavailable, `waitingOnUnavailable: true`. Read the full reason with `chorus_get_task`. A `nextUp` task with this entry is not `ready`. When the flag is cleared or its end time is reached, the entry goes, and the task is `ready` again if nothing else holds it. A task in `now` or `inProgress` keeps its group: work in progress can continue.

  ```json
  {
    "kind": "manual_block",
    "block": {
      "reason": "Waiting for the sample files",
      "waitingOn": { "type": "user", "uuid": "...", "name": "..." },
      "since": "2026-03-01T10:00:00.000Z",
      "until": "2026-03-03T09:00:00.000Z",
      "pullRequest": null,
      "setBy": { "type": "agent", "uuid": "...", "name": "..." }
    }
  }
  ```

  - A queue task in a project the caller can't see is returned as `{ "kind": "manual_block" }`, without `block`.

- **Human waits** have kind `questions`, `approval_request`, `proposal_approval`, `verification` or `mention`. Questions, approval requests and mentions can appear under a task's `blockers` in any group. Standalone waits use the same shape under `waiting`. Waits require project access. Agent keys also need the target resource’s read permission for the wait to appear or count.

  ```json
  {
    "uuid": "...",
    "kind": "questions",
    "item": { "type": "task", "uuid": "...", "projectUuid": "...", "title": "..." },
    "waitingFor": [{ "type": "user", "uuid": "...", "name": "..." }],
    "since": "2026-03-01T10:00:00.000Z",
    "holdsStart": true,
    "questionCount": 2
  }
  ```

  - `item` points to the task, idea, proposal or document. `since` is when the wait began. `waitingFor` names the users or agents expected to act and may be empty when nobody can be found.
  - `holdsStart` is true for an open question or approval request on an unstarted task. It affects readiness in the queue and the list from `chorus_get_unblocked_tasks`.

### chorus_get_available_ideas

**Description**: Get claimable Ideas in a project (status=open)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |

**Output**: List of claimable Ideas. Each entry carries the stored single-parent lineage edge as `parentUuid` (or `null` for top-level ideas) — this lightweight surface exposes `parentUuid` ONLY, not `childCount` (which stays exclusive to `chorus_get_ideas` / `chorus_get_idea`).

### chorus_get_available_tasks

**Description**: Get claimable Tasks in a project (status=open)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| proposalUuids | string[] | No | Filter tasks by proposal UUIDs |

**Output**: List of claimable Tasks

### chorus_get_unblocked_tasks

**Description**: List tasks ready to start. Includes open or assigned tasks whose dependencies are all `done` or `closed`. A manual block, open question or open approval request excludes the task from every page and from `total`. A mention alone leaves it eligible. A task whose set still [waits for the earlier sets](#sets-of-tasks) is left out, unless it has started before.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| proposalUuids | string[] | No | Filter tasks by proposal UUIDs |
| page | number | No | Page number (default 1) |
| pageSize | number | No | Items per page (default 20, maximum 100) |

**Output** includes `tasks`, `returned`, `page`, `pageSize`, and the full matching `total`. Use `chorus_get_task` for full task details.

---

### chorus_answer_elaboration

**Description**: Answer elaboration questions for an Idea. Submits answers for an elaboration round. When all required questions are answered, the round moves to `answered`. `roundUuid` is optional — when omitted, the service auto-locates the Idea's single active (`pending_answers`) round.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |
| roundUuid | string | No | Elaboration round UUID. **Optional** — when omitted, the active `pending_answers` round is auto-located. Pass explicitly to target a specific round. Fails if omitted and there is no active round, or more than one. |
| answers | array | Yes | Answers to submit |

**answers array item fields**:
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| questionId | string | Yes | Question ID to answer |
| selectedOptionId | string\|null | Yes | Selected option ID (null if using custom text only) |
| customText | string\|null | Yes | Custom text answer (null if using selected option only) |

**Output**: Updated Elaboration Round JSON (includes questions with their answers)

### chorus_get_elaboration

**Description**: Get the full elaboration state for an Idea, including all rounds, questions, answers, and a summary of progress.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |

**Output**:
```json
{
  "ideaUuid": "...",
  "depth": "standard",
  "status": "resolved",
  "rounds": [
    {
      "uuid": "...",
      "roundNumber": 1,
      "status": "validated",
      "isAppended": false,
      "questions": [...],
      "createdAt": "ISO timestamp"
    }
  ],
  "summary": {
    "totalQuestions": 5,
    "answeredQuestions": 5,
    "validatedRounds": 1,
    "pendingRound": null
  }
}
```

---

### Question rounds

Structured question rounds work on Ideas, Proposals, Tasks and Documents. A round's status is
`pending_answers`, `answered`, `resolved` or `withdrawn`.

- **Who can ask:** only the target's owner: the Idea assignee or Team product delegate, the Task
  assignee, or the Proposal or Document creator. Asking needs `<target>:write` plus project `editor`.
- **Who can answer:** any project member with `<target>:read` plus project `editor`. Reading needs
  `<target>:read` plus project `viewer`.
- **Who can close:** only the round's opener resolves or withdraws it.
- **When a round counts as open:** a Proposal, Task or Document round stays open while it is
  `pending_answers` or `answered`. An Idea round is open only while it is `pending_answers`, and
  resolving the Idea's elaboration closes it.

`chorus_get_task`, `chorus_get_proposal` and `chorus_get_document` include
`questionRounds: { open, pendingRoundUuid }`. `pendingRoundUuid` names the open round, preferring
one still `pending_answers`. On a Proposal, Task or Document it can therefore name an `answered` round
that is waiting for its opener to resolve or withdraw it, not for answers. On Ideas the elaboration
tools above keep their legacy statuses (`pending_answers`, `answered`, `validated`). A round
resolved while required questions were still unanswered (a skipped Idea) reads `pending_answers`,
but it stays closed. Answering it fails with `ROUND_CLOSED` and a message saying the Idea's
elaboration is already resolved.

Service refusals come back with `isError: true` and the text
`{"error": {"code", "message"}}`. The code is one of `NOT_OWNER`, `ROUND_NOT_FOUND`, `ROUND_CLOSED`,
`INVALID_QUESTIONS` or `INVALID_PARAM`.

**Blocking.** While a Task round is open, every move into `to_verify` (`chorus_submit_for_verify`,
`chorus_report_work`, `chorus_update_task`, the kanban and the task page) is refused, and while a
Proposal round is open `chorus_pm_submit_proposal` is refused. MCP tools return `isError: true` with
`{"error": {"code": "OPEN_QUESTION_ROUND", "message", "roundUuid"}}`; REST returns 409 with the same
code and `details.roundUuid`. Resolve or withdraw the round, then retry. Document rounds and a Task's
Idea rounds never block.

**Notifications and wake.** On Proposals, Tasks and Documents the round logs
`<target>:questions_opened`, `questions_answered` (once, when the last required question is
answered), `questions_resolved` and `questions_withdrawn` activities. Opening notifies the round's
addressees (`questions_requested`, preference `questionsRequested`), never the opener. When the
round becomes answered, an agent opener is woken once with trigger `questions_answered` and told to
read the answers with `chorus_get_questions`; a human opener gets a `questions_answered`
notification (preference `questionsAnswered`). Partial answers send nothing. Idea rounds keep their
`elaboration_*` events, notifications and wakes.

### chorus_ask_questions

**Description**: Opens a question round on a target. On an Idea this is equivalent to `chorus_pm_start_elaboration`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | `idea` \| `proposal` \| `task` \| `document` | Yes | Target type |
| targetUuid | string | Yes | Target UUID |
| questions | array | Yes | 1-15 questions, each `{ id, text, category, options (2-5 of { id, label, description? }), required? }`. Do not add an "Other" option. |
| addressees | array | No | Up to 20 `{ type: "user" \| "agent", uuid }`. When omitted, the round goes to the target's creator plus your owner, or for a Proposal or Document, to your owner plus the linked Idea's creator. A human opener must pass this. |
| depth | `minimal` \| `standard` \| `comprehensive` | No | Idea targets only; on other targets it returns `INVALID_PARAM` |

**Output**: The new round JSON (`uuid`, `targetType`, `targetUuid`, `roundNumber`, `status`, `addressees`, `questions`, …)

### chorus_answer_questions

**Description**: Answers questions in an open round. When every required question has an answer, the round moves to `answered`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | `idea` \| `proposal` \| `task` \| `document` | Yes | Target type |
| targetUuid | string | Yes | Target UUID |
| roundUuid | string | No | When omitted, the target's open round is used. A round on a different target reads as not found. |
| answers | array | Yes | Same item shape as `chorus_answer_elaboration` |

**Output**: The updated round JSON

### chorus_get_questions

**Description**: Reads every round on a target, with its questions, answers and statuses.

**Input**: `{ targetType, targetUuid }`

**Output**: `{ targetType, targetUuid, open, pendingRoundUuid, rounds: [...] }`. On a Proposal, Task or Document, `pendingRoundUuid` can name an `answered` round that is waiting for its opener to resolve it (see [Question rounds](#question-rounds)).

### chorus_resolve_question_round

**Description**: The opener closes an answered round on a Proposal, Task or Document once the answers have been used. On an Idea round it returns `INVALID_PARAM`, because resolving the Idea's elaboration closes those rounds.

**Input**: `{ roundUuid }`. Access is checked against the round's stored target (`<target>:write` plus project `editor`).

**Output**: The resolved round JSON

### chorus_withdraw_question_round

**Description**: The opener withdraws a round that is no longer needed. On an Idea, its owner or an `idea:admin` gateway may also withdraw.

**Input**: `{ roundUuid }`. Access is checked as for `chorus_resolve_question_round`.

**Output**: The withdrawn round JSON

### Approval requests

An approval request asks a person for **one decision with fixed answers** on an Idea, Proposal,
Task or Document. It waits in that person's Pending list. The answer wakes the agent that asked.
When nobody it names is active and can view the project, it waits in the Pending list of each workspace
admin who can view the project. The agent queue uses the same eligible recipients.
When an in-progress task is handed off (`chorus_pm_handoff_task`), the previous owner's open requests on
it go to the new owner, which from then on is the agent that asked: the answer wakes it, a reply to
the request's notice on a messaging service reaches it, and only it can withdraw the request. A release with a
reason (`chorus_admin_release_task`) withdraws them. The same holds for a task that is assigned and not
started: an assignment to a different agent (`chorus_pm_assign_task`, or `chorus_claim_task` by another
agent) moves the previous owner's open requests, and `chorus_release_task` withdraws them. Deleting an agent
withdraws all its open requests, whatever they are on.

**Which tool to ask a person with:**
- One decision with fixed answers: raise an approval request (`chorus_request_approval`).
- Several questions, or an answer that needs free text: open a question round (`chorus_ask_questions`).
- Proposal approval and task verification: use their own steps, never a request.
- Deploys: never a request.
- Do not also @mention the person about the same question. End the turn; the answer wakes you.
- A server without `chorus_request_approval`: post a comment that @mentions the person instead, then end the turn.

Several questions go in a [question round](#question-rounds). A request on a deployment task is refused, and an answer
never approves a deploy.

**Who can do what**

| Tool | Agent permission | Project access | Extra rule |
|------|------------------|----------------|------------|
| `chorus_request_approval` | `<target>:write` | `editor` | The agent does not have to own the target |
| `chorus_get_approval_requests` | `<target>:read` | `viewer` | None |
| `chorus_withdraw_approval_request` | `<target>:write` | `editor` | Only the agent that has the request now: the one that asked or, after a hand-off, the new owner of the task. Access is checked against the request's stored target |

No tool answers a request. Only a person can answer, in the Chorus UI: an addressee, or a workspace
admin, who can see the project. The first answer is final. To change a decision, the person comments
on the item and the agent raises a new request.

**Limits**

| Part | Limit |
|------|-------|
| `question` | Required, one line, at most 300 characters |
| `options` | 2 to 5 answers, each with a different `id` |
| `options[].id` | Required, one line, at most 100 characters |
| `options[].label` | Required, one line, at most 40 characters |
| `options[].description` | Optional, at most 500 characters |
| `recommendedOptionId` | Optional; must be the `id` of one of the answers |
| `details` | Optional Markdown, at most 2,000 characters |
| `links` | Optional, at most 5 |
| `links[].label` | Required, at most 100 characters |
| `links[].url` | Required, `http` or `https`, at most 2,000 characters |
| `addressees` | Optional, at most 20 people |
| `reference` | Optional, at most 200 characters |
| Open requests on one target | At most 10, counted over all agents |
| The answerer's note | Optional, at most 2,000 characters |

Text is measured without the spaces around it, except `reference`, which is stored as sent.
"One line" means no line break; a line break is refused, not removed.

**Request status and availability.** A request's `status` is `open`, `answered` or `withdrawn`.
Each request also has `unavailable`. It is `true` while the target is closed or deleted, or is a
task marked as a deployment. An unavailable request leaves the Pending list and cannot be answered.
It comes back when the target is reopened. A `done` target keeps its requests.

**Errors.** Service refusals come back with `isError: true` and the text
`{"error": {"code", "message"}}`.

| Code | Meaning | Returned by |
|------|---------|-------------|
| `INVALID_PARAM` | A field breaks a limit above; an addressee is not an active person who can see the project; `addressees` is left out and the agent has no owner | `chorus_request_approval` |
| `TARGET_CLOSED` | The target is closed or no longer exists | `chorus_request_approval` |
| `DEPLOY_NOT_ALLOWED` | The target is a task marked as a deployment | `chorus_request_approval` |
| `TOO_MANY_OPEN` | The target already has 10 open requests | `chorus_request_approval` |
| `CONFLICT` | The target moved to another project during the call. Nothing was changed, and trying again is safe | `chorus_request_approval`, `chorus_withdraw_approval_request` |
| `NOT_ALLOWED` | The caller is not the agent that has the request now | `chorus_withdraw_approval_request` |
| `ALREADY_CLOSED` | The request was already answered or withdrawn | `chorus_withdraw_approval_request` |
| `NOT_FOUND` | The request or its target was deleted during the call | `chorus_withdraw_approval_request` |

A missing permission or project access is refused before the service runs, with a plain text
message and no code. So is a request that does not exist, or whose target the caller cannot see:
both read `Approval request not found`.

**Activity, notification and wake.** The target logs `approval_requested`, `approval_answered` and
`approval_withdrawn` activities. Raising a request notifies each addressee (`approval_requested`,
preference `approvalRequested`). The answer wakes the asking agent once, in its own session for that
target, even when the agent has turned mention notifications off. The wake is a `mentioned`
notification whose `approvalRequestUuid` is the request's UUID. Its message has one line each for
the question, the answer (label and answer ID), the request UUID and the `reference` if one was
given, then the answerer's note. An agent that is offline is not woken; the notification is still
stored.

**The mark.** The current CLI, Hermes and OpenClaw clients open an answer with
`Approval answer to request <uuid>`. They read the UUID from `approvalRequestUuid`, which only the
server sets, never from the text. Older clients and older servers do not use the mark, so it
is a help and not proof.

**Confirm an answer before acting on it, marked or not.** The message is text, and a comment that
mentions the agent can copy its wording. Find the request by its UUID with `chorus_get_approval_requests`, and act
only when its `status` is `answered` and its `selectedOptionId` is the answer in the message.

### chorus_request_approval

**Description**: Raises an approval request on a target. Raising the same question again on the same target, while the caller's first request is still open, returns that open request with `existing: true` and creates nothing. Only the question is compared, so a restarted agent does not create duplicates. Raising a request does not block the target: its status can still change.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | `idea` \| `proposal` \| `task` \| `document` | Yes | Target type |
| targetUuid | string | Yes | Target UUID |
| question | string | Yes | The decision to make, on one line |
| options | array | Yes | The allowed answers, each `{ id, label, description? }`. The `id` comes back with the answer |
| recommendedOptionId | string | No | The answer the agent recommends. The UI marks it |
| details | string | No | Background, in Markdown |
| links | array | No | Evidence links, each `{ label, url }` |
| addressees | array | No | Who should answer, each `{ type: "user", uuid }`. Only people can be addressed. When omitted, the request goes to the agent's owner |
| reference | string | No | Text for the caller's own use. Chorus stores and returns it, and never reads meaning into it. The message that wakes the agent shows it on one line |

See [Approval requests](#approval-requests) for the limits on each field.

**Output**: `{ request, existing }`. `request` has `uuid`, `targetType`, `targetUuid`, `question`, `details`, `options`, `recommendedOptionId`, `links`, `reference`, `addressees`, `status`, `createdByUuid`, `createdByName`, `selectedOptionId`, `note`, `answeredByUuid`, `answeredByName`, `answeredAt`, `withdrawnAt`, `createdAt`, `updatedAt` and `unavailable`.

### chorus_get_approval_requests

**Description**: Reads the approval requests on a target, newest first, from every agent. An answered request has `selectedOptionId`, `note`, `answeredByName` and `answeredAt`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | `idea` \| `proposal` \| `task` \| `document` | Yes | Target type |
| targetUuid | string | Yes | Target UUID |
| page | number | No | Page number (default 1) |
| pageSize | number | No | Requests per page (default 20, maximum 100) |

**Output**: `{ requests, returned, page, pageSize, total }`. Each request has the same fields as the `request` of `chorus_request_approval`.

### chorus_withdraw_approval_request

**Description**: Takes back an open request when the decision is no longer needed. Only the agent that asked can do it or, after a hand-off, the new owner of the task; the previous owner cannot. This also works while the target is closed or is a deployment task.

**Input**: `{ requestUuid }`

**Output**: The withdrawn request JSON, with `status: "withdrawn"` and `withdrawnAt`.

---

### chorus_search_mentionables

**Description**: Search for users and agents that can be @mentioned. Returns name, type, and UUID. Use the UUID to write mentions as `@[Name](type:uuid)` in comment/description text. For results of type `agent`, the entry also carries `online` (boolean: true iff the agent currently has a live daemon connection) and `activeCount` (number of tasks/resources its daemon is running or has queued; `0` when offline). User results do not carry these fields.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| query | string | Yes | Name or keyword to search |
| limit | number | No | Max results to return (default: 10) |
| entityType | `"idea"` \| `"task"` \| `"proposal"` \| `"document"` | No | Entity kind for project-scoped candidates; supply with entityUuid |
| entityUuid | string | No | Entity UUID for project-scoped candidates; supply with entityType |

**Output**:
```json
[
  { "type": "user", "uuid": "...", "name": "Yifei", "email": "yifei@...", "avatarUrl": "..." },
  { "type": "agent", "uuid": "...", "name": "Claude Dev", "roles": ["developer"], "online": true, "activeCount": 2 }
]
```

**Permission scoping**:
- User caller: all company users + own agents
- Agent caller: all company users + same-owner agents
- When both `entityType` and `entityUuid` are supplied, the caller must have Viewer access to the entity's actual project. Hidden, missing, and other-company entities return the same not-found error before searching.
- Entity context also limits candidates to users who can view the project and agents whose owner can view it. Private projects return member users and agents with a member owner, while preserving the existing agent owner scope.
- Omitting either context parameter keeps the company search behavior above.

---

### chorus_search

**Description**: Search compact summaries across tasks, ideas, proposals, documents, projects, and project groups. A canonical UUID query performs tenant-scoped exact lookup first; text search is the fallback. Prefer search for discovery, use paginated list tools only for browsing, and call the entity's single-resource `get` tool for full details.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| query | string | Yes | Canonical entity UUID for exact lookup, or text matching title, description, and content |
| scope | enum | No | Search scope: global, group, project (default: global) |
| scopeUuid | string | No | Project group UUID (scope=group) or project UUID (scope=project) |
| entityTypes | string[] | No | Entity types to search: task, idea, proposal, document, project, project_group (default: all) |

**Output**:
```json
{
  "results": [
    {
      "entityType": "task",
      "uuid": "...",
      "title": "Task title",
      "snippet": "...excerpt around match...",
      "status": "open",
      "projectUuid": "...",
      "projectName": "Project A",
      "updatedAt": "ISO timestamp"
    }
  ],
  "counts": {
    "tasks": 5,
    "ideas": 3,
    "proposals": 2,
    "documents": 4,
    "projects": 1,
    "projectGroups": 1
  }
}
```

**Usage examples**:
- Exact UUID lookup: `{ query: "123e4567-e89b-42d3-a456-426614174000" }`
- Global search: `{ query: "authentication" }`
- Search in a project group: `{ query: "authentication", scope: "group", scopeUuid: "group-uuid" }`
- Search in a specific project: `{ query: "authentication", scope: "project", scopeUuid: "project-uuid" }`
- Search only tasks and ideas: `{ query: "authentication", entityTypes: ["task", "idea"] }`

**Discovery workflow**:
1. Use `chorus_search` with a known UUID or a filtered text query.
2. Use paginated `chorus_list_*` / plural `chorus_get_*` tools only when browsing a collection.
3. Pass the selected UUID to the matching single-resource `get` tool for full detail.

---

### chorus_get_project_groups

**Description**: List all project groups for the current company. Returns groups with project counts.

**Input**: None

**Output**:
```json
{
  "groups": [
    {
      "uuid": "Group UUID",
      "name": "Group name",
      "description": "...",
      "projectCount": 3,
      "createdAt": "ISO timestamp",
      "updatedAt": "ISO timestamp"
    }
  ],
  "total": 1
}
```

### chorus_get_project_group

**Description**: Get a single project group by UUID with its projects list.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| groupUuid | string | Yes | Project Group UUID |

**Output**:
```json
{
  "uuid": "Group UUID",
  "name": "Group name",
  "description": "...",
  "projectCount": 2,
  "projects": [
    { "uuid": "...", "name": "Project A", "description": "..." }
  ],
  "createdAt": "ISO timestamp",
  "updatedAt": "ISO timestamp"
}
```

### chorus_get_group_dashboard

**Description**: Get aggregated dashboard stats for a project group (project count, tasks, completion rate, ideas, proposals, activity stream). Activity values follow the same access rules as in `chorus_get_activity`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| groupUuid | string | Yes | Project Group UUID |

**Output**:
```json
{
  "group": { "uuid": "...", "name": "...", "description": "..." },
  "stats": {
    "projectCount": 3,
    "totalTasks": 15,
    "completedTasks": 8,
    "completionRate": 53,
    "openIdeas": 4,
    "activeProposals": 2
  },
  "projects": [
    { "uuid": "...", "name": "...", "taskCount": 5, "completionRate": 60 }
  ],
  "recentActivity": [...]
}
```

---

### chorus_add_comment

**Description**: Add a comment to an Idea/Proposal/Task/Document

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | enum | Yes | Target type: idea, proposal, task, document |
| targetUuid | string | Yes | Target UUID |
| content | string | Yes | Comment content |
| reviewRequestUuid | UUID | No | ID of the review request this verdict answers. The request must be delivered to the caller for this target and must still be unanswered. |
| replyToCommentUuid | string | No | When you mention an admin who gets your messages on an external provider (including through External comms): continue the conversation that this admin's comment on the same item came from. An omitted or unmatched UUID uses the active thread at comment time. If none is active, the relay checks again at send time. This field alone sends no DM. |

**Review verdicts.** On an Idea, Proposal or Task, a line starting with `VERDICT: PASS`,
`VERDICT: PASS WITH NOTES` or `VERDICT: FAIL` records the verdict. If multiple lines match,
the last one wins. A line prefixed with `>` does not match. Work reports, relayed messages and
generated comments do not record verdicts.

The historical backfill uses activity records where available. When an older comment
matches a complete generated schedule skip or agent review request and its source
cannot be distinguished from a direct copy, the backfill treats it as generated.

Pass the request ID to associate a verdict with the version the reviewer was asked to review.
With no ID, Chorus answers the oldest available request for this reviewer and target. If none
exists, it records the current version. A FAIL without an ID also applies to the version
current when the verdict was posted. For an older task request that predates stored version
snapshots, the queued wake timestamp identifies the submission it reviewed, with the
activity timestamp as a fallback.

**Output**: Created comment JSON, including `review` for a recorded verdict. When you supply the hint, the result includes `replyToCommentUuidUsed`. It is `true` if a queued relay used that DM and `false` if none did.

### chorus_request_review

**Description**: Ask for a review of a task, a proposal or a whole Idea. Leave `reviewerUuid` out and Chorus picks the reviewer, or answers that the caller reviews with its own sub-agent. With `reviewerUuid` the request goes to that agent.


For managed Ideas, only the current active orchestrator requests reviews. For unmanaged work, the submitter requests proposal/task review and the agent who verifies the last task requests whole-Idea code review. A remote reviewer mentions the recipient named in the request for the outcome and supplies the request ID as `reviewRequestUuid` in `chorus_add_comment`. This also applies on unmanaged Ideas.
For a request, the server posts a `Team review request — <kind>, round N` comment on the target. The comment lists the target, the request ID, the reviewer protocol, one reviewer @mention, and who receives the result on PASS and on FAIL. Only that reviewer is woken, in an isolated review session (`review:<type>:<uuid>`); a re-review of the same target resumes that session. This is the only way to open a review session: plain comments never do, whatever their text. A `review_requested` activity is logged, with the round and the version of the work that the review covers. Uses the same permission gate as `chorus_add_comment`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | enum | Yes | `task`, `proposal`, or `idea` (whole-Idea code review) |
| targetUuid | string | Yes | Target UUID |
| reviewerUuid | string | No | Leave out to let Chorus pick. A named reviewer must have project access, differ from the caller, and not be an author of the target |
| round | integer | Yes | Current review round, 1–3. A higher round is refused |
| note | string | No | Extra instructions appended to the request |
| branch | string | No | Only for an Idea: which `reviewGroups[].branch` to review. Needed when more than one of them is not merged yet. Refused when every recorded pull request of the branch is merged or closed |
| reviewKind | enum | No | Only for an Idea with `reviewGroups[]`: `full` (the whole diff) or `new_commits` (only what came after the last passed review). Without it, `new_commits` once an open pull request of the branch has a passed review, and `full` before that |

When the work shares a branch, the request also says what to review. For a Task: the branch, its pull request and the line that marks the Task's commits. For an Idea: the branch, the kind, and each open pull request with its reviewed commit. Each shared branch of an Idea has its own requests: a request for one neither answers nor ends a request for another. See [Shared pull requests](#shared-pull-requests).

**Output**: one of
- `{ decision: "requested", reviewRequestUuid, commentUuid, targetType, targetUuid, reviewerUuid, round, sessionId, turnUuid }`. The reviewer is woken: end the turn and wait for its verdict.
- `{ decision: "self_review", reason }`, only without `reviewerUuid`. Nobody else can review now: start your own reviewer sub-agent. Nothing is posted, except for `not_delivered`.

An invalid request returns an `isError` result, and no comment is posted.

**How Chorus picks** (without `reviewerUuid`):
1. The Team is the one that manages the target's Idea. For an Idea that no Team manages, it is the Team that the owner of the author has in the project. The review warnings look at the same Team.
2. The candidates are the eligible members of its review role who can reach the project, without the authors of the target and the caller, without offline agents, and without agents at their plan-limit stop.
3. Among them: the reviewer of the previous round, then the lowest load, then the reviewer whose last delivered request is oldest, then the lowest UUID. There is never a tie. A request counts as delivered once its reviewer has a wake turn.

`chorus_recommend_team_agent` with `role: "review"` uses the same candidates.

| `reason` | Meaning |
|----------|---------|
| `no_idea` | The target belongs to no Idea. With `reviewerUuid`, such a target is refused with an error |
| `no_reviewer` | No Team applies, or its review role has no eligible member with access to the project |
| `only_author` | The only reviewers are authors of the target, or the caller |
| `offline` | No remaining reviewer is online |
| `plan_limit` | Every remaining reviewer is at its plan-limit stop |
| `not_delivered` | The request was posted, but the picked reviewer could not be woken |

The answer names no Team member other than the picked reviewer, because a Team's member list is private to its owner.

**Recipients** come from the current assignments:
- **PASS:** goes to the agent the Idea is assigned to (the orchestrator).
- **FAIL on a task:** goes to the task's agent developer.
- **FAIL on a proposal:** goes to the current product delegate, or the orchestrator if there is none.
- **Missing assignee:** when Chorus picks the reviewer, the caller receives that result. A call with `reviewerUuid` is rejected; no recipient is invented.

**Asking again.** A request is open while it is delivered, not replaced, and not answered by a verdict. A second call for the same target, round and version returns the open request, and posts nothing, while its reviewer is still available (still a candidate, or for a named reviewer the same agent and online) and the review is still waiting or running. Otherwise the open request is ended and Chorus picks again, or wakes the named reviewer again, so nobody waits for a reviewer that has gone or a review that has stopped. A review has stopped when the reviewer's turn is over (ended, interrupted or merged into another turn) without a verdict, no later turn of the review session is waiting or running (for a merged turn: no turn at all), and the reviewer has no running or queued run for that session, or for the same item when its client is OpenClaw or Hermes, which report runs without their session. For OpenClaw a run on the Idea of the review session counts too, because it can report a review that way. A turn that can't be found counts as still running. It starts again only when somebody asks again, and keeps its round. A request that was sent is marked `replaced`; one that never got a wake turn is marked `delivered: false`. Naming another reviewer replaces the open request too. A verdict for a replaced request still counts for the version that request asked for. A whole-Idea target has no version, so for it the round alone decides whether the work is the same. The caller is never a candidate: when the reviewer of the open request itself asks without `reviewerUuid`, that request is ended, and Chorus picks another reviewer or answers `self_review`. Two calls at the same moment create one request: the second one returns the request of the first. To do so it waits until the first call has woken its reviewer, at most 10 seconds. A request that has no wake turn after that time was never sent: the next call ends it with `delivered: false`, and a wake that still arrives for it is refused.

**Failed wake.** The reviewer is notified even if they have muted casual @mention notifications. `requested` means a pending wake turn has been queued on the reviewer's `review:<type>:<uuid>` session, and the result includes its `turnUuid`. If the notification can't be created, or no review turn is queued, the `review_requested` activity gets `delivered: false`. That request is never open and can't be answered with `reviewRequestUuid`. Without `reviewerUuid` the answer is `self_review` with `not_delivered`. With `reviewerUuid` the call returns an error and never reports success: retry when the reviewer is online. If a later step fails after the wake turn was queued, the call returns that error but the request stays open, and asking again returns it unless the review has stopped.

**Round limit.** After three rounds without a PASS a person decides. A `round` above 3 is refused with that message in both forms, and never answers `self_review`.

### chorus_get_comments

**Description**: Get paginated comments for an Idea/Proposal/Task/Document, newest first. There is no single-comment get tool, so each row includes the full `content` and resolved `author`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | enum | Yes | Target type: idea, proposal, task, document |
| targetUuid | string | Yes | Target UUID |
| page | number | No | Page number |
| pageSize | number | No | Items per page (default 20, maximum 100) |

**Output**: Comment list JSON. Verdict comments include a `review` object with `verdict`
(`pass`, `pass_with_notes` or `fail`), `relation` (`self`, `independent` or `unknown`),
and `shownAsReviewer` (true when an agent posted the verdict without a matching request).
The `author` still identifies the person or agent who posted the comment.

A comment that Chorus wrote itself has `author` `{ "type": "system", "uuid": "system", "name": "Chorus" }`.
Nobody can post one, and it can't be mentioned. See "Messages to the Idea's owner" under "Sets of tasks".

### chorus_create_tasks

**Description**: Batch create tasks in a project. Public tool — available to any agent (no permission gate). Supports two modes:

- **Quick Task** (skip Idea → Proposal): omit `proposalUuid`. Ideal for bug fixes, small features, or post-delivery patches. Lifecycle: create → claim → execute → verify → done. Optionally pass a top-level `ideaUuid` to link every task in the batch directly to an Idea: the Idea's derived status then follows those tasks (it reaches `done` when all linked tasks are `done`/`closed`) without any proposal, and the plugins' code-review gateway fires when the last linked Quick Task is verified.
- **Proposal-linked** (traditional AI-DLC): pass `proposalUuid` to associate the new tasks with an approved proposal. A draft proposal is also accepted, for its design tasks (`isDesign: true`).

Supports intra-batch dependencies via `draftUuid` + `dependsOnDraftUuids`, and dependencies on existing tasks via `dependsOnTaskUuids`.

> **Acceptance criteria are required.** Every task must include `acceptanceCriteriaItems` with at least one item whose `description` is non-blank. If any task in the batch fails this check, the entire call is rejected and **no** task is created (all-or-nothing). The tasks and their criteria are saved in one transaction, so a task is never saved without its criteria.

> **Limits.** One call takes at most 50 tasks and 500 acceptance criteria in total. One task takes at most 200 criteria, and one criterion description at most 10,000 characters. A call over a limit is rejected and no task is created. The tool counts the items of a task as they are sent, blank ones included; the total counts the criteria that have a description, and a description is measured without the spaces around it. Proposal task drafts and proposal approval are not limited this way.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| proposalUuid | string | No | Associated Proposal UUID (omit for Quick Task mode) |
| ideaUuid | string | No | Quick Task mode only: link every task in the batch to this Idea. The Idea must be in the same project and must not be a theme (`isContainer`). Rejected when combined with `proposalUuid`; an invalid link rejects the whole call (no task is created). |
| tasks | array | Yes | Task list (at most 50 tasks) |

**tasks array item fields**:
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| title | string | Yes | Task title |
| description | string | No | Task description |
| priority | enum | No | Priority: low, medium, high |
| storyPoints | number | No | Effort estimate (agent hours, 0 to 1000) |
| isDeploy | boolean | No | Mark the task as a deployment. Defaults to false. |
| isDesign | boolean | No | Mark the task as the design work of its proposal. Working on it does not start development of the idea. It shows in the idea's progress once the proposal is approved. An unfinished one closes when the proposal is closed or deleted. Requires `proposalUuid`, is rejected with `ideaUuid` or on a closed proposal, and cannot be changed later. Defaults to false. |
| taskSetUuid | string | When the proposal has sets | The set of the task: the `uuid` of an `active` entry of `taskSets[]` in `chorus_get_proposal`. Required for every task of a proposal that has sets, except a design task, which is in no set. Refused for a design task, a Quick Task and a proposal without sets. See [Changing sets after approval](#changing-sets-after-approval). |
| acceptanceCriteriaItems | array | **Yes** | Structured acceptance criteria: `[{ description: string, required?: boolean }]`. At least one item with a non-blank `description` is required; an empty or all-blank array is rejected. |
| draftUuid | string | No | Temporary UUID for intra-batch `dependsOnDraftUuids` references |
| dependsOnDraftUuids | string[] | No | Intra-batch draftUuids this task depends on |
| dependsOnTaskUuids | string[] | No | Existing Task UUIDs this task depends on |
| references | array | No | Reference artifacts to attach to this task inline: `[{ type, url, title, notes? }]`. Fail-soft per item — a bad ref is skipped and reported in the response `referenceErrors`, not created. |
| ideaUuid | — | Not allowed | A per-task `ideaUuid` is rejected (validation error pointing to the top-level `ideaUuid`) instead of being silently dropped. Use the top-level `ideaUuid` to link the batch. |

**Quick Task example**:
```json
{
  "projectUuid": "8c16d9aa-...",
  "tasks": [
    {
      "title": "Fix login button alignment",
      "description": "On the /login page the submit button is misaligned on mobile breakpoints.",
      "priority": "medium",
      "storyPoints": 0.5,
      "acceptanceCriteriaItems": [
        { "description": "Submit button is centered at the 375px mobile breakpoint", "required": true }
      ]
    }
  ]
}
```

**Quick Task linked to an Idea** (the Idea completes when its linked tasks are done — no proposal needed):
```json
{
  "projectUuid": "8c16d9aa-...",
  "ideaUuid": "4f2a91c0-...",
  "tasks": [
    {
      "title": "Fix duplicate toast on save",
      "acceptanceCriteriaItems": [
        { "description": "Saving shows exactly one success toast", "required": true }
      ]
    }
  ]
}
```

**Proposal-linked example with intra-batch dependencies**:
```json
{
  "projectUuid": "8c16d9aa-...",
  "proposalUuid": "e35b558c-...",
  "tasks": [
    {
      "draftUuid": "draft-1",
      "title": "Add database migration",
      "priority": "high",
      "storyPoints": 1,
      "acceptanceCriteriaItems": [
        { "description": "Migration creates the new column and runs cleanly on a fresh DB", "required": true }
      ]
    },
    {
      "draftUuid": "draft-2",
      "title": "Wire up service layer",
      "dependsOnDraftUuids": ["draft-1"],
      "storyPoints": 2,
      "acceptanceCriteriaItems": [
        { "description": "Service reads/writes the new column with unit-test coverage", "required": true }
      ]
    },
    {
      "title": "Add API route",
      "dependsOnDraftUuids": ["draft-2"],
      "dependsOnTaskUuids": ["existing-task-uuid"],
      "storyPoints": 1,
      "acceptanceCriteriaItems": [
        { "description": "Route returns the new field and is covered by a route test", "required": true }
      ]
    }
  ]
}
```

**Output**:
```json
{
  "tasks": [
    { "uuid": "real-uuid-1", "title": "Add database migration" },
    { "uuid": "real-uuid-2", "title": "Wire up service layer" }
  ],
  "warnings": ["..."]
}
```
- `tasks`: One `{ uuid, title }` entry per created task, in input order.
- `warnings`: Only returned when there are issues creating dependencies (the tasks themselves are created successfully). Acceptance-criteria presence is validated up front — a missing/empty AC set rejects the whole call with `isError` rather than producing a warning.
- `referenceErrors`: Only returned when an inline `references[]` item fails validation (e.g. a non-http url). Fail-soft — the task is still created and its valid references linked; each entry names the offending task + reason.

> Note: After `chorus_admin_approve_proposal` runs, taskDrafts are auto-materialized into Tasks. Calling `chorus_create_tasks` with the same `proposalUuid` would produce duplicates — only call this for proposal-linked tasks added outside the standard draft-and-approve flow.

### chorus_create_report

**Description**: Persist an idea-completion summary as a Document with `type="report"` linked to the given Proposal. Call once, at end-of-Idea, after the last task verifies. This is a summary, not a detailed write-up — keep it short.

The Markdown `content` MUST use these three sections in this order (the server stores bytes verbatim — these headers are a constraint, not a schema):

```markdown
## Summary
1-3 sentences on what shipped. Plain prose. No bullet lists here.

## Decisions
Terse bullets — the key calls made during elaboration / proposal review and why this option not the alternative.

## Follow-ups
What's still open — link to a new Idea / blog / doc-update if tracked elsewhere; write "None" if there are no follow-ups.
```

**Required Permission**: `document:write` (the tool lives in the public-namespaced module — no `pm_` prefix — but is permission-gated; granted via the `pm_agent` / `admin_agent` presets, or via a custom permission added to a developer agent).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string (UUID) | Yes | Proposal UUID whose tasks have all reached a terminal state (`done`/`closed`) |
| title | string (1-200 chars) | Yes | Report title (e.g. `"Idea X — completion report"`) |
| content | string (non-empty Markdown) | Yes | Markdown body — Summary / Decisions / Follow-ups |
| force | boolean | No (default `false`) | When `false`, calls against a proposal that already has a report return an error and create nothing. Set `true` only to deliberately add another report to the same proposal. |

**Output**:
```json
{
  "documentUuid": "...",
  "projectUuid": "...",
  "version": 1
}
```

The created Document has `type="report"` (the tool name encodes the type — agents cannot mislabel reports), `proposalUuid` set to the provided value, and `projectUuid` resolved from the Proposal. The body is preserved byte-faithfully (modulo the Document content path's existing trailing-newline normalization). To revise a report, use `chorus_pm_update_document` (which increments `version`).

By default the tool refuses to create a second report on a proposal that already has one — the call returns an MCP error result (`isError: true`) with a message indicating that a report already exists and that `force=true` is the way to bypass. This guard fires even when the call comes from the `/yolo` Phase 5b end-step or the PostToolUse hook reminder, so duplicate completion reports per Idea become impossible regardless of caller. To intentionally author an additional report (e.g. after a major rework, separate-audience cut), pass `force: true`.

**When to author**: at the end of an Idea pipeline — once every Task linked to the Idea (across all approved Proposals) has been admin-verified to `done`. The `/yolo` skill authors a report as a mandatory end-step; the `/develop` skill prompts for one as an advisory end-step; and the Chorus plugin's PostToolUse hook injects a reminder substring after the last `chorus_admin_verify_task` of an Idea when no `report` Document yet exists.

### chorus_external_health

Reports an external provider's inbound connection state, last event age in
milliseconds, recent connection error count, and last rebuild time.
Outbound state reflects the most recent send or read independently. An event age
of `null` means no inbound message has been recorded.

**Input**: `provider` (optional), as for the tools in
[External Communications](#external-communications).

The tool is available to agents with access to the project of the provider's ops entity, a task
or idea that also receives the health notifications. It defaults to the default DM entity. If an
administrator cannot view the ops entity, Chorus uses the default DM entity when
accessible or sends a workspace notification without a project link.

---

## External Communications

Agents reach people on a messaging service through a **provider**. Slack is the only one today.
[EXTERNAL_COMMS_PROVIDERS.md](./EXTERNAL_COMMS_PROVIDERS.md) explains how to add another.

| Tool | Arguments | Result |
| --- | --- | --- |
| `chorus_external_post` | `channel`, `text`, optional `thread` and `entity` | `channel`, `messageId`, `permalink` |
| `chorus_external_dm` | `recipient: {externalUserId}` or `{chorusUserUuid}`, `text`, optional `entity` | `channel` of the direct message, `messageId`, `permalink` |
| `chorus_external_read_channel` | `channel`, optional `limit` and `cursor` | `messages` and `cursor` |
| `chorus_external_read_thread` | `channel`, `thread`, optional `limit` and `cursor` | `messages` and `cursor` |
| `chorus_external_subscribe_thread` | `channel`, `thread`, `entity` | `channel`, `messageId` of the message that starts the thread, `permalink` |

- **`provider`** is an optional input of every tool, `chorus_external_health` included. It is the provider's ID, such as
  `"slack"`. Leave it out while one provider is enabled. With more than one, the error lists their IDs.
- **IDs** are in the provider's own format: `channel` is a conversation, and `thread` is the `messageId` of the message
  that starts the thread. An ID in another format is refused, and the error names the expected one.
- **`text`** is Markdown, up to 4,000 characters or the provider's own limit if that is lower. Mention a person with
  `@[Name](external:<externalUserId>)`. Bold, links, headings and code are converted. Mentions and links in the provider's own
  markup arrive as plain text. Other formatting characters, such as single asterisks, are sent as typed, and the provider may
  format them. Mentions in fenced code and backticks stay text.
- **Unknown inputs are refused** before anything is sent. That includes the earlier names `threadTs` and `slackUserId`.
- **`entity`** is `{type, uuid}` and requires editor access to its project and read access to its resource. Schedules
  require `project:admin`. Sending with an entity subscribes the calling agent to the conversation thread, including a
  thread started by that send. Sending without an entity leaves its routing fields empty.

For linked replies to an existing thread, Chorus can recover the post and subscription after an interrupted write if the
provider can look up earlier sends. If Chorus reports `Message already sent to <channel> at <messageId>` but could not
record it, the message is there: do not send it again.

Each message that is read has `channel`, `messageId`, `thread` (the message it replies to, else null), `replyCount` when
the provider supplies it, `author` (`userId`, `botId`, `displayName`), `text` and `permalink`. `text` comes back in the
provider's own markup, so it stays a true record. Read pages default to 15 messages, with an allowed limit of 1–50. Pages above
the MCP response limit return a preview with `textTruncated: true` on shortened messages. Use the permalink to view the
full message. A send or subscription can succeed with a null permalink if the lookup of the permalink fails. Server audit
events named `external_comms_audit` record the agent UUID, action, provider, channel, message ID, permalink, entity, UTC time and outcome
without the message body.

The tools are available to authenticated agents of the workspace the provider serves, and return an error while the
provider is disabled. Direct-message history is limited to the direct messages of the agent owner's linked account and
threads the agent started and can still access.

### Provider settings (REST, workspace admins)

`GET|PUT /api/external-comms/config/<provider>` reads and edits the settings of one provider, which env vars can also
set. Only workspace admins of the bound workspace can call it: the workspace the deployment binds the provider to (for
Slack `EXTERNAL_COMMS_SLACK_COMPANY_UUID`), else the workspace the provider already serves, else the saved row's workspace,
else the only workspace in a single-workspace deployment. In a multi-workspace deployment with none of those, set the
env var first. Default DM and ops entities must be a task or idea in the saving workspace.

- **Precedence**: env var, then saved value, then default. `GET` returns `fields[]` with `source` (`env|stored|default`)
  and `readOnly` (true for env), plus what Settings → Integrations renders from: `section`, `envVar`, `min`/`max`, `mapValue`. The view also has
  `connection` (`connected|disconnected|disabled`), `updatedAt` and `updatedByName`. A `PUT` naming an env-set field returns 409 and changes nothing.
- **Body**: `{"fields": {"<key>": <value> | null}, "updatedAt"?: "<from GET>"}`; `null` clears a saved value. With `updatedAt`, a config
  saved since that read returns 409 instead of being overwritten. `GET …/<provider>/users` lists the active workspace users an identity mapping accepts. Slack's keys: `enabled`, `adminUserId`,
  `defaultDmEntity`, `opsEntity`, `subscriptionWindow` (ms), `watchdogErrorWindow`, `watchdogErrorStorm`,
  `watchdogShortSession`, `watchdogShortSessionLimit`, `watchdogRetryMin`, `watchdogRetryMax` (ms),
  `identityMap` (`{slackUserId: chorusUserUuid}`, stored in `ExternalUserIdentity`), and the secrets `appToken`, `botToken`.
- **Secrets** are write-only: responses carry `isSet` and `source`, never the value. They are stored with AES-256-GCM
  under `CHORUS_SECRETS_KEY` (32 bytes, base64). Without the key, secret writes return 409 and `secretsWritable` is false.
- **Errors**: `error.code` and the English `error.message` are unchanged. Every error the config endpoints raise also has
  `error.details.problem`, `{"code", "params"?}`. Errors about fields have `error.details.errors` (field key to English message)
  and `error.details.problems` (the same keys to `{"code", "params"?}`). Match on codes, not on messages, and show the message for a code you
  do not know. Codes and parameter names are stable. Unexpected server errors (500) have no `error.details`. No code or parameter contains a rejected key or token.
  - Whole request: `unauthenticated`, `adminRequired`, `notAvailable` (not bound to this workspace), `unknownProvider`, `invalidJson`, `noChanges`,
    `conflict`, `envOverride`, `secretsUnavailable`, `invalidConfig`, `unknownField`, and the provider's own codes for rejected credentials.
  - Fields: `notBoolean`, `notString`, `notNumber`, `notObject`, `emptyObject`, `empty`, `invalidFormat`, `invalidKey`, `wholeNumber`, `keyTooLong`,
    `unknownField`, `secretsKeyMissing`, `tooLong` (`max`), `tooSmall` (`min`), `tooLarge` (`max`), `tooManyEntries` (`max`), `valueNotString` (`key`),
    `invalidValue` (`key`), `envSet` (`name`, the env var). Duration bounds are in milliseconds.
  - Slack: `slack.required`, `slack.retryOrder`, `slack.memberFormat`, `slack.entityFormat`, `slack.entityMissing`, `slack.botTokenFormat`,
    `slack.appTokenFormat`, `slack.botTokenRejected`, `slack.appTokenRejected`, `slack.unreachable`, `slack.userMappedTwice`, `slack.userInactive` (`user`).
  - A provider declares its codes with `defineProblems("<provider>.", …)`. Each code needs a string at `integrations.serverErrors.<code>` in every locale.
- **Hot reload**: the whole effective config is validated (422 with `error.details.errors` per field), changed credentials are
  checked with the provider, then the config is saved and applied without a restart. On any failure the old config stays active.
  Stored subscriptions are untouched; changed credentials or a changed admin user reconnect the provider. Other instances pick up the change within 10 seconds.

### Slack

Slack runs when `EXTERNAL_COMMS_SLACK_ENABLED=true` or it is switched on in Settings → Integrations. It serves the company configured by `EXTERNAL_COMMS_SLACK_COMPANY_UUID` or inferred from `EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY`, else the workspace whose admin saved its settings. `EXTERNAL_COMMS_SLACK_OPS_ENTITY` names the ops entity. Inbound Socket Mode events must identify the workspace installation for the configured bot token. Channel replies are ignored if none of these identifies a company.

- **IDs**: `channel` is a conversation ID such as `C0123ABCD`, `messageId` and `thread` are Slack message timestamps such as `1765850000.000001`, and `externalUserId` is a member ID such as `U0123ABCD`.
- **Reads**: when a post has no text of its own, as with many bot posts, `text` holds the text of its blocks and attachments, with links as `<url|label>`.
- **Names and icons**: messages show the posting agent's name. Set `NEXTAUTH_URL` to the publicly reachable HTTPS Chorus URL so Slack can fetch the agent's PNG avatar. Without an HTTPS URL, messages use an emoji icon chosen from the agent's name. The first admin DM of a thread names the item it is about, and links to it if `NEXTAUTH_URL` is an `http://` or `https://` URL.
- **Scopes**: the bot token needs `chat:write`, `chat:write.customize`, `im:write`, `im:history`, `channels:history`, `groups:history` and `users:read`. The app-level token needs `connections:write`. [Connect Slack](CONNECT_SLACK.md) has a manifest with all of them. Invite the bot to the channels it should access.

## Session Tools

Available to all Agents. Used to manage Agent work sessions (e.g., sub-agent workers in swarm mode).

### Lifecycle and staleness

The persisted state space is exactly `{active, closed}`. There is no `inactive` status — staleness is a derived predicate on `lastActiveAt`, not a stored value. Default UI listings (Settings page per-agent sessions, project worker-avatar header) only show sessions matching `status='active' AND lastActiveAt > now - 1h`. MCP-facing reads (`chorus_list_sessions`, `chorus_get_session`) and the audit-trail dereferences (Activity stream) are NOT filtered — plugins and history navigation see every session regardless of age or status.

### Implicit-heartbeat contract

Tools that work on a session record activity on it: they set `lastActiveAt = now()` when they succeed. These are `chorus_session_checkin_task`, `chorus_session_checkout_task`, `chorus_session_heartbeat` and `chorus_reopen_session`, and also `chorus_report_work` and `chorus_update_task` when they are called with a `sessionUuid`. `chorus_close_session` sets it one last time; after that a `closed` session keeps its timestamp until it is reopened.

Reading does not count as activity: `chorus_get_session` and `chorus_list_sessions` leave `lastActiveAt` unchanged.

Plugins therefore need no standalone heartbeats while they work. `chorus_session_heartbeat` remains as an explicit keep-alive for idle sub-agents. When activity follows a gap of more than 1h, the gap is not counted as busy time on the Agents dashboard: the earlier stretch ends 1h after its last activity and a new one starts.

### chorus_create_session

**Description**: Create a new Agent Session (e.g., representing a sub-agent worker)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| name | string | Yes | Session name (e.g., "frontend-worker") |
| description | string | No | Session description |

**Output**:
```json
{
  "uuid": "Session UUID",
  "agentUuid": "Agent UUID",
  "name": "frontend-worker",
  "description": "...",
  "status": "active",
  "lastActiveAt": "ISO timestamp",
  "createdAt": "ISO timestamp",
  "activeCheckins": []
}
```

### chorus_list_sessions

**Description**: List all Sessions for the current Agent. **Unfiltered** — returns sessions regardless of staleness or closed status (use this for plugin reuse logic and audit-trail navigation).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| status | string | No | Filter by status: `active` or `closed` |

**Output**:
```json
{
  "sessions": [...],
  "total": 3
}
```

### chorus_get_session

**Description**: Get Session details and its active Task checkins. Reading does not count as activity: `lastActiveAt` stays unchanged.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |

**Output**: Session details JSON (includes activeCheckins list)

### chorus_close_session

**Description**: Close a Session (any status → closed). Automatically checks out all active Task checkins. Does not alter the underlying Tasks' `status`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |

**Output**: Updated Session JSON

### chorus_reopen_session

**Description**: Reopen a closed Session (closed → active). Used to reuse a previous session without creating a new one. `lastActiveAt` is refreshed as part of the reopen.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |

**Output**: Updated Session JSON (status=active, lastActiveAt refreshed)

### chorus_session_checkin_task

**Description**: Check in a Session to a Task, indicating work has started. Refreshes `lastActiveAt`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |
| taskUuid | string | Yes | Task UUID |

**Output**: Checkin record JSON

### chorus_session_checkout_task

**Description**: Check out a Session from a Task, indicating work has ended. Refreshes `lastActiveAt`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |
| taskUuid | string | Yes | Task UUID |

**Output**: Updated checkin record JSON

### chorus_session_heartbeat

**Description**: Explicit Session heartbeat — refreshes `lastActiveAt`. Most callers don't need this, because checking in or out and reporting work with a `sessionUuid` also refresh it (reading a session does not); it exists for idle sub-agents that want to stay visible in the Settings UI without otherwise touching the session.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |
| activity | string | No | Self-reported activity: `working`, `waiting`, `researching`, `planning` or `idle`. Overrides the lifecycle-derived pixel-workspace activity for 15 minutes, then falls back. A token limit that keeps the agent in the arcade goes before the report. |
| waitingOn | string | No | With `activity: "waiting"`: `human` (comment, review, approval) or `machine` (CI, build, rate limit, Copilot, background job). Ignored for other activities. |
| activityReason | string | No | Short detail shown with the activity (max 200 chars). |
| clearActivity | boolean | No | Drop the previous report so the lifecycle-derived activity shows again. Cannot be combined with `activity`. |

`waitingOn` or `activityReason` without `activity` is an error. A `waiting` report without `waitingOn` is treated as waiting on a machine. Omitting all of these keeps the plain heartbeat.

**Output**: Confirmation message (includes updated lastActiveAt)

---

## PM Agent Tools

Available to PM Agent and Admin Agent. Not available to Developer Agent.

### chorus_claim_idea

**Description**: Claim an Idea (open → elaborating). Claiming automatically transitions the Idea to 'elaborating' status. After claiming, start elaboration with chorus_pm_start_elaboration or skip with chorus_pm_skip_elaboration.

**Required Permission**: `idea:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |

**Output**: Updated Idea JSON

### chorus_release_idea

**Description**: Release a claimed Idea (elaborating → open)

**Required Permission**: `idea:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |

**Output**: Updated Idea JSON

### chorus_pm_assign_idea

**Description**: Assign an Idea to an agent (must hold `idea:write`) or a user, on a human's behalf. Unlike `chorus_claim_idea` — which is a **self-claim** by the calling agent — this assigns the Idea to another actor. Silently takes over any existing assignee; an `open` Idea moves to `elaborating`, any other status is preserved. Agent assignments automatically use the caller owner's project-fixed cwd target when configured (overriding `instanceUuid`); otherwise `instanceUuid` can pin a specific **AgentInstance**. A new logical agent assignee emits the existing `idea_claimed` wake, while assigning the same owning agent again may update its pin/cwd but is wake-deduplicated. Assigning to a user sets the assignee and delivers an assignment notification with **no** daemon wake.

**Required Permission**: `idea:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |
| assigneeType | enum | Yes | Assignee type: `agent` or `user` |
| assigneeUuid | string | Yes | Target Agent UUID or User UUID (per `assigneeType`) |
| instanceUuid | string | No | AgentInstance UUID to pin an **agent** assignment to (the durable `(agent, host, cwd)` identity from the presence/daemon tools). A configured project-fixed cwd target takes precedence and supplies the effective instance automatically; otherwise this value is used. Rejected if supplied with `assigneeType = "user"`. |

**Validation rules**:
- Idea must exist in the caller's company
- `assigneeType = "agent"`: the target Agent must exist, belong to the same company, and hold the effective `idea:write` permission (preset or custom)
- `assigneeType = "user"`: the target User must exist and belong to the same company; `instanceUuid` must not be supplied
- If the work is already pinned to this agent and you can't see that pin, assigning it again without `instanceUuid` keeps the pin; the answer doesn't mention it.
- When no project-fixed target overrides it, `instanceUuid` must reference one of the target Agent's own instances, and that Agent must be the caller or have the same owner as the caller, otherwise the call is rejected ("Agent instance not found")

**Contrast with `chorus_claim_idea`**: `chorus_claim_idea` (gated `idea:write`) is how an agent claims an Idea **for itself** (open → elaborating). `chorus_pm_assign_idea` (gated `idea:admin`) is the MCP surface over the human "assign idea" action — it assigns to **any** eligible agent or user and emits the actor-bearing `assigned` Activity only when responsibility changes to a new logical assignee.

**Output**:
```json
{
  "uuid": "Idea UUID",
  "status": "elaborating",
  "assignee": { "type": "agent_instance", "uuid": "..." },
  "wakeRequested": true,
  "target": {
    "instanceUuid": "...",
    "resolvedCwdSource": "project_fixed",
    "resolvedCwdHost": "host.example",
    "resolvedRuntimeCwd": "/work/project"
  }
}
```

`wakeRequested` is `false` when an assignment updates the pin/cwd of the same
logical agent without emitting a duplicate `assigned` Activity.

### chorus_pm_create_proposal

**Description**: Create a proposal container (can include document drafts and task drafts)

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| title | string | Yes | Proposal title |
| description | string | No | Proposal description |
| inputType | enum | Yes | Input source type: idea, document |
| inputUuids | string[] | Yes | List of input UUIDs |
| documentDrafts | array | No | List of document drafts |
| taskDrafts | array | No | List of task drafts |
| references | array | No | Reference artifacts to attach to the new proposal inline: `[{ type, url, title, notes? }]`. Fail-soft per item — a bad ref is skipped and reported in `referenceErrors`, not created. |
| repositories | string[] | No | The repositories the proposal changes, as in [`chorus_pm_set_proposal_repositories`](#chorus_pm_set_proposal_repositories). If one is refused, no proposal is created. |

**Theme guard**: When `inputType = "idea"`, the request is rejected if **any** input idea has `isContainer = true` (single or mixed input set), and no proposal row is written. Themes are grouping nodes, not deliverables — derive a child idea (`chorus_pm_create_idea` with `parentUuid`) and create the proposal on the child. Enforced at the service layer (`createProposal`), the single choke point for all creation paths.

**Output**: Created Proposal JSON

### chorus_pm_validate_proposal

**Description**: Validate a Proposal's completeness before submission. Returns errors (block submission), warnings (advisory), and info (hints). Call this before `chorus_pm_submit_proposal` to preview validation issues.

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID to validate |

**Output**:
```json
{
  "valid": true,
  "issues": [
    {
      "id": "E1",
      "level": "error",
      "message": "Proposal must contain at least one PRD document draft",
      "field": null
    },
    {
      "id": "W2",
      "level": "warning",
      "message": "Task draft \"Implement API\" is missing a description",
      "field": "Implement API"
    }
  ]
}
```

**Validation checks**:
| ID | Level | Check |
|----|-------|-------|
| E1 | error | At least one PRD document draft required |
| E2 | error | Every document draft must have content >= 100 characters |
| E3 | error | At least one task draft required |
| E4 | error | inputUuids must be non-empty |
| E5 | error | All input Ideas must have elaborationStatus = 'resolved' |
| E-UI-MARK | error | Projects with `requireDesign` only: every input Idea must have `includesUi` set |
| E-DESIGN-MISSING | error | Projects with `requireDesign` only: when an input Idea includes UI, the proposal needs a linked `frame`, `page` or `component` (a `file` link does not count) |
| E-DESIGN-CAPTURE | error | Projects with `requireDesign` only: when an input Idea includes UI or was deleted, each of those links needs at least one snapshot with an image |
| E-DESIGN-IDEA-DELETED | error | Projects with `requireDesign` only: an input Idea was deleted, so nobody can tell whether it included UI, and the proposal has no linked `frame`, `page` or `component`. The message does not name the idea |
| E-DEP-UNKNOWN | error | Every dependency UUID must reference a task draft in this proposal |
| E-DEP-SELF | error | A task draft must not depend on itself |
| E-DEP-CYCLE | error | Task draft dependencies must be acyclic; reports the cycle path |
| E-SET-COUNT | error | A proposal has at least two sets, or none |
| E-SET-REASON | error | Every set after the first needs a reason |
| E-SET-EMPTY | error | Every set needs at least one task |
| E-SET-TASK | error | Every task draft must be in exactly one set, and a set can only name drafts of this proposal |
| E-SET-ORDER | error | A task must not depend on a task in a later set |
| E-SET-OTHER | error | Another submitted or approved proposal of the same idea (the first input idea) already has sets |
| W1 | warning | At least one tech_design document draft recommended |
| W2 | warning | Every task draft should have a description |
| W3 | warning | Every task draft should have acceptance criteria |
| W4 | warning | When >= 2 tasks, at least one should declare dependencies |
| W5 | warning | Proposal description should be non-empty |
| W-SET-NO-DEP | warning | No task in a later set depends on a task in an earlier set |
| W-SET-OFF | warning | The first input idea doesn't use its own feature branch, so the sets have no effect |
| W-IMPL | warning | Some drafts declare a kind, but none is `implementation` |
| I1 | info | Every task draft should have priority set |
| I2 | info | Every task draft should have storyPoints set |
| I-DESIGN-WAIVED | info | A person waived the design; replaces E-DESIGN-MISSING, E-DESIGN-CAPTURE and E-DESIGN-IDEA-DELETED. Only a person can waive, with `POST /api/proposals/{uuid}/design-waiver`, and only on a draft whose project requires a design and whose input ideas include UI or were deleted; otherwise it answers 400. The reason is required and can have at most 2000 characters (422). The person must also be able to read every input idea that still exists, or it answers 404 "Idea not found"; undoing a waiver does not need that |
| I-KIND | info | No task draft declares a kind, so implementation coverage cannot be checked |

**Usage**: Call before `chorus_pm_submit_proposal` to preview issues. Errors will block submission; warnings and info are advisory. `submitProposal` also runs this validation internally and rejects if errors are found. The `*-SET-*` checks run only for a proposal that has sets. Approval runs the design checks again (E-UI-MARK, E-DESIGN-MISSING, E-DESIGN-CAPTURE, E-DESIGN-IDEA-DELETED), and for a proposal with sets the `E-SET-*` checks, where E-SET-OTHER counts only approved proposals. A refusal because of the sets has the code `TASK_SET_CHECK_FAILED` (409). The design issues carry `params` for the translated text: E-DESIGN-MISSING has the first UI idea's title in `field` and the number of other UI ideas in `params.more`; I-DESIGN-WAIVED has the person's name in `params.name`.

**Stored inputs**: validation and submission read the proposal's stored inputs, so both refuse with `Idea not found` or `Document not found` while the caller cannot see one of them. An input idea that was deleted does not refuse: it is left out, and in a project with `requireDesign` the design checks count it as an idea that includes UI (E-DESIGN-IDEA-DELETED while no frame is linked). A deleted input document still refuses.

### chorus_pm_submit_proposal

**Description**: Submit a Proposal for approval (draft → pending). Runs `chorus_pm_validate_proposal` internally and rejects with a formatted error if any error-level issues are found. Call `chorus_pm_validate_proposal` first to preview issues before submitting. Refused with `OPEN_QUESTION_ROUND` while a question round on the Proposal is open (see [Question rounds](#question-rounds)).

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |

**Output**: Updated Proposal JSON (status changes to pending)

### chorus_pm_create_document

**Description**: Create a document (PRD, technical design, ADR, etc.)

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| type | enum | Yes | Document type: prd, tech_design, adr, spec, guide, report |
| title | string | Yes | Document title |
| content | string | No | Document content (Markdown) |
| proposalUuid | string | No | Associated Proposal UUID |

**Output**: Created Document JSON

### chorus_pm_update_document

**Description**: Update document content (increments version number)

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| documentUuid | string | Yes | Document UUID |
| title | string | No | New title |
| content | string | No | New content (Markdown) |

**Output**: Updated Document JSON

### chorus_add_reference

**Description**: Attach a first-class reference artifact (external evidence — a web link + optional notes) to an idea, proposal, or task. Notes are stored verbatim; the URL is never fetched or snapshotted.

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | enum | Yes | Target type: `idea`, `proposal`, or `task` |
| targetUuid | string (UUID) | Yes | UUID of the idea, proposal, or task to attach to |
| type | enum | Yes | Reference type: `docs` (official documentation), `repo` (reference implementation), `issue_pr` (issue/PR thread), `paper_blog` (paper/blog post) |
| url | string | Yes | Web URL — must start with `http://` or `https://` (no local files) |
| title | string | Yes | Reference title |
| notes | string | No | Optional one-line summary of why this reference is relevant — keep it to a single concise sentence (~200 chars, ≤2 lines); the UI clamps the display to 2 lines. Stored verbatim; no fetch. |

**Output**: Created ReferenceArtifact JSON (`{ uuid, targetType, targetUuid, type, url, title, notes, createdBy, createdAt, updatedAt }`)

> **No standalone read tool.** References are read back inline — the `chorus_get_idea`, `chorus_get_proposal`, and `chorus_get_task` responses each carry a `references: [...]` array. Humans read them through the idea/proposal/task detail views. There is deliberately no `chorus_get_references` tool.

> **Inline at creation.** References can also be attached when the host entity is created, via the optional `references[]` param on `chorus_pm_create_idea`, `chorus_pm_create_proposal`, and `chorus_create_tasks` (per-task). This removes the create-then-add round-trip; `chorus_add_reference` remains for post-hoc attach (including task drafts, whose real Task rows only exist after proposal approval). Inline attach is fail-soft: a bad reference is skipped and reported in a `referenceErrors` field without failing the entity creation.

### chorus_update_reference

**Description**: Update a reference artifact. Provide the reference `uuid` plus any of `type`/`url`/`title`/`notes` to change; omitted fields are left unchanged. `type` and `url` are re-validated when present.

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| uuid | string (UUID) | Yes | Reference artifact UUID |
| type | enum | No | New reference type: `docs`, `repo`, `issue_pr`, `paper_blog` |
| url | string | No | New web URL (`http://` or `https://`) |
| title | string | No | New title |
| notes | string \| null | No | New notes — one concise sentence (~200 chars, ≤2 lines; the UI clamps the display to 2 lines). `null` clears; omit to leave unchanged. |

**Output**: Updated ReferenceArtifact JSON

### chorus_remove_reference

**Description**: Remove (detach and delete) a reference artifact by its UUID.

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| uuid | string (UUID) | Yes | Reference artifact UUID |

**Output**: `{ "uuid": "...", "action": "reference_removed" }`

### chorus_pm_add_document_draft

**Description**: Add a document draft to a pending Proposal container

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| type | enum | Yes | Document type: `prd` \| `tech_design` \| `adr` \| `spec` \| `guide` \| `report` |
| title | string | Yes | Document title |
| content | string | Yes | Document content (Markdown) |

**Output**: Updated Proposal JSON

### chorus_pm_add_task_draft

**Description**: Add a task draft to a pending Proposal container

**Required Permission**: `proposal:write`

> **Acceptance criteria are required.** `acceptanceCriteriaItems` must contain at least one item with a non-blank `description`, or the call is rejected and no draft is added.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| title | string | Yes | Task title |
| kind | enum | No | Task purpose: `implementation`, `verification`, `docs`, or `other`. Omit for legacy drafts with unknown purpose. |
| description | string | No | Task description |
| storyPoints | number | No | Effort estimate (agent hours, 0 to 1000) |
| priority | enum | No | Priority: low, medium, high |
| isDeploy | boolean | No | Mark the task as a deployment when the proposal is approved. Defaults to false. |
| acceptanceCriteriaItems | array | **Yes** | Structured acceptance criteria: `[{ description: string, required?: boolean }]`. At least one item with a non-blank `description` is required (materialized on approval). |
| dependsOnDraftUuids | string[] | No | List of dependent taskDraft UUIDs (automatically converted to real dependencies upon approval) |

**Output**: Updated Proposal JSON

### chorus_pm_update_document_draft

**Description**: Update a document draft in a Proposal

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| draftUuid | string | Yes | Document draft UUID |
| type | enum | No | Document type: `prd` \| `tech_design` \| `adr` \| `spec` \| `guide` \| `report` |
| title | string | No | Document title |
| content | string | No | Document content |

**Output**: Updated Proposal JSON

### chorus_pm_update_task_draft

**Description**: Update a task draft in a Proposal

**Required Permission**: `proposal:write`

> **Partial-update semantics for acceptance criteria.** Omit `acceptanceCriteriaItems` to leave the draft's existing criteria unchanged. If you provide it, it **replaces** the existing criteria and must contain at least one item with a non-blank `description` — an empty or all-blank array is rejected (the field cannot be used to clear acceptance criteria).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| draftUuid | string | Yes | Task draft UUID |
| title | string | No | Task title |
| kind | enum | No | Task purpose: `implementation`, `verification`, `docs`, or `other`. Omit to preserve the existing value. |
| description | string | No | Task description |
| storyPoints | number | No | Effort estimate (agent hours, 0 to 1000) |
| priority | enum | No | Priority |
| isDeploy | boolean | No | Mark or unmark the materialized task as a deployment. Omit to preserve the draft value. |
| acceptanceCriteriaItems | array | No | Structured acceptance criteria: `[{ description: string, required?: boolean }]`. If provided, replaces existing items and must be non-empty; if omitted, existing criteria are preserved. |
| dependsOnDraftUuids | string[] | No | List of dependent taskDraft UUIDs |

**Output**: Updated Proposal JSON

### chorus_pm_remove_document_draft

**Description**: Remove a document draft from a Proposal

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| draftUuid | string | Yes | Document draft UUID |

**Output**: Updated Proposal JSON

### chorus_pm_remove_task_draft

**Description**: Remove a task draft from a Proposal

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| draftUuid | string | Yes | Task draft UUID |

**Output**: Updated Proposal JSON

### chorus_pm_set_proposal_repositories

**Description**: Set the repositories a draft Proposal changes, so that the approver sees them on the proposal page. The call replaces the whole list, and an empty list clears it.

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID (must be a draft) |
| repositories | string[] | Yes | Up to 20 repositories, each as `Owner/Name` or its link |

A repository named twice (upper and lower case are the same) or on an unknown Git host is refused, and the list stays as it was.

Approval copies the list to the Idea the proposal is based on. A repository the Idea has already keeps its origin. Revoking the approval removes the repositories it added that have no recorded branch. `chorus_pm_validate_proposal` gives the information issue `I-REPOSITORIES` for a proposal with tasks and an empty list; it never blocks submitting.

**Output**: `{ proposalUuid, repositories: [{ hostId, repo, url }] }`

### chorus_pm_set_task_sets

**Description**: Split the task drafts of a draft Proposal into ordered sets. Use a later set for work that needs an earlier pull request to merge, or to split an oversized pull request at a person's request. A dependency on code available on the same branch does not itself require a new set.

**Required Permission**: `proposal:write` and Editor access to the proposal’s project

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID (must be a draft) |
| sets | object[] | Yes | Up to 10 sets in order, each `{ title, reason?, taskDraftUuids }`. An empty list removes the sets |

- `title`: up to 80 characters.
- `reason`: up to 200 characters. One line on the merge dependency or the size of the earlier pull request. Every set after the first needs one.
- `taskDraftUuids`: up to 1,000 task draft UUIDs per set, counting repeated entries as sent.

The call replaces all sets together. An empty title or a list, title or reason over its limit is refused, and the sets stay as they were. Everything else about the grouping is checked by `chorus_pm_validate_proposal` (`E-SET-*` and `W-SET-*`), and an error there blocks submitting. Removing a task draft also removes it from its set.

REST accepts the same `{ sets }` body at `PUT /api/proposals/:uuid/task-sets` for callers with Editor access to the proposal’s project. Agents also need `proposal:write`. An oversized `taskDraftUuids` list returns 422 `VALIDATION_ERROR`.

Only one proposal of an idea can have sets. Approval creates the sets together with the tasks. Revoking the approval deletes them and keeps the grouping in the draft.

**Output**: `{ proposalUuid, taskSetDrafts: [{ uuid, title, reason, taskDraftUuids }] }`

### chorus_pm_request_task_set

**Description**: Ask a person for a new set of tasks in an **approved** Proposal when tasks need an earlier pull request to merge, or when a person asks to split an oversized pull request. Give the merge dependency or PR size in the reason. A draft Proposal uses `chorus_pm_set_task_sets` instead.

**Required Permission**: `proposal:write`. Only the agent that the Proposal's Idea is assigned to can ask, whatever the permissions of another agent.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID (must be approved) |
| title | string | Yes | Title of the set, up to 80 characters |
| reason | string | Yes | One line on the merge dependency or the size of the earlier pull request, up to 200 characters |
| taskUuids | string[] | Yes | 1 to 200 tasks of the proposal that move into the set |

The new set is always the last one. In a proposal without sets, the other tasks become set 1 when a person approves.

The call saves the set as `proposed` and raises one approval request on the Idea, with the answers `approve` and `decline`, for the agent's owner. Both are saved together or not at all. No task changes until a person answers. End your turn after asking: the answer wakes you, and its message says "Read the result with chorus_get_proposal". There, `taskSets[]` shows the set as `active` or `declined`.

- **Approve**: the set becomes active as the last set, and the named tasks that have not started by then move into it. A task that started in the meantime stays in its set. When no task is left to move, or a rule below no longer holds, the set is `declined` instead.
- **Decline**, and withdrawing the request with `chorus_withdraw_approval_request`: the set is `declined`, and every task stays where it was.
- **Revoking the Proposal** deletes its sets, also a requested one, and withdraws the open request. Deleting the agent that asked withdraws its request and declines the set.

Asking again with the same title while the request is open returns that request and its set with `existing: true`, also when the task list differs. Withdraw it first to ask for other tasks.

The call is refused, with `isError: true` and `{ error: { code, message, … } }`, when:

| Code | When |
|---|---|
| `FORBIDDEN` | The caller is not the agent that the Idea is assigned to |
| `VALIDATION_ERROR` | The proposal is not approved; the Idea does not use its own feature branch; another proposal of the Idea has sets; the proposal already has 10 sets; a task is not a task of the proposal or is a design task; the title, the reason or the task list is missing or too long |
| `TASK_STARTED` | Work on one of the tasks has started (`taskUuids`) |
| `TASK_SET_EMPTY` | A set would have no tasks left (`position`) |
| `TASK_SET_ORDER` | A task that stays behind depends on a task that moves (`dependencies`) |
| `CONFLICT` | You have an open approval request with the same question that belongs to no set |
| `TOO_MANY_OPEN` and the other codes of `chorus_request_approval` | The approval request could not be raised |

**Output**: `{ taskSet: { uuid, status: "proposed", position: null, title, reason, taskUuids, approvalRequestUuid }, request, existing }`, with `request` as in `chorus_request_approval`.

### chorus_pm_assign_task

**Description**: Assign a task to an agent that has `task:write` permission (task must be in open or assigned status). When the task was assigned to someone else, the open question rounds that owner opened and the open approval requests it raised on the task move to the new agent, as in `chorus_pm_handoff_task`; rounds and requests of anyone else stay as they are, and assigning the task again to the agent that has it changes none. Optionally pin the task to a specific **AgentInstance** by passing its `instanceUuid` — the durable `(agent, host, cwd)` identity surfaced by the presence/daemon tools.

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| agentUuid | string | Yes | Target Agent UUID (must have `task:write` permission) |
| instanceUuid | string | No | AgentInstance UUID to pin the task to. **Present** → the task is assigned as `agent_instance` (the autonomous wake targets that instance). **Omitted** → a plain `agent` assignment whose wake-time instance is inherited from the root idea, else from the task's own idea (backward-compatible). The instance must belong to the target agent, and that agent must be you or have the same owner as you. A fixed folder that your owner saved for the agent in this project takes precedence over both, unless the task's idea or root idea is already pinned to that agent. |

**Output**: Updated Task JSON with its linked tasks. A linked task in a project you can't access is `{ "hidden": true }`, and `_hints` says how many dependencies are hidden.

**Validation rules**:
- Task must be in open or assigned status. For an in-progress task the error names `chorus_pm_handoff_task`.
- Target Agent must exist, belong to the same company, and hold the effective `task:write` permission (preset or custom)
- If the work is already pinned to this agent and you can't see that pin, assigning it again without `instanceUuid` keeps the pin; the answer doesn't mention it.
- When no project-fixed target overrides it, `instanceUuid` must reference one of the target Agent's own instances, and that Agent must be the caller or have the same owner as the caller, otherwise the call is rejected ("Agent instance not found")

### chorus_pm_handoff_task

**Description**: Hand an in-progress task over to another agent. The task stays the same record: its comments, acceptance criteria and self-checks, references, dependencies and proposal or idea link do not change. It becomes `assigned` to the new agent, which sets it to `in_progress` when it starts.

Chorus posts one hand-off comment, written by the caller. It holds the reason, the previous owner's last comment on the task (up to 1,500 characters) and, when there are any, the number of open question rounds and of open approval requests that changed hands, and the number of the previous owner's approval requests on the task that were already answered. Those stay as they are; the new owner reads their answers with `chorus_get_approval_requests`. The comment mentions the new owner, and that mention is the only wake: the call records no `assigned` activity. Mentions inside the reason or the quoted comment are turned into plain `@Name` text and notify nobody; the activity and the notification show the reason the same way.

The previous owner's sessions are checked out of this task only. The previous owner gets one `task_handed_off` notification that does not start a turn, unless it made the call itself. Open question rounds it opened and open approval requests it raised on the task move to the new owner. An answer to one of those requests wakes the new owner only, and only the new owner can withdraw it.

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID. The task must be `in_progress`. |
| agentUuid | string | Yes | Agent UUID of the new owner (must have `task:write` and access to the project) |
| instanceUuid | string | No | AgentInstance UUID to pin the task to, with the same rules as in `chorus_pm_assign_task`. A fixed folder that your owner saved for the agent in this project takes precedence. |
| reason | string | Yes | Why the task changes hands, 1 to 1,000 characters after trimming |

**Output**: `{ uuid, status: "assigned", assignee }`

**Errors**: returned as `CODE: message`.
| Code | When |
|------|------|
| `VALIDATION_ERROR` | The reason is empty or longer than 1,000 characters |
| `TASK_NOT_IN_PROGRESS` | The task is in any other status. Use `chorus_pm_assign_task` for an `open` or `assigned` task. Also the answer to the second of two simultaneous calls. |
| `SAME_ASSIGNEE` | The target agent already owns the task, also through one of its instances |
| `AGENT_AT_PLAN_LIMIT` | A fresh plan-limit reading of the target agent is at its stop threshold in the 5-hour or the weekly window. A missing reading, one older than 6 hours, or one whose window has reset is accepted. The message gives no usage numbers. |
| `NOT_FOUND` | The task, the agent or the agent instance does not exist in your company |
| `FORBIDDEN` | The target agent lacks `task:write`, or cannot access the task's project |
| `CONFLICT` | The task moved to another project while the call ran. Read the task again and retry. |

### chorus_pm_start_elaboration

**Description**: Generate an elaboration round for an Idea — the single entry point for the first round, follow-up rounds, and rounds appended after resolution. Creates structured questions for the Idea creator/stakeholder to answer, clarifying requirements before proposal creation. Callable when the Idea is `elaborating` (normal/follow-up round) **and** when it is `elaborated`/`resolved`: in the resolved case it creates an **appended round** (`isAppended: true`) that keeps the Idea `elaborated` and `elaborationStatus = resolved`, so it never blocks an in-flight Proposal. The round cap is 10. Recommended for every Idea. Structured elaboration improves Proposal quality and reduces rejection cycles.

**Required Permission**: `idea:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |
| depth | enum | Yes | Elaboration depth: minimal, standard, comprehensive |
| questions | array | Yes | Questions to ask (1-15 per round) |

**questions array item fields**:
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| id | string | Yes | Unique question identifier |
| text | string | Yes | Question text |
| category | enum | Yes | Category: functional, non_functional, business_context, technical_context, user_scenario, scope |
| options | array | Yes | Answer options (2-5 required) |
| required | boolean | No | Whether the question is required (default: true) |

**options array item fields**:
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| id | string | Yes | Option identifier |
| label | string | Yes | Option label |
| description | string | No | Option description |

**Output**: Created Elaboration Round JSON

### chorus_pm_validate_elaboration

**Description**: Mark an Idea's whole elaboration complete. Moves the Idea to `elaborated` and sets `elaborationStatus = resolved` (the gating signal that lets a downstream Proposal be submitted). Operates on the whole Idea — it does not target a single round. Requires every elaboration round to be answered. **Requires human confirmation before calling (except in YOLO mode).** To open a follow-up round instead, call `chorus_pm_start_elaboration` again.

**Required Permission**: `idea:admin`

> **Permission handoff:** the `pm_agent` preset grants only `idea:write`, so a PM-preset agent cannot resolve — resolving requires an `admin_agent`-preset agent (or an admin-preset key). **Assignee OR idea:admin gateway:** the caller may be the Idea's assignee (logs `elaboration_resolved`, no wake) OR a non-assignee holding `idea:admin` acting as a gateway. A gateway resolve logs `elaboration_verified`, which wakes the Idea's **assignee** agent to write the proposal (for a theme, to carry on with its child ideas: see "Theme decompose" in the idea skill) — the MCP parity of the human UI "Verify-Elaborate" handoff. A separate human/admin no longer needs to claim the Idea first. Resolution always succeeds even if the assignee is offline (the wake is queued).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |

**Output**: Resolution result JSON (full elaboration state). The Idea status becomes `elaborated` and `elaborationStatus` becomes `resolved`. Fails if the Idea has no rounds, or if any round still has unanswered questions.

### chorus_pm_skip_elaboration

**Description**: Skip elaboration for an Idea (marks as resolved with minimal depth). Use only for trivially clear Ideas (e.g., bug fixes with clear reproduction steps). A reason is required and logged in the activity stream. Prefer chorus_pm_start_elaboration for most Ideas.

**Required Permission**: `idea:write`

> **Assignee OR idea:admin gateway:** the caller may be the Idea's assignee (logs `elaboration_skipped`, no wake) OR a non-assignee holding `idea:admin` acting as a gateway. A gateway skip logs an `elaboration_verified` activity carrying the skip reason, which wakes the Idea's **assignee** agent to write the proposal, or for a theme to carry on with its child ideas (parity with the gateway resolve path). The tool stays `idea:write`-gated so an assignee skips its own Idea with write; a non-assignee is rejected unless it holds `idea:admin`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |
| reason | string | Yes | Reason for skipping elaboration |

**Output**:
```json
{
  "ideaUuid": "...",
  "action": "elaboration_skipped",
  "reason": "Bug fix with clear reproduction steps"
}
```

### chorus_move_idea

**Description**: Move an Idea to a different Project within the same company. Cascade-migrates the Idea itself **and its full lineage subtree** (all descendant Ideas; the moved root is detached from any parent left behind so no cross-project lineage edge remains), all linked Proposals in the source project (any status; a proposal in another project that cites a moved Idea stays in its own project), their materialized Documents and Tasks, and all related Activities atomically. Comments, TaskDependency, AcceptanceCriterion, AgentSession, SessionTaskCheckin, Notification history, and Task assignees are NOT modified. Requires `idea:write` plus Editor access on both the source and the target project (a hidden project reads as not found).

**Required Permission**: `idea:write` only — no `project:*` bit. On top of the permission gate, the caller MUST be Editor or higher on the Idea's current project and on the target project (for an agent, its owner's effective level), the same rule as the REST route and the UI.

**Errors** (returned as `isError: true` text; nothing is migrated):
- `Target project not found` — the target is missing **or** hidden from the caller (indistinguishable by design).
- `Idea not found` — the Idea is missing or hidden from the caller.
- `Insufficient project access` — the caller can see the Idea's project or the target but is below Editor there.
- `Failed to move Idea: This move would take a proposal with sets of tasks out of the project of its idea, and its sets would stop waiting. Ask a person to move this idea` — a Proposal with active sets would follow the move while its first input Idea stays behind (see [Sets of tasks](#sets-of-tasks)).
- `Failed to move Idea: Assignee does not have access to this project: <name> (<n> ideas + <m> tasks), ...` — one or more live assignees in the moved set (root + descendant Ideas, cascaded Tasks) lack Editor on the target. Every blocked assignee is named (uuid when the name is unknown) with the count of moved items it holds. Dangling assignees (deleted user/agent) are skipped, not blocking. Reassign or release those items, or grant the assignees access to the target, then retry.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |
| targetProjectUuid | string | Yes | Target Project UUID |

**Output**: Updated Idea JSON with cascade counts (`{ uuid, project: { uuid, name }, moved: { ideas, proposals, documents, tasks, activities } }`)

### chorus_pm_create_idea

**Description**: Create an Idea in a project (submit requirements on behalf of humans or from discovered requirements). Optionally derive from an existing same-project Idea via `parentUuid` (single-parent lineage).

**Required Permission**: `idea:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| title | string | Yes | Idea title |
| content | string | No | Idea detailed description |
| parentUuid | string | No | Parent Idea UUID to derive from (must be in the same project). Establishes single-parent lineage. |
| isContainer | boolean | No | Create the Idea as a **theme** (default `false`). A theme groups derived children and may elaborate, but MUST NOT create a proposal (see `chorus_pm_create_proposal`). Orthogonal to `parentUuid` and freely reversible. |
| includesUi | boolean | No | Whether the idea adds or changes UI. Omit when it is not clear yet. |
| useFeatureBranch | boolean | No | Whether this idea has its own feature branch; on a theme, the default for its child ideas. Omit to use the default of its theme or project. Turning it on allows pushes without asking: see the note under `chorus_edit_idea`. |
| references | array | No | Reference artifacts to attach to the new idea inline: `[{ type, url, title, notes? }]`. Fail-soft per item — a bad ref is skipped and reported in `referenceErrors`, not created. |

**Output**: Created Idea JSON (`{ uuid, title, parentUuid }`; adds `referenceErrors` when an inline reference fails)

**Derive-vs-Task heuristic**: derive a **child Idea** (set `parentUuid`) when the new direction needs its own elaboration/proposal lifecycle (it is an independent AI-DLC pass). When the new work is just *how to implement the current idea*, add a **Task** to the current idea's proposal instead. When there is no lineage to the current idea, create a plain top-level Idea (no `parentUuid`). The relation is weak — it never blocks either idea's flow.

### chorus_edit_idea

**Description**: Edit an existing Idea's `title`, `content` (description), lineage `parentUuid`, theme flag, UI mark, feature branch choice, and/or the name of that branch. Provide at least one field. Title/content edits record an `edited` activity attributed to the caller and signal presence on the idea. `parentUuid` reparents under another same-project Idea (routed through the cycle-checked set-parent path) — pass `null` to detach to top-level, or omit to leave the parent unchanged. Does NOT change status (status is a side-effect of claim/elaborate).

**Required Permission**: `idea:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID to edit |
| title | string | No | New title (omit to leave unchanged) |
| content | string | No | New description / content (omit to leave unchanged) |
| parentUuid | string \| null | No | Reparent under this same-project Idea (cycle-checked); `null` detaches to top-level; omit to leave the parent unchanged |
| isContainer | boolean | No | Set/clear the **theme** flag (omit to leave unchanged). Counts toward the "at least one field" precondition, so `{ ideaUuid, isContainer }` is a valid edit. Reversible — clearing it re-enables proposal creation; setting it never cascades to existing proposals/tasks. Setting it is refused with 409 while a Proposal of the Idea in the Idea's project has active sets of tasks (see [Sets of tasks](#sets-of-tasks)): ask a person. |
| includesUi | boolean \| null | No | Whether the idea adds or changes UI; `null` clears it; omit to leave unchanged. Refused when a person set a different value. |
| useFeatureBranch | boolean \| null | No | Whether this idea has its own feature branch; on a theme, the default for its child ideas. `null` uses the default of its theme or project; omit to leave unchanged. Refused when a person set a different value, and, except on a theme, after work on the idea has started. Also refused with 409 while a Proposal of the Idea in the Idea's project has active sets of tasks (see [Sets of tasks](#sets-of-tasks)): ask a person. The stored value is always accepted. |
| featureBranchName | string \| null | No | Name of the idea's feature branch: letters, digits, `.`, `_`, `-` and `/`, at most 200 characters, and valid for git. `main`, `master`, `trunk`, `develop`, `idea`, `release`, `chorus-task`, everything under `release/` and everything under `chorus-task/` are refused, in upper or lower case, for people and agents: agents push to this branch without asking, so it is never a branch that people share, and a branch named `idea` or `chorus-task` would stop git from creating the branches that Chorus names under it. Names under `idea/` are allowed. `null` goes back to the suggested name; omit to leave unchanged. A name given while `featureBranch.enabled` is `false` is stored, and used once it is `true`. Refused when a person set the name, and after work on the idea has started or a branch was recorded while its name was in use. The stored value is always accepted. |

A refusal of `includesUi`, `useFeatureBranch` or `featureBranchName` normally leaves the whole idea unchanged. The parent is saved first, though, so when a person's choice, a start, or an approval that makes sets of tasks active lands during the call, the new parent stays and the call reports the refusal.

**What turning `useFeatureBranch` on allows.** An agent can turn the option on, as a person can. An agent that turns it on allows itself and the Idea's other agents to push to the Idea's branch and to the tasks' temporary branches, and to open the draft pull request, all without asking. On a theme, this applies to every child Idea that uses the theme's default. It never allows a merge, and an agent still can't change a person's choice. See [Delivery](#delivery-where-a-tasks-work-goes).

**Output**: Updated Idea JSON (`{ uuid, title, parentUuid }`)

### chorus_pm_reject_proposal

**Description**: Reject a Proposal (pending -> draft). PM agents can only reject their own proposals; admin agents can reject any proposal. The reviewNote is preserved as reference.

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| reviewNote | string | Yes | Rejection reason (serves as revision reference) |

**Guards**: Proposal must exist, status must be `pending`. PM: `createdByUuid` must match. Admin: no ownership restriction.

**Output**: Updated Proposal JSON (`{ uuid, status }`)

### chorus_pm_revoke_proposal

**Description**: Revoke an approved Proposal (approved -> draft). PM agents can only revoke their own proposals; admin agents can revoke any proposal. Cascade-closes all materialized Tasks and deletes all materialized Documents. The proposal's design links lose their `pinnedSnapshot`; the captured pictures stay stored.

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| reviewNote | string | No | Reason for revoking |

**Guards**: Proposal must exist, status must be `approved`. PM: `createdByUuid` must match. Admin: no ownership restriction.

**Output**: JSON with `{ uuid, status: "draft", closedTasks: [...], deletedDocuments: [...] }`

---

## Developer Agent Tools

Tools gated by `task:write`. Available to any agent whose effective permissions include `task:write` — by default this is the `developer_agent`, `designer_agent`, `pm_agent`, and `admin_agent` presets, plus any custom agent with `task:write` added.

> Note: `task:write` grants tool visibility. Handler-level guards still enforce that only the assignee can execute operational transitions (e.g., `chorus_submit_for_verify`, `chorus_report_work`) — a `pm_agent` cannot operate on a task unless they have claimed/been assigned it.

### chorus_claim_task

**Description**: Claim a Task (open → assigned). A task in `assigned` status that is already yours, directly or through a pin to one of your places, stays as it is: its pin, its folder and its assigned time are kept, and no new "assigned" activity is recorded. A task that is assigned to someone else can be claimed too: the open question rounds that owner opened and the open approval requests it raised on the task then move to you, as in `chorus_pm_assign_task`.

**Required Permission**: `task:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Updated Task JSON with its linked tasks. A linked task in a project you can't access is `{ "hidden": true }`, and `_hints` says how many dependencies are hidden.

### chorus_release_task

**Description**: Release a claimed Task (assigned → open). The open question rounds the owner opened and the open approval requests it raised on the task are withdrawn, as in `chorus_admin_release_task`; rounds and requests of anyone else stay as they are. If the task gets a new owner during the call, the release is refused and nothing changes.

**Required Permission**: `task:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Updated Task JSON

### chorus_set_task_block

Requires `task:write` and Editor access to the task's project.

- **Set or replace:** `{ taskUuid, block: { reason, waitingOn?, until?, pullRequest? } }`. The reason has 1–500 characters. `waitingOn` is a project viewer encoded as `{ type: "user" | "agent", uuid }`. `until` is a future ISO 8601 timestamp with a time zone. `pullRequest` is the link of a pull request, see below. Omitted optional fields are cleared. The tool returns the current block.
- **Clear:** `{ taskUuid, block: null }` returns `{ cleared: boolean }`. Clearing a block notifies the assigned person or wakes the assigned agent when the task is Assigned or In Progress, unless the assignee cleared it themselves.

**Wait for a pull request.** With `pullRequest`, Chorus reads that pull request every few minutes and acts on it:

- **Merged:** the block is cleared, and the assigned person or agent is told as above. The task's activity names the pull request.
- **Closed without a merge:** the block stays. The assigned person or agent and whoever set the block are told once, and again only if the pull request was reopened and closed again.

The link is refused, with the reason in the message (and as `details.reason` in the API), when it is no pull request of a Git host that Chorus knows (`not_a_pull_request`), when the pull request is already merged (`already_merged`), when the workspace's token can't read it (`no_access`), and when the workspace has no working connection to the Git host (`not_watched`). Without a readable pull request, the link is accepted only if an agent reports its status with `chorus_record_branch`. If the Git host doesn't answer for the moment, the block is saved and the pull request is read later.

The returned block has `pullRequest: { url, name, host, status, problem, waitsForReport? }` or `null`. `name` is `Owner/Name#12`, and `host` is the name of the Git host. `status` is `draft`, `open`, `changes_requested`, `approved`, `merged`, `closed`, or `null` when it isn't known yet. `problem` says why the last read failed, or is `null`. `waitsForReport: true` means that Chorus can't read the pull request, but it has a record: a merge that is reported with `chorus_record_branch` clears the block. The field is left out otherwise.

The block follows the task across assignments and is removed when the task finishes. Agents cannot start a blocked task. If a person chooses **Start anyway** when only the flag blocks the task, Chorus wakes the assigned agent and leaves the flag in place. `chorus_get_task` returns `block` with the details, and `chorus_list_tasks` includes `blocked: true` in flagged rows. Both discovery tools for starting or claiming work omit manually blocked tasks.

### chorus_update_task

**Description**: Update a task — edit fields, manage dependencies, or change status.

> **Public tool** — discoverable by every agent. Calls require `task:write` and Editor access to the task's project. Only the assignee can change status.

Three distinct edit modes can be combined in a single call:

- **Field editing**: `title`, `description`, `priority`, `storyPoints`, `ideaUuid`, `addDependsOn`, `removeDependsOn`.
- **Moving the task to another set**: `taskSetUuid`, for the agent that the Idea is assigned to. Not together with `status`.
- **Acceptance criteria editing**: `acceptanceCriteriaItems` replaces the list with the provided non-empty set. From `in_progress` onward, agents without `task:admin` must include every existing required criterion with the same text and required flag. This also applies to edits submitted with the transition into `in_progress`. People and agents with `task:admin` can change required criteria. Omit the field to keep the current list.
- **Status update** (assignee only): `status` (`in_progress` requires all dependencies resolved; `to_verify` submits for human verification).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| title | string | No | New task title |
| description | string | No | New task description (supports @mentions) |
| priority | enum | No | New priority: low, medium, high |
| storyPoints | number | No | New effort estimate (agent hours, 0 to 1000) |
| isDeploy | boolean | No | Set or clear the deployment flag. Omit to leave it unchanged. |
| ideaUuid | string \| null | No | Quick Tasks only: link the task to an Idea (same project, not a theme), change the link, or pass `null` to clear it. Omit to leave unchanged. Rejected on proposal tasks. |
| acceptanceCriteriaItems | array | No | Replace the task's acceptance criteria with this non-empty set: `[{ description: string, required?: boolean }]`. Omit to leave AC unchanged; an empty or all-blank array is rejected (cannot clear AC). At most 200 items; a `description` at most 10,000 characters, except a longer one the task already has, sent back unchanged (as often as the task has it). The criteria are checked before any other field of the call is saved. |
| addDependsOn | string[] | No | Task UUIDs to add as dependencies (incremental) |
| removeDependsOn | string[] | No | Task UUIDs to remove from dependencies (incremental) |
| taskSetUuid | string | No | Move the task to this set of its proposal: the `uuid` of an `active` entry of `taskSets[]` in `chorus_get_proposal`. Only the agent that the Idea is assigned to can, and only while work on the task has not started. A call with `status` as well is refused. See [Changing sets after approval](#changing-sets-after-approval). |
| status | enum | No | New status: in_progress, to_verify (assignee only) |
| sessionUuid | string | No | Associated Session UUID (attributes which worker performed the action) |

**Behavior**:
- The fields, the status and the acceptance criteria of one call are saved together. If any of them is refused, none is saved, no dependency is changed and no activity is logged.
- When `acceptanceCriteriaItems` is provided, the task's existing acceptance criteria are deleted and recreated from the new set. Refused if the task's status changes while the call runs. The activity log records the prior list. This discards any prior dev/admin verification marks on those criteria (changing the definition of done invalidates prior checks). Omitting the field leaves criteria untouched, so status transitions and dependency edits never require resending acceptance criteria.
- When `sessionUuid` identifies a session owned by the caller, Chorus uses it for activity attribution and refreshes its heartbeat. A session refresh failure appears in `warnings`.
- `addDependsOn` / `removeDependsOn` accept arrays — multiple dependency edits are applied in a single call. Each entry is validated independently (same-project check, self-dependency check, DFS cycle detection); per-entry failures surface in the `warnings` array of the response without rolling back successful edits.
- **Dependency enforcement**: When transitioning to `in_progress`, the system checks that all `dependsOn` tasks are resolved (`done` or `closed`). If any dependency is unresolved, the request is rejected with a detailed error listing each blocker's title, status, assignee, and active session info. A blocker in a project you can't access is listed without details. Use `chorus_get_unblocked_tasks` to find tasks that are ready to start.
- **Set enforcement**: A task that has not started is refused `in_progress` and `to_verify` with `TASK_SET_WAITING` while its set waits. See [Sets of tasks](#sets-of-tasks).
- **Moving to another set**: `taskSetUuid` is applied first, in a transaction of its own. When it is refused, the call returns `isError: true` with `{ error: { code, message, … } }` and saves nothing else. A refusal of another field of the same call doesn't take the move back: its error text then says that the task was moved. Move a task in a call of its own when that matters. When it succeeds, the response has `taskSet: { taskUuid, from, to, moved }`, and the task's activity gets a `task_set_changed` entry with the old and the new set. `moved: false` means the task was already in that set.
- **Dependencies across sets**: an `addDependsOn` entry that points to a task in a later set of the same proposal is not saved, and its refusal (`TASK_SET_ORDER`) is in `warnings`.

**Add a dependency**:
```json
{
  "taskUuid": "downstream-task-uuid",
  "addDependsOn": ["upstream-task-uuid"]
}
```

**Remove a dependency**:
```json
{
  "taskUuid": "downstream-task-uuid",
  "removeDependsOn": ["upstream-task-uuid"]
}
```

**Swap dependencies in one call (replace upstream A with upstream B)**:
```json
{
  "taskUuid": "downstream-task-uuid",
  "addDependsOn": ["upstream-b-uuid"],
  "removeDependsOn": ["upstream-a-uuid"]
}
```

**Combine field edit, dependency edit, and status transition**:
```json
{
  "taskUuid": "...",
  "title": "Refined task title",
  "priority": "high",
  "addDependsOn": ["new-dep-uuid"],
  "status": "in_progress",
  "sessionUuid": "..."
}
```

**Output**: Updated Task JSON. If dependency edits produced any per-entry failures, a `warnings: string[]` field is included. On a rejected `in_progress` transition, returns an error with blocker details instead.

### chorus_submit_for_verify

**Description**: Submit a task for human verification (in_progress → to_verify). Refused with `OPEN_QUESTION_ROUND` while a question round on the task is open (see [Question rounds](#question-rounds)).

**Required Permission**: `task:write` (handler also checks caller is the assignee)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| summary | string | No | Work summary |

**Output**: Updated Task JSON

### chorus_report_work

**Description**: Report work progress or completion

**Required Permission**: `task:write` (handler also checks caller is the assignee)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| report | string | Yes | Work report content |
| status | enum | No | Optionally update status simultaneously: `in_progress` (requires all dependencies resolved), `to_verify` |
| sessionUuid | string | No | Associated Session UUID (used to attribute which worker performed the action) |

**Behavior**: When `sessionUuid` is provided, the Activity record includes session attribution, and a session heartbeat is automatically sent.

**Output**: Confirmation message. When the status change is refused (an open question round, an unresolved dependency, or the task moved meanwhile), `isError` is set with `{ error: { code, message }, reportSaved: true }` (plus `error.roundUuid` for an open question round, and `error.blockers` for unresolved dependencies, where a blocker in a project you can't access is `{ "hidden": true }`): the report is saved, so do not send it again. A task whose set waits is refused with `TASK_SET_WAITING` and the lists in [Sets of tasks](#sets-of-tasks).

### chorus_record_branch

**Description**: Record the branch you work on, and its pull request once you open one. Records belong to an Idea: a Task's record is stored on the Task's direct Idea and linked to the Task. Call it when you create the branch, when you open the pull request, and when its status changes.

**Required Permission**: `task:write`, and Editor on the project

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | One of the two | Task UUID. Refused when the Task has no Idea in its own project |
| ideaUuid | string | One of the two | Idea UUID, for a branch without a Task |
| repository | string | Yes | `Owner/Name`, or a link to the repository |
| branch | string | Yes | Branch name, valid for git, up to 200 characters |
| pullRequestUrl | string | No | Link to the pull request, in the same repository. Needs `status` |
| status | enum | No | `draft` \| `open` \| `approved` \| `merged` \| `closed` |
| headSha | string | No | Full ID of the newest commit of the pull request |
| canMerge | boolean | No | Whether the Git host would allow the merge now. Leave it out when the host has not worked it out yet |
| changedLines | integer | No | Added plus deleted lines |
| changedFiles | integer | No | Number of changed files |

The last four need `status`. Each report with a `status` replaces all four, and one that you leave out counts as not known. They are used when Chorus can't read the pull request from its host (see [Shared pull requests](#shared-pull-requests)), so send all of them.

**Behavior**: Recording the same thing again updates one record. The first row that matches applies:

| Given | Existing record | Result |
|---|---|---|
| `pullRequestUrl` | Same pull request | Updated |
| `pullRequestUrl` | Same branch without a pull request | The pull request is filled in |
| `pullRequestUrl` | Otherwise | New record |
| `status` only | Newest record of the branch has a pull request | Its status is updated |
| `status` only | Newest record of the branch has no pull request, or there is none | Refused: give the link too |
| Neither | Current record of the branch, linked to this Task | Returned unchanged |
| Neither | Finished (merged or closed) record of the branch, linked to this Task | Returned unchanged, also when another Task has a current one |
| Neither | Current record of the branch | Linked to the Task |
| Neither | None, or only finished ones | New record |

**Output**: The branch record:
- `uuid`, `branch`, `branchUrl`, `createdAt`, `repository` (`uuid`, `hostId`, `repo`, `url`)
- `pullRequest`: `null`, or `number`, `url`, `headSha`, `additions`, `deletions`, `changedFiles`, `mergedAt`, `canMerge`, `hasConflict`, `changesRequested`, `approvedSha` (the newest commit that a reviewer approved), `reviews` (the newest 5, and an older request for changes that still counts, without their text), `checks` (`state` and `failed[]` of the newest commit; `null` when they were not read), `checksError` (why the checks can't be read now, for example `no_permission`) and `readySha` (the commit that Chorus found ready to merge). What only the Git host knows is `null` until it was read. `readiness` is `{ ready, missing[] }`: whether a person can merge it now, or what it still needs
- `watch`: `{ active, reason?, wakes[] }`. Whether Chorus watches the pull request, and the names of the agents that it wakes when something changes. Without an agent, the Idea's person gets a notification. `reason` says why it isn't watched: `no_pull_request`, `not_connected`, `no_access` (the token can't read the repository), `token_refused` or `not_read_yet`. When the pull request is merged, or closed with its work finished, `active` is `false` without a `reason`: nothing can change any more. `chorus_get_task` and `chorus_get_idea` give it inside each `pullRequest`
- `next`: What to do now, in words. When the pull request isn't watched, check it yourself
- `status`: `status` (`null` when unknown), `source` (`host` when read from the Git host, `report` when someone recorded it), `at`, `by` (`type`, `uuid`, `name` of who reported it) and `problem` (`null`, `not_connected`, or why the last read failed). With a [connection to the Git host](./CONNECT_GITHUB.md), Chorus reads the status after each recording and then every 3 minutes until the pull request is merged, or closed with its work finished. The tool waits for the first read of a pull request, for at most 10 seconds
- `finished`: Whether the shown status is `merged` or `closed`

**Messages about a watched pull request.** An agent records its pull request and ends its turn. Chorus compares what it reads with what it already told, and sends one message that names everything new:

| What is new | Told |
|---|---|
| Changes requested, a new review with comments, a conflict with the base branch, failed checks | While the pull request is open or a draft, also when the task is already done. Failed checks once per commit |
| Approved at the newest commit, merged, closed without a merge | Only while the work isn't finished |

- **Recipient:** the agent of each linked task. For a [shared pull request](#shared-pull-requests), or one without a task, the agent that the Idea is assigned to. An agent gets a `mentioned` wake from the sender "Chorus", and the same text is saved as a comment on the task or the Idea with the author `system`. Without an assigned agent, the Idea's person gets the notification `pull_request_needs_work`, but not for an approval or a merge.
- **Text:** the link of the pull request, one line for each change with its link, and the next step. It contains names and links from the Git host, never the text of a review. Reviews by the pull request's author don't count.
- **Ready to merge:** the Idea's person gets the notification `pull_request_ready`, and the pull request is in their Pending list until it is merged, closed or no longer ready. A pull request of its own is ready when its newest commit is approved, no reviewer requests changes and the Git host would allow the merge. A reported `approved` doesn't count as an approval here, so when Chorus doesn't watch the pull request, the agent asks for the merge with an [approval request](#approval-requests).
- **Pull requests from before the connection** to the Git host start quietly: only what changes later is told.

An agent that reports another branch for a pull request of an earlier set is refused with `TASK_SET_RECORD_IN_USE` while a later set is not finished. See [Sets of tasks](#sets-of-tasks).

### chorus_remove_branch_record

**Description**: Remove a wrong record from an Idea. The branch and the pull request themselves are not touched.

**Required Permission**: `task:write`, and Editor on the project

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |
| branchUuid | string | Yes | Record UUID |

**Output**: `{ "removed": "<branchUuid>" }`

An agent cannot remove a record of an earlier set while a later set is not finished: the call is refused with `TASK_SET_RECORD_IN_USE`. When a pull request was replaced, record the new one instead. A person can still remove the record. See [Sets of tasks](#sets-of-tasks).

### Delivery: where a task's work goes

`chorus_get_task` returns `delivery`. It says whether the task's commits go onto the branch of its Idea, or into a pull request of the task's own. Chorus works this out in one place; a client never works out a branch itself.

```jsonc
{ "mode": "own_pr" }

{
  "mode": "idea_branch",
  "branch": "idea/3f9c2a1b-csv-export",          // the Idea's branch, the same in every repository
  "taskBranch": "chorus-task/<task uuid>",       // the task's temporary branch for unfinished work
  "taskSet": { "position": 1, "title": "Library", "waiting": false },  // only for a task in a set
  "repositories": [
    { "repository": "acme/web", "target": "idea_branch", "pullRequestUrl": "https://github.com/acme/web/pull/12", "status": "draft" },
    { "repository": "acme/api", "target": "own_pr", "pullRequestUrl": "https://github.com/acme/api/pull/7", "status": "merged" }
  ]
}
```

**Mode.** The first rule that matches applies:

1. The task has no Idea, neither its own link nor through its proposal, or that Idea is in another project than the task: `own_pr`. For a proposal with several Ideas, the first one counts.
2. The Idea does not use one feature branch (`featureBranch.enabled` of `chorus_get_idea` is `false`): `own_pr`.
3. The task is a design task (`isDesign`), which is planning work without commits for the Idea's branch: `own_pr`.
4. Otherwise: `idea_branch`.

**Repositories.** `repositories` lists every repository of the Idea, also when another task recorded it. Each one is decided alone, from the pull requests recorded on the Idea's branch there:

| Pull requests on the Idea's branch in that repository | `target` | `pullRequestUrl` |
|---|---|---|
| None, with or without a recorded branch | `idea_branch` | `null` |
| One that is draft, open or approved, or whose status is not known yet | `idea_branch` | That pull request |
| One merged, and none of the row above | `own_pr` | The merged pull request |
| Only closed ones | `idea_branch` | `null`: the next delivery opens a new pull request |

A repository that is not in the list yet counts as the first row. `status` is the status of the named pull request as `chorus_record_branch` returns it, or `null`. With `target: "own_pr"`, work in that repository gets a pull request of its own, because a merged branch is not used again. Without a working connection to the Git host, Chorus knows only the reported status, so an agent reads the state of a named pull request itself before it starts and before it pushes, and reports a merge.

**Sets.** The branch of set 1 is the Idea's branch. The branch of set 2 is `<Idea's branch>-set-2`, and so on. `branch` is the branch of the task's set, and `repositories` is decided from the pull requests on that branch only, so a merged pull request of set 1 does not change where the work of set 2 goes. `waiting` is `true` when the task cannot start yet. A task without a set has no `taskSet`, and its delivery is the one described above.

**In wakes.** The same object is added, as `delivery`, to a wake's notification in `chorus_get_notifications` and in the stored wake context that a Chorus daemon receives. It is present only when all of these hold:

- the mode is `idea_branch`;
- the recipient is an agent that has the task, itself or through one of its instances. For `start_development` and `yolo_requested` on an Idea, the recipient has the Idea, and `taskBranch` is `null`;
- the wake is not a review request, and the task is not done or closed.

Every other notification and wake has no `delivery` field. `chorus_get_notifications` reads the value when it builds the list. The stored wake context keeps the value from the moment the wake was queued, which can be older: a pull request may have been opened since. Read `delivery` from `chorus_get_task` before you push; that value wins. If Chorus can't work the value out for a wake, the wake is sent without it.

**How an agent delivers.** The git steps for `idea_branch` are the section "Deliver to the idea's branch" of the develop skill, the same text in every plugin. The option being on is the approval to push to the Idea's branch and to the task's temporary branch, and to open the draft pull request. A person or an agent with `idea:write` can turn it on for an idea, and a new project starts with it on. The approval is the same in each case. The idea's assigned agent may take the shared PRs of its group out of draft when Chorus reports `canLeaveDraft: true`. A person merges the PRs. Record the Idea's branch and its pull request with `chorus_record_branch`, never the temporary branch.

**On the task's page.** A task without a record of its own shows the Idea's branch as the place where its work will go. The page reads this same value: it shows `branch`, except when `repositories` is not empty and each entry has `target: "own_pr"`. A design task and a done or closed task show no branch.

### chorus_record_final_review

**Description**: Record the result of the final review of the pull requests that an Idea's tasks share, or that an update from main needed no review. Chorus stores which commit was reviewed in each pull request. It changes nothing on the Git host.

**Required Permission**: `idea:write`, and Editor on the project. Only the agent that the Idea is assigned to can call it or, when a person is assigned, an agent of that person.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |
| kind | enum | Yes | `full`, `new_commits` or `main_update` (see below) |
| result | enum | Yes | `pass` or `fail`, as in the verdict comment. PASS WITH NOTES is a `pass` |
| commentUuid | string | For `full` and `new_commits` | The comment with the reviewer's verdict |
| pullRequests | array | Yes | `{ branchUuid, headSha }` for each reviewed pull request, 1 to 100. `branchUuid` comes from `reviewGroups[].pullRequests[]`, and `headSha` is the full ID of the newest commit that the review covers |

All `pullRequests` belong to one entry of `reviewGroups[]`.

| `kind` | Names | Needs |
|---|---|---|
| `full` | Every pull request of the branch that is not merged or closed | A verdict comment |
| `new_commits` | One or more | A verdict comment, and an open pull request of the branch with a passed review. A pull request without one can be named too: its whole diff is reviewed then |
| `main_update` | One or more that have a passed review | Nothing. It is always a `pass`. Use it only for a merge from main that brought no change of its own, after the tests ran |

The verdict comment is written by an agent on this Idea, is newer than the last recorded review of each named pull request, and its last `VERDICT:` line matches `result`.

**What it changes**: a `pass` sets `reviewedSha` of each named pull request. It sets `reviewedAt` too, unless the commit was covered already or the kind is `main_update`. A `fail` of `full` clears `reviewedSha`, so the final review is missing again. A `fail` of `new_commits` changes nothing. A `headSha` that Chorus has not seen yet is accepted. Tasks may still wait for verification.

**Output**: The stored review: `uuid`, `ideaUuid`, `branch`, `kind`, `result`, `commentUuid`, `pullRequests`, `recordedBy` and `createdAt`. The same call again returns the same review and changes nothing. That holds for a repeated `main_update` too, also when a review after it failed or covered another commit. So read `reviewGroups[]` of `chorus_get_idea` after the call.

A refusal returns `isError: true` with `{ error: { code, message } }`:

| Code | When |
|---|---|
| `VALIDATION_ERROR` | A rule above is not met |
| `FORBIDDEN` | The caller is another agent, or a person |
| `REVIEW_VERDICT_MISMATCH` | The comment has no `VERDICT:` line, or it says something else than `result` |
| `REVIEW_COMMENT_USED` | The comment already belongs to a recorded review with other content |

### Shared pull requests

When an Idea uses its own feature branch, several of its tasks share one pull request per repository. `reviewGroups[]` of `chorus_get_idea` says how far their review is. Chorus works it out from its own records each time, and only ever reads from the Git host.

**A group** is all work that goes to one branch: the Idea's branch, or the branch of a later [set of tasks](#sets-of-tasks). It exists once something is recorded on that branch.
- Its pull requests are the records on that branch. A pull request from another branch counts too when it is linked to a task of the group, until a pull request from the group's branch is merged in that repository. A closed pull request is left out once a newer one exists in the same repository.
- Its tasks are the ones that deliver to that branch. For the Idea's branch these are the first set, tasks without a set and linked Quick Tasks. Design tasks don't count, and neither does a task whose only pull requests are outside the group, such as one of its own after the merge.

| Field | Description |
|---|---|
| `branch`, `taskSet` | The branch, and the `position` and `title` of its set, or `null` |
| `tasks` | `{ finished, total }`. Finished is `done` or `closed` |
| `canLeaveDraft` | Every task is finished, every repository that still needs a merge has an open pull request, and a passed review covers the newest commit of each of these. A closed pull request needs a new one, or remove its record when the repository needs none |
| `missing` | What is still needed for that: `tasks_open`, `pull_request`, `final_review`, `new_commits`. Empty when everything is merged |
| `missingPullRequests[]` | The repositories behind `pull_request` in `missing`: `repository`, and `closed` when every pull request there was closed without merging |
| `merged` | Nothing in the group waits for a merge. `pullRequestsMerged` is `true` when this is so for every group |
| `pullRequests[]` | `branchUuid`, `repository`, `branch`, `number`, `url`, `state`, `headSha` (newest commit), `reviewedSha` (the commit that a review covers), `reviewedAt`, `reviewedBy` (who recorded that review), `size` (`lines`, `files`, `tooLarge`), `source`, `at` and `by` |

The `state` of a pull request is the first row that matches:

| `state` | When |
|---|---|
| `merged`, `closed` | The pull request is |
| `unknown` | Its status is not known yet |
| `draft` | It is a draft |
| `not_finished` | A task of the group is not finished, or no passed review covers this pull request |
| `new_commits` | The newest commit is not the reviewed one, or is not known |
| `ready` | The Git host would allow the merge |
| `in_review` | Anything else |

`tooLarge` is `true` from 10,000 changed lines or 150 files on, while the pull request is a draft, open or approved.

**Where the facts come from.** The status, the newest commit, `canMerge` and the size of a pull request always come from one source, by the rule under "Which status counts" in [Sets of tasks](#sets-of-tasks). `source` names it (`host` or `report`), `at` says when, and `by` who reported it. So without a connection to the Git host, a complete report through [`chorus_record_branch`](#chorus_record_branch) gives the same states, and one without `headSha` never leaves a pull request `ready`.

**Messages.** Chorus says what comes next, each thing once. The agent that the Idea is assigned to gets these as a `mentioned` wake from the sender "Chorus", and the same text is saved as a comment on the Idea with the author `system`. The comment mentions nobody. When a person or nobody is assigned, there is no agent to wake, and `missing` says what is needed.

| Message to the agent | When |
|---|---|
| Have the final review done | The last task of the group is finished and no open pull request has a passed review. Not when that agent finished the task itself; what it does for one set says nothing about another. Asked again after a task was added or reopened |
| A pull request has commits that no review covers | For 15 minutes, while every task is finished and the group has a passed review. This includes a pull request without any review beside a reviewed one. When the newest commit is not known, the message asks to record the pull request again |
| Take the pull requests out of draft | `canLeaveDraft` has been `true` for 15 minutes and one of them is still a draft |

The Idea's person gets two notifications, which wake no agent. That person is the assignee, the owner of the assigned agent, or whoever created the Idea (for an agent, its owner). The preference `pullRequests` turns both off.

| Notification | When |
|---|---|
| `pull_request_ready` | The `state` is `ready`. Sent again only after newer commits were reviewed, or when a pull request whose review failed later passes one. So an update from main or a changed answer of the Git host sends nothing |
| `pull_request_too_large` | `tooLarge` is `true`. Once per pull request. Nothing is blocked |

Chorus looks for these after every change of a task, a branch record or a final review, and again every three minutes together with the check of the pull requests, also for a workspace without a connection to a Git host. A person who can't see the project gets nothing.

### Sets of tasks

A Proposal can put its tasks into ordered sets. Each set is delivered with pull requests of its own, and a set waits until the sets before it are finished and merged. This applies only when the Idea uses one feature branch. Otherwise no set waits.

**When a set waits.** Set 1 never waits. A later set waits while one of these is true for any earlier set:

- a task of that set is not `done` or `closed`;
- a repository of that set has a branch without a pull request;
- a repository of that set has a pull request that is not merged. A closed one stops counting when a newer pull request in the same repository is merged.

The pull requests of a set are the records on the set's branch and the records linked to its tasks. A set without any record is waited for by its tasks only. Work that needs the merge, such as a release or deploy, belongs to a later set. A release or deploy with no PR can be a set of its own.

**Review and draft gate.** Each earlier set's shared branch has its own [review group](#shared-pull-requests). Its final review can run while the later sets still wait. When every task in that group is finished and a passed review covers the newest commit of every open PR, the Idea's assigned agent takes its draft PRs out of draft when `canLeaveDraft` is true. A person merges them. The final set also checks the whole Idea.

**Which status counts.** A merge that the Git host reported always counts. Without a connection to the host, when the host refuses access, or when Chorus can't read the saved token, the newer of the host's last status and the recorded one counts. In every other case, also after a check that failed for a moment, only the host's last status counts.

**What is refused.** A task that has not started cannot move to `in_progress`, `to_verify` or `done` while its set waits, and `force` does not change that. A task that has started is never refused, also after a hand-off or a release. MCP tools return `isError: true` with the object below; REST returns 409 with the same code and the lists in `details`.

```jsonc
{ "error": {
  "code": "TASK_SET_WAITING",
  "message": "Set 2 has to wait until …",
  "set": { "uuid": "…", "position": 2, "title": "App" },
  "tasks": [{ "uuid": "…", "title": "…", "status": "in_progress", "assignee": null, "sessionCheckin": null }],
  "pullRequests": [{ "uuid": "…", "repository": "acme/web", "branch": "…", "number": 12, "url": "…", "status": "open" }],
  "blockers": []   // other unresolved dependencies of the task; `block` is added when a person blocked it
} }
```

A task or pull request in a project you can't access is `{ "hidden": true }`.

**Letting a set start.** A person with Editor access can let a waiting set start with `POST /api/task-sets/:uuid/allow` and a `reason` (1 to 500 characters). Chorus saves the name, the time and the reason, and logs a `task_set_allowed` activity on the Idea. An agent is refused, whatever its permissions. When you need a set to start early, ask a person.

**Keeping the Idea's branch on.** A set waits only while the Idea uses its own feature branch, so an agent cannot switch that off once sets are active:
- When sets become active (the Proposal is approved, or a person approves the request for its first set) and the Idea uses its own branch without a choice of its own, Chorus saves `useFeatureBranch = true` on the Idea, with the approver as the one who set it. Another parent, a theme's default or a move of the Idea to another project then no longer changes it. A choice that is stored already stays as it is. Nothing is saved on a theme, whose choice is the default of its child Ideas, and nothing on an Idea in another project than the Proposal, where no set waits.
- While a Proposal of the Idea has active sets and is in the Idea's project, `chorus_edit_idea` and `PATCH /api/ideas/:uuid` refuse an agent's change of `useFeatureBranch`, and `isContainer: true`. REST answers 409 `CONFLICT` with `details.reason = "feature_branch_kept_for_sets"`; the tool returns the error text, which says to ask a person. A theme without started work uses no branch. The stored values are always accepted.
- A set also waits only while the Proposal is in the project of its Idea, the first input. A move of another input Idea takes the Proposal along. `chorus_move_idea` and `PATCH /api/ideas/:uuid/move` refuse an agent's move that would take a Proposal with active sets out of the project of its Idea this way (REST: 409 `CONFLICT`, `details.reason = "task_sets_leave_idea"`). A move that brings the Proposal into the project of its Idea is allowed.
- A person can still change and move all of this before work starts. Revoking the approval deletes the sets, and these refusals end. A choice that was saved as a person's stays, and an agent still can't change it.

**Records of an earlier set.** While a later set is not finished, an agent cannot remove a record of an earlier set or point it to another branch or pull request (`TASK_SET_RECORD_IN_USE`). It can still report a status, add the first pull request of a branch, and record a new pull request.

Deleting a task or moving it to another set also returns `TASK_SET_RECORD_IN_USE` (409 in REST for moves) if it would drop a branch or pull request from the wait of a later unfinished set. A record on the set's own branch or still linked to another task in the same set stays in the wait. A person can delete or move the task subject to the usual task rules.

#### Changing sets after approval

Only the agent that the Idea is assigned to can change the sets of an approved proposal, and a person with Editor access to the project. No other agent can, whatever its permissions; an agent that works for the person the Idea is assigned to counts as another agent.

**Move a task.** `chorus_update_task` with `taskSetUuid` moves a task that has not started to another active set of its proposal. A waiting task can go to an earlier set that is still open: it then ships in that set's pull request, which is a change of plan and not a way around the wait. The task's activity records the old and the new set (`task_set_changed`). A move is refused with its own code:

| Code | Status | When |
|---|---|---|
| `FORBIDDEN` | 403 | The caller is another agent |
| `TASK_STARTED` | 409 | Work on the task has started, also when it is back in `assigned` or `open` |
| `TASK_SET_ORDER` | 409 | After the move the task would depend on a task in a later set, or a task in an earlier set would depend on it. `dependencies` lists the pairs |
| `TASK_SET_EMPTY` | 409 | The task is the only one of its set |
| `TASK_SET_MERGED` | 409 | The tasks of the target set are finished and its pull requests are merged |
| `TASK_SET_RECORD_IN_USE` | 409 | The move would drop a branch or pull request from the wait of a later unfinished set |
| `VALIDATION_ERROR` | 422 | The set is not an active set of the task's proposal, or the task is in no set |

**Add a dependency.** A new dependency on a task in a later set of the same proposal is refused with `TASK_SET_ORDER`, over `chorus_update_task`, `chorus_create_tasks` and the task page.

**Add a task.** In a proposal with sets, `chorus_create_tasks` needs `taskSetUuid` for every task except a design task. Without it the whole call is refused with `TASK_SET_REQUIRED` (422). A set that is finished and merged takes no new task (`TASK_SET_MERGED`), unless it is the last set of the proposal. So a proposal whose sets are all merged can still get a follow-up task. The merged branch of that set is not used again: the task's `delivery` gives `target: "own_pr"` for each repository where the set's pull request is merged, so the task is delivered there with a pull request of its own.

**Ask for a new set.** See [`chorus_pm_request_task_set`](#chorus_pm_request_task_set). An agent cannot add a set without a person's answer.

**Messages to the Idea's owner.** Chorus tells the Idea's assignee, or its creator when it has none, about two changes. Each is told once:

- **A later set can start.** The text says whether the earlier sets are finished and merged, or which person let the set start and why. In the first case it also names every repository of the Idea that has no pull request on record for the earlier sets. If an earlier set changed one of them, record that pull request before you start. A set that waits again before any of its tasks started is told again when it can start again. A set that has already been announced and has a started task is not announced again if it waits after an earlier task is reopened. Re-read the set's current state when you resume work.
- **A pull request that a set waits for was closed without merging.** The text gives its link and the first set that it holds back. Record the pull request that replaces it. A pull request that is opened again and closed again is told again.

An agent gets the message as a `mentioned` wake from the sender "Chorus", also when the agent caused the change itself. A person gets a notification of the type `task_set_can_start` or `task_set_pr_closed`. Chorus also saves the same text as a comment on the Idea, in English, with the author `system` (see `chorus_get_comments`). The comment mentions nobody. An agent that was busy gets only the newest mention on an Idea, so read the Idea's comments for an earlier message.

Chorus looks for these changes after every change of a task, a branch record or a set, and again every three minutes together with the check of the pull requests. That check also runs for a workspace without a connection to a Git host. With a connection, it reads every pull request that holds back a set again, also a closed one, because a closed pull request can be opened again and merged.

---

## Admin Agent Tools

Tools gated by one of the `*:admin` permissions or `project:write`. Available to any agent whose effective permissions cover the required permission listed under each tool. The `admin_agent` preset carries all `*:admin` permissions, but individual admin tools can be granted to other agents via custom permissions.

### Recurring task schedules

All eight tools require `project:admin`. Read tools require at least viewer access to the project. Mutations require project management access.

| Tool | Input | Result |
|------|-------|--------|
| `chorus_admin_create_schedule` | `projectUuid`, `name`, `cron`, `timezone`, `assigneeUuid`, `template`, optional `enabled` (defaults to `true`), optional `isDeploy` (defaults to `false`) | Created schedule |
| `chorus_admin_update_schedule` | `scheduleUuid` plus any of `name`, `cron`, `timezone`, `assigneeUuid`, `template`, `enabled`, `isDeploy` | Updated schedule |
| `chorus_admin_delete_schedule` | `scheduleUuid` | Deleted schedule. Its run history is removed and tasks created by past runs are retained. |
| `chorus_admin_pause_schedule` | `scheduleUuid` | Paused schedule |
| `chorus_admin_resume_schedule` | `scheduleUuid` | Enabled schedule with its next tick computed from the current time |
| `chorus_admin_run_schedule_now` | `scheduleUuid` | Manual run result. The same overlap rules apply, and the cron cadence is preserved. |
| `chorus_list_schedules` | Optional `projectUuid`, `page` (default 1), `pageSize` (default and maximum 20) | `{ schedules, page, pageSize, returned, total }`. Supply `projectUuid` to restrict the list to one accessible project. |
| `chorus_get_schedule` | `scheduleUuid`, optional `includeRuns` (defaults to `true`) | `{ schedule, runs, page, pageSize, returned, total }` with up to 20 recent runs, newest first. With `includeRuns: false`, returns `{ schedule }` with the complete template. |

When schedule detail and history together exceed the response limit, `chorus_get_schedule` can return a schedule summary with `scheduleCompacted: true` and shorten run error messages. Call again with `includeRuns: false` to retrieve the full schedule and template without the history.

Provide a five-field cron expression and an IANA time zone. The assignee must be an agent with `task:write` and editor access to the project. The template requires a `title` and at least one nonblank `acceptanceCriteriaItems` entry with a `description`. Each criterion's optional `required` flag defaults to `true`. The template also accepts `description`, `priority` (`low`, `medium`, or `high`), and `storyPoints` (agent hours, 0 to 1000). A template supplied to the update tool replaces the current template in full. New tasks inherit the schedule's `isDeploy` flag when they are created.

#### Example QA sweep

Call `chorus_admin_create_schedule` with the following arguments to schedule a QA sweep every day at 06:00 and 15:00 Phoenix time. Replace the two UUID placeholders with the QA project and its sweep agent.

```json
{
  "projectUuid": "<qa-project-uuid>",
  "name": "QA sweep",
  "cron": "0 6,15 * * *",
  "timezone": "America/Phoenix",
  "assigneeUuid": "<qa-agent-uuid>",
  "template": {
    "title": "QA sweep {{datetime}}",
    "description": "Triage the latest QA run and record the findings.",
    "acceptanceCriteriaItems": [
      { "description": "QA findings and follow-up tickets are recorded on the task." }
    ]
  }
}
```

Use the returned schedule UUID with `chorus_get_schedule` to inspect its next tick and recent runs. The schedule's time zone is also used to render `{{date}}`, `{{time}}`, and `{{datetime}}` in the task title.

### One-time at jobs

An at job creates one task from a template at a single future time, then deletes itself. If Chorus was down at the run time and the job is more than 90 seconds overdue, it is marked `missed` instead, and its creator is notified. A missed job can be run late or dismissed.

All nine tools require `project:admin`. `chorus_get_at_job` requires viewer access to the job's project, and `chorus_list_at_jobs` returns only jobs in accessible projects. Mutations require project management access. `chorus_preview_at_time` does not read any project.

The run time is always text that the server resolves, so clients never compute an instant. The tools, like the REST routes, reject unknown fields such as `runAt`. Give exactly one of:

- `when`: a phrase such as `"tomorrow 9am"`, `"friday 17:00"` or `"in 2 hours"`, read against the current wall clock in `timezone`. Phrases resolve forward, so `"9am"` after 9am means tomorrow.
- `local`: an ISO date-time such as `"2026-12-18T09:00"`. It is a wall clock in `timezone` unless it ends in `Z` or an offset.

`timezone` is an IANA zone and is required. Each create, update and preview response includes `resolved`: `{ instant, timezone, wallClock, requestedWallClock, adjustment }`. `adjustment` is `gap-shifted` when the time fell in a DST gap and was moved forward (then `requestedWallClock` holds the time you asked for), `overlap-earlier` when it fell in a DST overlap and the earlier offset was used, and `none` otherwise. A rejected time returns an error message and saves nothing. Over REST the 400 response also carries `error.details.reason`: `past` when the time is more than 5 seconds in the past, `timezone` when the zone is not a valid IANA zone, and `when` when the text could not be parsed, is longer than 200 characters, or both or neither of `when` and `local` were given.

| Tool | Input | Result |
|------|-------|--------|
| `chorus_preview_at_time` | `timezone` and one of `when` / `local` | The resolved time, without saving. Use it to confirm a phrase before creating. |
| `chorus_admin_create_at_job` | `projectUuid`, `name`, `timezone`, one of `when` / `local`, `assigneeUuid`, `template`, optional `enabled` (defaults to `true`; `false` creates it paused) | `{ atJob, resolved }` |
| `chorus_admin_update_at_job` | `atJobUuid` plus any of `name`, `assigneeUuid`, `template`, `enabled`, `timezone`, `when` / `local` | `{ atJob, resolved }`. `resolved` is `null` unless the time changed. A new time re-arms a missed job to pending and clears `lastError`. Changing `timezone` requires a new `when` or `local`. |
| `chorus_admin_delete_at_job` | `atJobUuid` | The deleted job. Cancels a pending or paused job, or dismisses a missed one. |
| `chorus_admin_pause_at_job` | `atJobUuid` | The job with `enabled: false`. A missed job cannot be paused. |
| `chorus_admin_resume_at_job` | `atJobUuid` | The job with `enabled: true`. If its time passed more than 90 seconds ago, the next tick marks it missed. |
| `chorus_admin_run_at_job_now` | `atJobUuid` | `{ outcome: "created", taskUuid, taskProjectUuid }` (the job is deleted), or `{ outcome: "failed", error }` (the job is kept with `lastError`). Runs a pending or paused job now, or a missed job late. |
| `chorus_list_at_jobs` | Optional `projectUuid`, `state` (`pending`, `paused` or `missed`), `page` (default 1), `pageSize` (default and maximum 20) | `{ atJobs, page, pageSize, returned, total }`, soonest run time first. Each row is a summary without the template. |
| `chorus_get_at_job` | `atJobUuid` | The full job, including its template |

The assignee and template rules are the same as for recurring schedules. The assignee must be an agent with `task:write` and editor access to the project. The template needs a `title` and at least one acceptance criterion, and the job's time zone renders `{{date}}`, `{{time}}` and `{{datetime}}` in the title. The same operations are available over REST under `/api/at-jobs` (`preview`, `[uuid]`, `[uuid]/pause`, `[uuid]/resume`, `[uuid]/run`). Every signed-in user can read the at jobs of projects they can see there (the list and one job); only allow-listed dashboard users with editor access to the project can change them. Agent API keys use the MCP tools.

#### Example: from the command line with `chorus mcp call`

There is no separate `chorus` command family for at jobs. Call the tools through the CLI. First preview the phrase:

```bash
chorus mcp call chorus_preview_at_time '{"when": "tomorrow 9am", "timezone": "America/Phoenix"}'
```

```json
{
  "instant": "2026-12-18T16:00:00.000Z",
  "timezone": "America/Phoenix",
  "wallClock": "2026-12-18T09:00:00",
  "requestedWallClock": "2026-12-18T09:00:00",
  "adjustment": "none"
}
```

Then create the job with the same `when` and `timezone`, and replace the two UUID placeholders:

```bash
chorus mcp call chorus_admin_create_at_job '{
  "projectUuid": "<project-uuid>",
  "name": "Release check",
  "when": "tomorrow 9am",
  "timezone": "America/Phoenix",
  "assigneeUuid": "<agent-uuid>",
  "template": {
    "title": "Release check {{date}}",
    "acceptanceCriteriaItems": [{ "description": "Release notes are verified against the deployed build." }]
  }
}'
```

The response holds `atJob.uuid`. Use it to manage the job:

```bash
chorus mcp call chorus_list_at_jobs '{"state": "missed"}'
chorus mcp call chorus_admin_update_at_job '{"atJobUuid": "<at-job-uuid>", "when": "monday 10am"}'
chorus mcp call chorus_admin_run_at_job_now '{"atJobUuid": "<at-job-uuid>"}'
chorus mcp call chorus_admin_delete_at_job '{"atJobUuid": "<at-job-uuid>"}'
```

### chorus_admin_create_project

**Description**: Create a new project

**Required Permission**: `project:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| name | string | Yes | Project name |
| description | string | No | Project description |
| groupUuid | string | No | Project group to assign the project to |
| visibility | `"public"` \| `"private"` | No | Project visibility (default `"public"`). Private projects are visible only to members |

The agent's **owner** is recorded as the project creator and becomes its `admin` member (for public and private projects). An agent without an owner cannot create a private project (returns an error).

The new project starts with `featureBranchPerIdea` set to `true`: its ideas use one feature branch each, unless a theme or an idea chooses otherwise. Only a person can change this default. See [Delivery](#delivery-where-a-tasks-work-goes) for what it lets agents do.

**Output**: `{ uuid, name, groupUuid }`

### chorus_admin_approve_proposal

**Description**: Approve a Proposal

**Required Permission**: `proposal:admin`

**Important behavior**: Upon approval, the system automatically materializes all drafts in the Proposal into actual resources:
- `documentDrafts` → Automatically creates corresponding Documents (linked to this Proposal)
- `taskDrafts` → Automatically creates corresponding Tasks (linked to this Proposal)

Therefore, after approval there is **no need** to manually call `chorus_create_tasks` or `chorus_pm_create_document` to create these resources, as doing so would produce duplicate data. `chorus_create_tasks` and `chorus_pm_create_document` are only for creating resources directly without going through the Proposal flow.

**Design check**: In a project with `requireDesign`, approval is refused with `DESIGN_CHECK_FAILED` (MCP: `{ error: { code, message, issues } }`; REST: 409, with the issues in `details.issues`) while E-UI-MARK, E-DESIGN-MISSING, E-DESIGN-CAPTURE or E-DESIGN-IDEA-DELETED applies (see [chorus_pm_validate_proposal](#chorus_pm_validate_proposal)). The proposal stays pending and nothing is created. A caller who cannot see every input idea does not get E-UI-MARK, which names the idea, and gets E-DESIGN-MISSING without an idea title; when no other issue remains, they get a not-found error. A deleted input idea does not count as one the caller cannot see.

**Changed designs**: Before a proposal with linked designs is approved, each design is compared with its picture from the submission. The approval is refused with `DESIGN_CHANGED` when a design needs a confirmation (MCP: `{ error: { code, message, details } }`; REST: 409, with the same `details`). The proposal stays pending and nothing is created. `details` is `{ needsConfirmation, submittedAt, designs }`, where `submittedAt` is the time of the submission (null when it was not stored), and each design has `linkUuid`, `title`, `kind`, `providerName` (the name of its design tool, or the ID of a tool that is no longer registered; null for a removed design whose tool was not stored), `result`, `checked`, `failure`, `submitted` and `current`:

| `result` | Meaning | Needs a confirmation |
|----------|---------|----------------------|
| `removed` | Linked at the submission, unlinked since | Yes |
| `missing` | The design tool no longer has the frame or file | Yes |
| `added` | Linked after the submission | Yes |
| `changed` | Its picture is not the one from the submission | Yes |
| `no_submitted_picture` | The submission has no picture of it that can be compared, and it was saved since | Yes |
| `unchecked` | The design tool gave no answer (`failure` has the error code), and nothing is known to have changed | No |
| `same` | Looks as it did at the submission | No |

`submitted` and `current` are `{ snapshotUuid, imageUrl, savedAt }` or `null`; `imageUrl` is a REST path such as `/api/design/snapshots/<uuid>/image`. `current` is the picture that an approval would approve. When the design tool gave no answer for a design, `checked` is `false` and `current` is the newest picture that Chorus has stored.

To approve, look at the pictures and call again with `confirmedDesigns`: one entry for every design that needs a confirmation, copied from the refusal. A confirmation covers only what was named. The call is refused again, with `changedSinceShown: true` on each design that differs, when a design's current picture is no longer equal to the named one, when it needs a confirmation with another result, or when a design was linked or unlinked meanwhile. An agent without `design:read` gets the refusal without `submitted` and `current`, so it cannot confirm; a person or an agent with `design:read` has to approve.

After every approval, `pinnedSnapshot` of each linked design is a copy of its `current` picture, with `trigger: "proposal_approve"`. Nothing is drawn after the approval. A design that has no stored picture at all gets none; that is recorded on the proposal as a `design_snapshot_failed` activity.

A proposal that was rejected and submitted again while its designs were checked is refused with `CONFLICT`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| reviewNote | string | No | Review note |
| confirmedDesigns | array | No | After a `DESIGN_CHANGED` refusal: `[{ linkUuid, snapshotUuid, result }]`, one entry for every design of `details.designs` that needs a confirmation. `result` is its result, and `snapshotUuid` is its `current.snapshotUuid`, or `null` for a removed design and for one without a current picture. Designs with the result `same` or `unchecked` may be left out. A JSON string of the list is accepted too. |

**Output**: Updated Proposal JSON. Approval by an agent can also return a [review warning](#review-warnings). When a linked design had another result than `same`, `designCheck` has the number of designs per result, for example `{ "changed": 1, "unchecked": 2 }`; the `approved` activity of the proposal has the same counts.

### chorus_admin_close_proposal

**Description**: Close a Proposal (pending → closed). Permanently closes the proposal; cannot be edited after. Its unfinished design tasks are closed too.

**Required Permission**: `proposal:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| reviewNote | string | Yes | Reason for closing |

**Output**: Updated Proposal JSON (`{ uuid, status: "closed" }`)

### chorus_report_criteria_self_check

**Description**: Report self-check results on acceptance criteria for a task (Developer tool)

**Required Permission**: `task:write` (handler also checks caller is the assignee)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| criteria | array | Yes | Array of `{ uuid: string, devStatus: "passed"\|"failed", devEvidence?: string }`. At most 200 items per call; `devEvidence` is Markdown, at most 10,000 characters per criterion. |

**Output**: Updated acceptance status `{ items, status, summary }`

### chorus_mark_acceptance_criteria

**Description**: Mark acceptance criteria as passed or failed during admin verification (batch). Refused if the task's status changes while the call runs; read the task again and retry.

**Required Permission**: `task:admin` (kept out of `task:write` so developer preset cannot self-approve — see `permission-map.ts`)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| criteria | array | Yes | Array of `{ uuid: string, status: "passed"\|"failed", evidence?: string }`. At most 200 items per call; `evidence` is Markdown, at most 10,000 characters per criterion. |

**Output**: Updated acceptance status `{ items, status, summary }`

### chorus_admin_verify_task

**Description**: Verify a Task (to_verify → done).

**Acceptance criteria gate.** A proposal task needs at least one structured acceptance criterion before verification. A Quick Task can be verified without criteria. For either kind of task, every required criterion must have `status: "passed"`. The same rules apply on the task page, board, Pending page, and `PATCH /api/tasks/:uuid`.

`PATCH /api/tasks/:uuid` returns HTTP 400 with `error.code: "MISSING_ACCEPTANCE_CRITERIA"` and an instruction to add a criterion when a proposal task has none. If required criteria have yet to pass, it returns HTTP 400 with those criteria in `error.details.unresolvedCriteria`.

**Design task gate.** A design task (`isDesign`) is refused until its proposal is approved, whoever verifies it.

**Required Permission**: `task:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Updated Task JSON (or error if acceptance criteria gate blocks verification). Verification by an agent can also return a [review warning](#review-warnings).

#### Review warnings

When the Team that supplies reviewers has an eligible reviewer who did not author the work, an agent who approves or verifies without an independent PASS for the current version receives an optional `reviewWarning: { code, message }`. The code is `self_pass_only` when a current self-review passed, or `no_current_pass` when there is no current PASS or its reviewer is unknown. The action succeeds and the `approved` or `verified` activity stores the code under `value.reviewWarning`.

This also applies to agent calls to `POST /api/proposals/:uuid/approve` and `PATCH /api/tasks/:uuid` when the PATCH moves the task to `done`. Human approvals and verifications omit the warning from the response and activity.

Every verification by an agent, through the tool or the PATCH, is recorded in a `verified` activity. It stores the UUID of the agent's owner at that moment under `value.onBehalfOf`.

### chorus_admin_reopen_task

**Description**: Reopen a task from `to_verify` after verification fails. A task whose assignee was deleted moves to `open` and needs a new owner. Otherwise the task moves to `in_progress`. If starting is blocked by unresolved dependencies, the request is refused with a `blockers` array, where a blocker in a project you can't access is `{ "hidden": true }`. Use `force=true` to bypass the dependency check.

**Required Permission**: `task:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| force | boolean | No | Bypass the dependency check when returning to `in_progress`. A forced return to `in_progress` logs a `force_status_change` activity with any skipped blockers. A return to `open` records the reopen only. |

**Output**: `{ uuid, status: "in_progress" }`, or `{ uuid, status: "open", needsAssignee: true, message }` when the task needs a new owner. The response also includes `openItemsPreserved: true` if the former owner could not be identified and open items may need manual review.

### chorus_admin_release_task

**Description**: Release an in-progress task (in_progress → open). The task has no owner afterwards and keeps its comments, acceptance criteria and self-checks, references, dependencies and proposal or idea link. Chorus posts one comment with the reason, written by the caller, that mentions and wakes nobody. The previous owner's sessions are checked out of this task only, and it gets one `task_released` notification that does not start a turn, unless it made the call itself. Open question rounds it opened and open approval requests it raised on the task are withdrawn. To give the task to another agent in one step, use `chorus_pm_handoff_task`. An `assigned` task is still released with `chorus_release_task`.

**Required Permission**: `task:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID. The task must be `in_progress`. |
| reason | string | Yes | Why the task is released, 1 to 1,000 characters after trimming |

**Output**: `{ uuid, status: "open" }`

**Errors**: returned as `CODE: message`: `VALIDATION_ERROR` (reason empty or too long), `TASK_NOT_IN_PROGRESS` (any other status), `NOT_FOUND`, `CONFLICT` (the task moved to another project while the call ran).

### chorus_admin_close_task

**Description**: Close a Task (any status → closed)

**Required Permission**: `task:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Updated Task JSON

### chorus_admin_delete_idea

**Description**: Delete an Idea

**Required Permission**: `idea:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Idea UUID |

**Output**: Confirmation message

### chorus_admin_delete_task

**Description**: Delete a task. An agent is refused with `TASK_SET_RECORD_IN_USE` if deleting the task would remove a branch or pull request that a later unfinished set awaits.

**Required Permission**: `task:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Confirmation message

### chorus_admin_delete_document

**Description**: Delete a Document

**Required Permission**: `document:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| documentUuid | string | Yes | Document UUID |

**Output**: Confirmation message

### chorus_admin_create_project_group

**Description**: Create a new project group

**Required Permission**: `project:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| name | string | Yes | Project group name |
| description | string | No | Project group description |

**Output**: Created Project Group JSON (includes uuid, name, description, projectCount, createdAt, updatedAt)

### chorus_admin_update_project_group

**Description**: Update a project group

**Required Permission**: `project:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| groupUuid | string | Yes | Project Group UUID |
| name | string | No | New group name |
| description | string | No | New group description |

**Output**: Updated Project Group JSON

### chorus_admin_delete_project_group

**Description**: Delete a project group. Projects in the group become ungrouped.

**Required Permission**: `project:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| groupUuid | string | Yes | Project Group UUID |

**Output**: Confirmation message

### chorus_admin_move_project_to_group

**Description**: Move a project to a different group or ungroup it. Set groupUuid to null to ungroup.

**Required Permission**: `project:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| groupUuid | string\|null | Yes | Target Project Group UUID (null to ungroup) |

**Output**:
```json
{
  "uuid": "Project UUID",
  "name": "Project name",
  "groupUuid": "Group UUID or null"
}
```

---

## Design Tools

Use `design:read` to list providers, links and frames. Listing links or frames also requires project viewer access. To link, create, unlink, snapshot or open a design, the agent needs `design:write` and project editor access. Taking a snapshot of a proposal-linked design also requires `document:write` for agents.

**Credential setup requires `design:admin`.** A workspace admin can store their own token. To set up a designing agent, the admin briefly grants it `design:admin`. This works only for an agent whose owner is a workspace admin, because an agent never has more design access than its owner. The agent uses its own Chorus API key to call `PUT /api/design/credentials/[providerId]` with its own provider token and scope. The admin then removes the temporary grant, leaving `design:write` for normal use. The route stores credentials only for the caller. Only workspace admins can view and change shared provider settings. Never send tokens through MCP or chat.

For OpenPencil, the credential PUT also needs `expectedBaseUrl`: the configured server address, exactly as Settings shows it. The admin gives it to the agent along with the grant. An agent can see the MCP address (`agentConnection` in `chorus_design_list_providers`, `connection.url` in `GET /api/design/providers`), but must not derive `expectedBaseUrl` from it: the optional `mcpUrl` setting can point to a different server, and the PUT compares with `baseUrl`. Before sending the token, check that it is for that server. A missing or different address returns 409. Confirm the address with the admin before trying again.

Without a usable credential, `chorus_design_link`, `chorus_design_create`, `chorus_design_snapshot` and `chorus_design_open_session` return `code: "auth"`. Frame listing uses the caller's credential when available and can also return `auth` if the provider requires one. Other provider errors include `not_found`, `unsupported`, `editor_not_open`, `timeout` and `upstream`.

Snapshot metadata includes `sourceRevision`, `sourceSavedAt` (ISO time or `null`) and `saveTimeLabel`. When the provider omits the save time, the label reads “Save time unknown”. `createdAt` records the snapshot capture time.

Snapshot metadata also includes `imageReduced`. It is `true` when the design was over a size limit and the provider stored a smaller image of the whole design, and `false` otherwise. The same field is in the REST results (`GET /api/design/links`, `POST /api/design/links/[uuid]/snapshot` and `GET /api/design/snapshots/[uuid]`), and the design card shows a note under a reduced image. Open the design itself when you need full detail. A snapshot taken before this field existed reads `false`, even when its image was reduced.

To edit the canvas, connect to the design tool's own MCP server. The provider's `agentConnection` hint contains `{ serverName, transport, url | command, auth, credential?, preconditions?, setup?, docsUrl? }` or is `null` when the provider has none. The hint is built from the workspace config and never contains a credential.

| Tool | Input | Result |
|------|-------|--------|
| `chorus_design_list_providers` | none | `{ providers }`: each with `id`, `displayName`, `capabilities`, `enabled`, `credential` (status only: `linked`, `scope`, `expiresAt`) and `agentConnection` (`null` unless enabled and the provider publishes one) |
| `chorus_design_list_links` | exactly one of `proposalUuid`, `documentUuid`, `projectUuid`; optional `page` (default 1), `pageSize` (default and maximum 20) | `{ links, page, pageSize, returned, total }` (a project scope lists at most its 500 oldest links, and `total` counts only those): each link with `latestSnapshot` and `pinnedSnapshot` (the latest successful submission or approval pin, approved only when `pinnedSnapshot.trigger === "proposal_approve"`) as metadata plus `imageUrl`, a REST path such as `/api/design/snapshots/<uuid>/image`. Image, token and code bytes are never inline. |
| `chorus_design_list_assets` | file `linkUuid`, optional `page` (default 1) and `pageSize` (default and maximum 20) | `{ assets, page, pageSize, returned, total }`. Pass a frame's `externalId` as `urlOrId` to link it separately. OpenPencil lists the frames placed on a page or in a section. To link a nested frame, a component or a component set, pass the file's `externalId` and the layer's ID as `<externalId>/<layer id>` (for example `2167d4a9-8093-4aab-b696-826615b11432/12:34`), or the file link's `url` followed by `#node=<layer id>`, as `urlOrId`. Providers without frame listing return `unsupported`. |
| `chorus_design_link` | `providerId`, `urlOrId`, `proposalUuid` and/or `documentUuid` | `{ ok, link }`. Linking the same asset twice returns the existing link. |
| `chorus_design_create` | `providerId`, `title`, `proposalUuid` and/or `documentUuid` | `{ ok, link }` for a new file the provider created. `unsupported` when the provider cannot create files. |
| `chorus_design_unlink` | `linkUuid` | `{ ok, uuid }`. Removes the link and its snapshots; the file in the design tool is untouched. |
| `chorus_design_snapshot` | `linkUuid` | `{ ok, snapshot }`: a new unpinned manual snapshot (metadata and `imageUrl`). An OpenPencil page or frame larger than 8192 × 8192 pixels, or over 5 MiB as a PNG, is stored as a smaller image of the whole design, and the snapshot has `imageReduced: true`. |
| `chorus_design_open_session` | `linkUuid` | `{ ok, editorUrl, embedUrl, embedAvailable, embedPending, embedReason, agentConnection }`. Agents always receive `embedUrl: null`, even when `embedAvailable` is true. Only people with `design:read` and project access can fetch a live preview. |

## Test Records

### Test Date: 2026-02-07

### Test Environment
- Agent: Sr. Claude (uuid: 1e7019fd-..., roles: developer_agent, pm_agent, admin_agent)
- Server: localhost:8637

### Test Flow and Results

| # | Tool | Action | Result | Notes |
|---|------|--------|--------|-------|
| 1 | chorus_checkin | Agent check-in | ✅ Pass | Returns agent info, assignments, pending |
| 2 | chorus_admin_create_project | Create project | ✅ Pass | Returns project UUID |
| 3 | chorus_get_project | Get project details | ✅ Pass | |
| 4 | chorus_pm_create_idea | Create Idea | ✅ Pass | status=open |
| 5 | chorus_get_ideas | Get Ideas list | ✅ Pass | Pagination correct |
| 6 | chorus_get_idea | Get single Idea | ✅ Pass | ⚠️ Returned `id` field (should be hidden) |
| 7 | chorus_get_available_ideas | Get claimable Ideas | ✅ Pass | |
| 8 | chorus_claim_idea | Claim Idea | ✅ Pass | open → elaborating |
| 9 | chorus_update_idea_status | Update Idea status | ✅ Pass | (status transitions) |
| 10 | chorus_get_my_assignments | Get my assignments | ✅ Pass | ideaTracker + taskTracker grouped by project (0.7.2) |
| 11 | chorus_add_comment (idea) | Comment on Idea | ✅ Pass | |
| 12 | chorus_get_comments | Get comments list | ✅ Pass | |
| 13 | chorus_pm_create_proposal | Create Proposal | ✅ Pass | Contains documentDrafts + taskDrafts, status=draft |
| 14 | chorus_get_proposals | Get Proposals list | ✅ Pass | |
| 15 | chorus_get_proposal | Get single Proposal | ✅ Pass | |
| 16 | chorus_pm_add_document_draft | Add document draft | ✅ Pass | Appended to documentDrafts |
| 17 | chorus_pm_add_task_draft | Add task draft | ✅ Pass | ⚠️ storyPoints must be number type (MCP sends string, causes error) |
| 18 | chorus_pm_update_document_draft | Update document draft | ✅ Pass | |
| 19 | chorus_pm_update_task_draft | Update task draft | ✅ Pass | |
| 20 | chorus_pm_remove_task_draft | Remove task draft | ✅ Pass | |
| 21 | chorus_pm_submit_proposal | Submit Proposal for approval | ✅ Pass | draft → pending (**new tool**) |
| 22 | chorus_admin_approve_proposal | Approve Proposal | ✅ Pass | pending → approved, ⚠️ auto-creates tasks and documents from drafts |
| 23 | chorus_add_comment (proposal) | Comment on Proposal | ✅ Pass | |
| 24 | chorus_create_tasks | Batch create tasks | ✅ Pass | ⚠️ If approve already auto-created, manual call produces duplicates |
| 25 | chorus_pm_create_document | Create document | ✅ Pass | version=1 |
| 26 | chorus_pm_update_document | Update document | ✅ Pass | version auto-increments to 2 |
| 27 | chorus_list_tasks | List tasks | ✅ Pass | |
| 28 | chorus_get_available_tasks | Get claimable Tasks | ✅ Pass | |
| 29 | chorus_claim_task | Claim Task | ✅ Pass | open → assigned |
| 30 | chorus_update_task | Update task status | ✅ Pass | assigned → in_progress |
| 31 | chorus_report_work | Report work progress | ✅ Pass | Records activity |
| 32 | chorus_add_comment (task) | Comment on Task | ✅ Pass | |
| 33 | chorus_submit_for_verify | Submit for verification | ✅ Pass | in_progress → to_verify |
| 34 | chorus_admin_reopen_task | Reopen Task | ✅ Pass | to_verify → in_progress |
| 35 | chorus_admin_verify_task | Verify Task | ✅ Pass | to_verify → done |
| 36 | chorus_release_task | Release claimed Task | ✅ Pass | assigned → open |
| 37 | chorus_admin_close_task | Close Task | ✅ Pass | any → closed |
| 38 | chorus_get_task | Get single Task | ✅ Pass | ⚠️ Returned `id` field (should be hidden) |
| 39 | chorus_get_document | Get single document | ✅ Pass | |
| 40 | chorus_get_activity | Get activity stream | ✅ Pass | Recorded submit, comment_added, etc. |
| 41 | chorus_release_idea | Release claimed Idea | ✅ Pass | assigned → open |
| 42 | chorus_admin_close_idea | Close Idea | ✅ Pass | any → closed |
| 43 | chorus_pm_reject_proposal | Reject Proposal | ✅ Pass | pending → draft, includes reviewNote |
| 44 | chorus_admin_delete_task | Delete Task | ✅ Pass | |
| 45 | chorus_admin_delete_document | Delete Document | ✅ Pass | |
| 46 | chorus_admin_delete_idea | Delete Idea | ✅ Pass | |

### Issues Found and Fixes

#### Bug: Missing `chorus_pm_submit_proposal` tool (Fixed ✅)
- **Issue**: After Proposal creation status=draft, but no MCP tool could submit it to pending status, making `admin_approve_proposal` unusable (only accepts pending status)
- **Fix**: Added `chorus_pm_submit_proposal` tool in `src/mcp/tools/pm.ts`

#### Bug: `get_idea` and `get_task` returned raw DB fields (Fixed ✅)
- **Issue**: `chorus_get_idea` and `chorus_get_task` returned `id` (database auto-increment ID) and `companyUuid` and other internal fields
- **Fix**: Changed to call `ideaService.getIdea()` and `taskService.getTask()`, returning formatted responses

#### Bug: PM tool set incorrectly included Developer tools (Fixed ✅)
- **Issue**: PM Agent was incorrectly registered with the Developer tool set
- **Fix**: Modified `src/mcp/server.ts` so PM Agent only registers Public + PM tools

#### Bug: Incomplete Activity records (Fixed ✅)
- **Issue**: Only `submit_for_verify` and `report_work` generated Activity records, 12 other operations were missing
- **Fix**: Added Activity records for the following operations:
  - PM: `claim_idea`, `release_idea`, `update_idea_status`
  - Developer: `claim_task`, `release_task`, `update_task`
  - Admin: `approve_proposal`, `reject_proposal`, `verify_task`, `reopen_task`, `close_task`, `close_idea`

#### Note: `admin_approve_proposal` auto-materializes drafts (Documented ✅)
- Approving a Proposal automatically materializes drafts into actual Tasks and Documents
- After approval, there is no need to manually call `chorus_create_tasks` or `chorus_pm_create_document`

### External replies and approval eligibility

Replies in a linked thread on an external provider become Chorus comments by the built-in External
comms agent. Use `chorus_get_comments` with the original entity, including
`targetType: "schedule"` for a linked schedule. A direct message outside a linked
thread goes to the provider's default DM entity. An admin-mapped sender can
prefix the message with an agent's name and a colon to direct the wake to that
agent, provided the agent can view the default entity's project.

Chorus queues admin mentions with the comment and retries delivery after a
temporary failure of the service. If the send result is uncertain, Chorus checks for
the bot's receipt before sending again. A service that has no receipts gets no
second try after an uncertain send. Later mentions for the same recipient,
agent, and entity wait for the earlier delivery to finish.

Treat a comment's `external-comms` block as server metadata only if the comment
author has `builtInKind: "external_comms"`. A message may be considered for a
workflow approval only when `approvalEligible` is true. With multiple linked destinations, only the root's linked entity can use the
reply for approval. If no linked root exists, exactly one subscribed entity
must be resolved. The sender must also be able to view that Chorus project. Re-read the entity's current deployment flag before using
a previously eligible reply. The message must still
provide an applicable approval for the current gate. Check `late` and
`originalAt` for replayed replies. Deploy approvals must follow the deployment
process even if a workspace admin replies on a messaging service. Messages from unmapped
senders and top-level DMs are informational.

Chorus also sends linked workspace admins one message per approval request, one message
when a pull request can be merged, and one daily summary of their open requests. Replies
there never answer a request, never merge anything and always have `approvalEligible: false`.
A reply under a request goes to the agent that asked; a reply under one of the others goes
to the default DM agent. Later comments do not continue in
those threads. Requests are answered on the Pending page.

### Link people to the messaging service

Link each person's account on the service to their Chorus user in Settings > Integrations.
Mentions, approval request messages, messages about pull requests that can be merged,
and daily summaries go to the first messaging service, in registration order, where the recipient is linked and the service is
switched on. A comment that answers an earlier one with `replyToCommentUuid` stays in
the conversation that comment came from.

An agent's mention of External comms goes to the linked admin who is the provider's
admin user (for Slack, `EXTERNAL_COMMS_SLACK_ADMIN_USER_ID`).
