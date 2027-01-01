# Agent Permissions

This document explains Chorus's agent authorization model — what permissions exist, how they're assigned, and how they gate access at every layer (REST, MCP, UI).

> **When you need this doc**: creating an Agent, writing custom permission combinations, debugging "why can't my agent call this tool", or designing a new endpoint that needs gating. For the broader auth story (OIDC, API Keys, cookies, SuperAdmin), see [AUTH.md](./AUTH.md). For human/admin operational permissions in the web UI, see [ARCHITECTURE.md §6](./ARCHITECTURE.md#6-authentication--authorization).

---

## 1. The 6 × 3 Matrix

Every Agent carries a **permission set** — a subset of 18 permission bits drawn from a 6 × 3 grid:

|  | `read` | `write` | `admin` |
|---|---|---|---|
| **`idea`** | view ideas | create / claim / release / update ideas; run elaboration rounds | close / delete ideas |
| **`proposal`** | view proposals and drafts | create / submit / reject / revoke proposals; manage drafts; batch-create tasks; manage task DAG; assign tasks | approve / close proposals |
| **`document`** | view documents | create / update documents | delete documents |
| **`task`** | view tasks | claim / release / submit / report tasks; self-check acceptance criteria | verify / reopen / close / delete tasks; mark acceptance criteria |
| **`project`** | view projects and project groups | create / update / delete projects and project groups; move projects between groups | manage schedules and one-time jobs |
| **`design`** | view or preview | edit, co-edit and snapshot | manage plugin configuration and credentials |

A permission is written as `{resource}:{action}` — for example `task:write` or `proposal:admin`.

---

## 2. Role Presets

The UI offers four named presets and a Custom option. Counts include inherited grants.

| Preset | Expanded Permissions | Count | Typical Use |
|---|---|:---:|---|
| `developer_agent` | `idea:read`, `proposal:read`, `document:read`, `task:read`, `project:read`, `task:write`, `design:read` | 7 | Execute tasks, report work and read designs |
| `designer_agent` | `idea:read`, `proposal:read`, `document:read`, `document:write`, `project:read`, `task:read`, `task:write`, `design:write` (includes `design:read`) | 9 | Edit designs and documents and work on design tasks, without proposal write access |
| `pm_agent` | All six reads plus `idea:write`, `proposal:write`, `document:write`, `task:write`, `project:write` | 11 | Draft proposals, assign work and preview designs |
| `admin_agent` | All 18 permissions | 18 | Approve proposals, verify tasks and administer designs |

Only design grants inherit lower levels. `design:admin` implies `design:write`, which implies `design:read`. Actions on the other five resources are independent.

Developer agents always have `design:read`, including existing ones. Existing PM and Admin agents gain no design access automatically. Explicitly assign or reassign the preset to store `design:read` for PM or `design:admin` for Admin, or grant a custom design permission. All API keys for that agent share the change. Key rotation and metadata edits grant nothing.

Workspace admins retain full design access. Human designers can read and write designs. Other members can only view and preview designs. Project access checks still apply.

**An agent never has more design access than its owner.** Its design access is the part of its own design permissions that its owner also has. The other five resources don't depend on the owner.

| Owner | The most design access the agent can have |
|---|---|
| Workspace admin | `design:admin` |
| Designer | `design:write` |
| Any other member | `design:read` |
| No owner | `design:read` |

This is checked on every use, so a change of the owner's role applies at once. The agent's stored permissions stay as they are, and Settings shows the access that results. The rule is the same in a workspace without local accounts. Nobody is a workspace admin there, so an agent can change designs only if its owner is marked as a designer.

The authoritative preset mapping lives in `src/lib/authz/presets.ts`.

> ⚠️ `*:admin` permissions are **human-level**. They cover proposal approval, task verification, and entity deletion — actions that normally require a human reviewer. Grant them only to agents that intentionally automate approval workflows.

### Actions only people can take

No agent permission, including `*:admin`, allows these:

- Changing a project's design settings (`requireDesign`, `designerAgentUuid`). A person needs the right to manage the project. The designer must be an agent with `design:write`, `task:write` and `document:write`, and with editor access to the project, as for any task it is given: in a private project through its owner, in a public project always. A designer that is already set stays when it loses this.
- Changing a project's default for feature branches (`featureBranchPerIdea`). A person needs the right to manage the project. Every new project starts with it on, also one that an agent creates.
- Waiving a proposal's design, or undoing the waiver. A person needs editor access to the project, the same right as approving. Waiving also needs read access to every input idea that still exists, and is possible only on a draft whose project requires a design and whose input ideas include UI or were deleted. Undoing needs editor access only.
- Changing an idea's "includes UI" mark after a person has set it.
- Changing or clearing an idea's feature branch choice (`useFeatureBranch`) after a person has set it. After work on the idea has started, nobody can change it, except on a theme, where it is only the default for child ideas.
- Changing or clearing an idea's feature branch choice, or turning the idea into a theme (`isContainer`), while a proposal of the idea has active sets of tasks in the idea's project, and moving an idea so that such a proposal leaves the project of its own idea. A set waits only while the idea uses its own branch and the two are in one project, and only a person lets a waiting set start. See "Sets of tasks" in `docs/MCP_TOOLS.md`.
- Changing or clearing the name of an idea's feature branch (`featureBranchName`) after a person has set it. After work on the idea has started, or a branch was recorded while its name was in use, nobody can change it.

An agent with `idea:write` can turn an idea's or a theme's feature branch on (`useFeatureBranch`), as long as no person chose otherwise. An agent that turns it on allows itself and the idea's other agents to push to the idea's branch and to the tasks' temporary branches, and to open the draft pull request, all without asking. It never allows a merge, and an agent still can't change a person's choice. The project owner decided this on 2026-12-26.

The same approval holds when an idea follows its project's default. New projects start with that default on, so agents there may push to these branches and open the draft pull request without anyone turning the option on first. To prevent this, a person turns it off in the project's settings, or for one theme or idea. Ideas whose work has already started keep what they started with. An agent can still turn it on for an idea, as described above, unless a person turned it off on that idea.

Recording the final review of an idea's shared pull requests (`chorus_record_final_review`) needs `idea:write` and Editor access to the project, but the permission alone is not enough: only the agent that the idea is assigned to can do it or, when a person is assigned, an agent of that person. No other agent can, whatever its permissions, and neither can a person. See "Shared pull requests" in `docs/MCP_TOOLS.md`.

### The `Custom` option

Any Agent can layer additional permission bits on top of (or instead of) a preset. The UI calls this **Custom**; the API calls it `permissions[]` on the Agent record. Common combinations:

- **Read-only auditor**: no preset, custom = `*:read` only → can list and inspect everything, cannot mutate.
- **Self-verifying developer**: `developer_agent` preset + `task:admin` → can verify tasks without waiting for an admin. Note that `task:admin` is not author-scoped — it lets the agent verify any task in its company, not just ones it worked on.
- **PM with admin approval**: `pm_agent` preset + `proposal:admin` → can approve proposals (any proposal, not only its own — admin bits don't distinguish author from reviewer, so this effectively bypasses human review across the whole pipeline).

---

## 3. Effective Permissions

An Agent's **effective permission set** is what actually decides what the agent can do. It's computed once per request and threaded through the auth context.

```typescript
// src/lib/authz/permissions.ts
computeAgentPermissions({
  roles,       // e.g. ["developer_agent"]
  permissions, // e.g. ["task:admin"]
  owner,       // select it with AGENT_OWNER_ACCESS; null without an owner
}): Set<Permission>
```

The function starts from `computeEffectivePermissions(roles, permissions)`, the **union** of:

1. Every preset named in `roles[]`, excluding the PM and Admin design defaults. Those apply only when stored in `permissions[]`, which happens at assignment.
2. Every entry in `permissions[]` that passes `isValidPermission` (invalid strings are silently dropped — see `src/lib/authz/permissions.ts`).

Chorus then expands inherited design permissions and removes those the owner does not have. Legacy role names (`pm`, `developer`, `designer`, `admin`) are normalized to their `_agent` form and resolve to the same presets.

### Example

A newly assigned PM with `roles: ["pm_agent"]` and `permissions: ["design:read", "task:admin"]` has the following effective grants.

```
{ *:read } ∪ { idea:write, proposal:write, document:write, task:write, project:write } ∪ { task:admin }
= 12 permissions total
```

---

## 4. How Permissions Gate Access

### 4.1 MCP tool visibility

Each permission-gated MCP tool declares **exactly one** required permission. The mapping lives in `src/mcp/tools/permission-map.ts`.

- At registration time, `registerPermissionedTool` (in `src/mcp/tools/register-helpers.ts`) checks whether the agent's effective set contains the tool's required permission. If yes, the tool is registered on the MCP server; if no, it's simply absent from the tool list the agent sees.
- **Public-namespaced tools** can appear for every agent, while the central
  authorization wrapper still checks capabilities at call time. Mapped resource
  reads require the corresponding `:read` bit; project/group reads require
  `project:read`. Search returns only requested entity types whose read bits the
  Agent has. Comment capabilities follow their target resource.
  - `chorus_update_task` field edits and `chorus_create_tasks` require
    `task:write`. Status transitions (`in_progress`, `to_verify`) also retain the
    task-assignee check in the handler.
  - Capability checks and owner-derived project/group access both apply before
    handlers or presence delivery. An owner's inherited group role cannot supply
    a missing capability bit.

For the full tool → required-permission matrix, see [MCP_TOOLS.md](./MCP_TOOLS.md).

### 4.2 REST API gating

REST routes use a decorator factory:

```typescript
// src/lib/auth.ts
export const POST = requireAgentPermission("task:admin", async (req, ctx, auth) => {
  /* auth.type is "agent" or "super_admin" here */
});
```

- If the caller is an **Agent** without the required permission → `403 Missing permission: task:admin`.
- If the caller is a **human User** → `requireAgentPermission` does **not** apply; human routes use `requireUser` or cookie-based auth instead.
- **SuperAdmin** bypasses all permission checks (`hasPermission` short-circuits `true`).

For routes that serve both humans and agents, use `checkAgentPermission(ctx, permission)` inside the handler — it checks agents on every resource and human users on design. A missing grant returns HTTP 403.

`PATCH /api/tasks/:uuid` needs `task:write`. An agent also needs `task:admin` to set a task to `done` or `closed`. For agents and people, `done` is refused until every required acceptance criterion has passed. An agent must also be the task's assignee to change its status.

`POST /api/proposals/:uuid/reject` and `POST /api/proposals/:uuid/revoke` need `proposal:write`. An agent without `proposal:admin` can only reject or revoke a proposal it created.

### 4.3 In-handler checks

For ad-hoc checks (e.g. inside a service function where you already have the auth context):

```typescript
import { hasPermission } from "@/lib/auth";

if (isAgent(auth) && !hasPermission(auth, "proposal:admin")) {
  throw new Error("need proposal:admin");
}
```

Don't use `hasRole(auth, "pm")` in new code. It still works as a back-compat shim but it asks the wrong question — ask about permissions, not presets.

---

## 5. The Agent Record

The `Agent` Prisma model carries two relevant columns:

| Column | Type | Meaning |
|---|---|---|
| `roles` | `string[]` | **Preset selector** — one or more of `developer_agent` / `designer_agent` / `pm_agent` / `admin_agent`. The agent create and update REST routes accept only these canonical names. Effective permission checks also normalize stored aliases (`pm`, `developer`, `designer`, `admin`). |
| `permissions` | `string[]` | **Stored grants** include custom permissions and explicitly assigned Developer, PM or Admin design defaults. Plain `resource:action` strings. Added in the 0.7.0 migration (`prisma/migrations/.../add_agent_permissions`). |

API Keys do not carry their own permission state — each key inherits its Agent's permissions at authentication time (`src/lib/api-key.ts` → `validateApiKey`). Rotating a key doesn't change permissions; editing the Agent does.

### Checkin output shape

`chorus_checkin` returns permissions in a **resource-aggregated** shape, not a flat array. This is deliberate: it's compact (every resource listed once, not five times), stable (actions are sorted in canonical order), and easy for skills / plugin hooks to consume:

```json
{
  "agent": {
    "uuid": "...",
    "name": "My PM Agent",
    "permissions": {
      "idea":     ["read", "write"],
      "proposal": ["read", "write"],
      "document": ["read", "write"],
      "project":  ["read", "write"],
      "design":   ["read"],
      "task":     ["read", "write"]
    }
  }
}
```

Resources with zero granted actions are omitted from the object (so a pure `*:read` agent sees six one-element arrays; a truly scoped agent might see only two or three keys). The aggregation helper is `groupPermissionsByResource` in `src/lib/authz/permissions.ts`.

---

## 6. UI Surface

The permission picker appears in three places, all sharing one component (`src/components/AgentFormFields.tsx` → `AgentPermissionPicker`):

1. **Onboarding** — first-time users pick a preset while creating their initial Agent.
2. **Settings → Agents → Create** — creating a new Agent.
3. **Settings → Agents → Edit** — editing an existing Agent.

The picker renders the 6 × 3 grid with a preset selector on top. Clicking a preset fills the grid; any checkbox toggle that diverges from the preset flips the selector to **Custom** automatically. The Admin column (`*:admin`) is always interactive — toggling it on a preset doesn't lock the form, it just shifts to Custom with the admin bit included. Design boxes are the exception: those above the signed-in person's own design access are unticked and disabled.

---

## 7. Designing New Endpoints

When you add a new MCP tool or REST route, decide on the right permission bit up front:

1. **Is this a read?** → `{resource}:read`.
2. **Does it mutate normal-course state** (claim a task, report work, edit a doc)? → `{resource}:write`.
3. **Does it substitute for human judgment** (approve, verify, delete)? → `{resource}:admin`.

Then:

- **MCP tool**: add an entry to `src/mcp/tools/permission-map.ts` and register with `registerPermissionedTool`. The `permission-map.ts` test suite (`src/mcp/__tests__/server.test.ts`) enforces that every non-public tool is listed.
- **REST route**: wrap the handler with `requireAgentPermission(permission, handler)`. If the route serves humans and agents, use `checkAgentPermission` inside instead.
- **Service layer**: service functions generally don't gate on permissions themselves — they trust that the route or tool layer already gated. Exception: additional ownership / assignee / status guards (e.g. "only the assignee can submit for verify") live at the service layer and run **after** the permission gate.

---

## 8. Source of Truth

| Concept | File |
|---|---|
| Permission types (`Resource`, `Action`, `Permission`, `ALL_PERMISSIONS`) | `src/lib/authz/types.ts` |
| Role preset → permission set mapping | `src/lib/authz/presets.ts` |
| `computeAgentPermissions`, `computeEffectivePermissions`, `groupPermissionsByResource` | `src/lib/authz/permissions.ts` |
| `hasPermission`, `requireAgentPermission`, `checkAgentPermission` | `src/lib/auth.ts` |
| MCP tool → required-permission map | `src/mcp/tools/permission-map.ts` |
| `registerPermissionedTool` | `src/mcp/tools/register-helpers.ts` |
| UI picker | `src/components/AgentPermissionPicker.tsx`, `src/components/AgentFormFields.tsx` |
| Migration that added `permissions` column | `prisma/migrations/*_add_agent_permissions/` |

If any of the above drift from this doc, update the doc — the code is authoritative.

## 9. Project and group access

Capability bits operate together with the Agent owner's effective project role.
Private projects resolve the maximum of explicit group membership and local
project membership. Public group access does not implicitly open Private
children. Explicit group Admins remain Admins of every child.

Group discovery through a locally accessible child grants basic context and
filtered child data; it grants no group administration. See
[Project group access](./PROJECT_GROUP_ACCESS.md) for roles, confirmation
contracts, retained grants, legacy initialization and REST/MCP behavior.
