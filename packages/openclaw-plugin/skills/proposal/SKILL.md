---
name: proposal
description: Chorus Proposal workflow — create proposals with document and task drafts, manage dependency DAG, validate and submit for review.
license: AGPL-3.0
metadata:
  author: chorus
  version: "0.25.0-demark.11"
  category: project-management
  mcp_server: chorus
---

# Proposal Skill

This skill covers the **Planning** stage of the AI-DLC workflow: creating Proposals that contain document drafts (PRD, tech design) and task drafts with dependency DAGs, then submitting them for Admin review.

> **Tool namespace:** Chorus tools are exposed by the connected MCP server under a `chorus__` prefix on OpenClaw (e.g. `chorus__chorus_pm_create_proposal`). Bare names are used below for readability — prepend `chorus__` when invoking. See `/chorus` for the full rule.

---

## Overview

After an Idea's elaboration is resolved (see `/idea`), the PM Agent creates a Proposal — a container that holds document drafts and task drafts. On Admin approval, these drafts materialize into real Documents and Tasks.

```
Elaboration resolved --> Create Proposal --> Add drafts --> Validate --> Submit --> Reviewer --> Admin /review
```

---

## Tools

**Proposal Management:**

| Tool | Purpose |
|------|---------|
| `chorus_pm_create_proposal` | Create empty proposal container |
| `chorus_pm_set_proposal_repositories` | List the repositories that a draft proposal changes |
| `chorus_pm_set_task_sets` | Split the task drafts into ordered sets, each with pull requests of its own (see "Sets of tasks") |
| `chorus_pm_validate_proposal` | Validate proposal completeness (returns errors, warnings, info) |
| `chorus_pm_submit_proposal` | Submit proposal for Admin approval (draft -> pending) |

**Document Drafts:**

| Tool | Purpose |
|------|---------|
| `chorus_pm_add_document_draft` | Add document draft to proposal |
| `chorus_pm_update_document_draft` | Update document draft content |
| `chorus_pm_remove_document_draft` | Remove document draft from proposal |

**Task Drafts:**

| Tool | Purpose |
|------|---------|
| `chorus_pm_add_task_draft` | Add task draft (returns draftUuid for dependency chaining) |
| `chorus_pm_update_task_draft` | Update task draft |
| `chorus_pm_remove_task_draft` | Remove task draft from proposal |

**Post-Approval (tasks exist):**

| Tool | Purpose |
|------|---------|
| `chorus_create_tasks` | Batch create tasks (supports intra-batch dependencies via draftUuid) |
| `chorus_pm_request_task_set` | Ask a person for a new set in an approved proposal (see "Sets of tasks") |
| `chorus_pm_assign_task` | Assign a task to a Developer Agent |
| `chorus_pm_handoff_task` | Move an in-progress task to another agent, with a reason (see the orchestrate skill) |
| `chorus_pm_create_document` | Create standalone document |
| `chorus_pm_update_document` | Update document content (increments version) |
| `chorus_update_task` (with `addDependsOn` / `removeDependsOn`) | Add or remove task dependencies (with cycle detection) |

**Shared tools** (checkin, query, comment, search, notifications): see `/chorus`

---

## Workflow

### Step 0: Reuse Evidence and Check New Factual Gaps

Read the confirmed input Idea(s) or Documents, current specifications, References and recent context before drafting. Reuse existing findings first; invoke `/research` ([shared rules](../research/SKILL.md)) only for a new factual design gap or explicit user request, subject to explicit skip. Supply the Proposal stage, focused question, existing evidence and budget. Do not automatically repeat Idea research, including on a resumed planning wake; this route also applies to form/MCP-created inputs without a research flag.

If the Proposal does not exist yet, retain candidate source URLs/titles/types in the current context, then include them in `references[]` on the Step 1 `chorus__pm_create_proposal` call when possible. Read `chorus__get_proposal` afterward to obtain actual `references[].uuid`; inline creation returns the container UUID, not individual evidence UUIDs. If it already exists, reuse its evidence or attach new sources via `chorus__add_reference` and take the returned reference `uuid`. Only then write citations such as `[1](ref:<actual-reference-uuid>)` beside supported statements in the design/specifications. Never invent UUIDs or substitute the Proposal UUID.

In OpenSpec/spec-lite modes, resolve the existing spec mode and locator as below, update authoritative local files with findings and real citations, then mirror file bytes using `chorus mcp call … --arg-file content=<file>` (or the port's existing file-reading wrapper). No hand-typed MCP document `content`; spec-lite's durable `spec.md` remains local-only. Free-form mode keeps its normal draft-saving path. Empty/partial results preserve unknowns and continue preparation. Research does not submit, approve, or bypass revision restrictions; pending/approved proposals retain their existing revision gates. A Tracker research-only instruction returns through the Idea route instead of entering this drafting workflow.

### Step 1: Create an Empty Proposal

> **The idea may already have a draft proposal.** In a project that requires a design (`requireDesign` on `chorus_get_project`), the idea skill creates the draft proposal and its design task while the idea is still being discussed. Look first: list the project's drafts with `chorus_get_proposals({ projectUuid: "<project-uuid>", status: "draft", pageSize: 100 })`, reading every page until you have seen `total` proposals, and check each candidate's `inputUuids` with `chorus_get_proposal`. If a draft exists for this idea, **reuse it and skip this create**. A second proposal for the same idea would leave the design and its task behind. See [Proposals for UI ideas](#proposals-for-ui-ideas-projects-that-require-a-design).

**Resolve the spec mode (Step 1.5) BEFORE this create.** In OpenSpec and spec-lite modes the container's `description` MUST carry a locator line (`OpenSpec change slug: <slug>` or `Spec-lite: .chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/`), and `description` can only be set at creation — decide the mode + slug/dated-path first and include that line in this single call. Do NOT create a bare container and then realize you needed it. Free-form mode omits any locator line. (OpenClaw has no SessionStart hook — you resolve the mode inline here; see Step 1.5.)

**Recommended approach:** Create the proposal container first (with the mode's locator line in `description` when applicable), then incrementally add document and task drafts one by one.

```
chorus_pm_create_proposal({
  projectUuid: "<project-uuid>",
  title: "Implement <feature name>",
  description: "Analysis and implementation plan for Idea #xxx",
  inputType: "idea",
  inputUuids: ["<idea-uuid>"]
})
```

**Multiple Ideas:** You can combine multiple ideas into one proposal by passing multiple UUIDs in `inputUuids`.

> **A theme cannot be a proposal input** — `chorus_pm_create_proposal` rejects any input idea with `isContainer = true`. Derive a child idea from the theme and write the proposal on the child instead. (See the theme-ideas section of the `/idea` skill.)

### Step 1.5: Select spec mode

Resolve the spec mode **inline** — OpenClaw has no SessionStart hook to precompute it, so you compute the **whole** contract yourself (not just "is OpenSpec active"), every time you reach this step. Load the `openspec-aware` skill and run its **§1 resolution block (which sources the plugin's shipped `bin/resolve-spec-mode.sh`)**, which yields one of `lite` / `openspec` / `off` (the canonical resolver, byte-identical to the Claude Code copy; `/chorus spec` prints the same result from the TS mirror `src/spec-mode.ts`). The rule: an explicit `CHORUS_SPEC_MODE` (`lite`/`openspec`/`off`) wins; when unset, **OpenSpec is the default whenever usable** (`CHORUS_OPENSPEC_MODE` ≠ `off`, an `openspec/` directory at the project root, and the `openspec` CLI on `PATH`), else **spec-lite**.

- If the resolution says the mode **cannot be honored** (explicit `CHORUS_SPEC_MODE=openspec` but OpenSpec unusable — config-conflict or not-installed), **halt** and surface it; do not silently fall back.
- Otherwise branch on the resolved mode:

- **resolved = spec-lite** (the default when OpenSpec isn't usable, or explicit `CHORUS_SPEC_MODE=lite`) → load the `spec-lite` skill and follow it: pick `$SLUG` (a **capability**, not one change). Ensure the durable `.chorus/specs/<slug>/spec.md` exists (local-only, **no Chorus ids**; use the `spec-lite` skill's inline durable-spec template) and update it in place. Create this change's **dated folder** `.chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/` with its **synced** Chorus-typed docs (`prd.md` primary, optional `tech_design.md`…; use the `spec-lite` skill's inline dated-folder document template). Put the literal locator line `Spec-lite: .chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/` in the **Step 1 create** `description`, then mirror **each** dated-folder `<type>.md` to its persistent Document (`chorus_pm_add_document_draft --arg-file` first time, `chorus_pm_update_document --arg-file` after) via `chorus mcp call … --arg-file content=.chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/<type>.md` (fallback = `chorus-api.sh mcp-tool …` when `chorus` is not on `PATH`). **`spec.md` is never mirrored.** Skip Step 2 below. (Tasks via `chorus_pm_add_task_draft`; no `tasks.md`.)

- **resolved = OpenSpec** (unset with `openspec/` + CLI present and not disabled, or explicit `CHORUS_SPEC_MODE=openspec` that is usable) → follow `openspec-aware` §3. Pick `$SLUG`, scaffold `openspec/changes/<slug>/`, author `proposal.md` / `design.md` / `specs/<capability>/spec.md` locally, then put the literal line `OpenSpec change slug: <slug>` in the **Step 1 create** `description`, and mirror each local file into a document draft.

  > **⛔ Mandatory in OpenSpec mode:** mirror calls fill `content` from the local file — prefer `chorus mcp call … --arg-file content=<file>`, falling back to the `chorus-api.sh` wrapper with `json_encode_file` when `chorus` is not on `PATH` — see `openspec-aware` §3.6. Do **not** call `chorus_pm_add_document_draft` directly from the MCP harness with a hand-typed `content` field. Re-typing thousands of lines through the LLM burns 20k+ content tokens per proposal and breaks byte-equality with the local source of truth (`openspec-aware` §2 Rule 1 explains the full reasoning). Skip Step 2 below when in OpenSpec mode — the file-fill flow in `openspec-aware` §3.6 replaces it for documents.

- **resolved = free-form** (explicit `CHORUS_SPEC_MODE=off`) → proceed with Step 2 unchanged. Author drafts inline as free-form Markdown via direct MCP `chorus_pm_add_document_draft`.

### Step 2: Add Document Drafts

Add document drafts one at a time:

```
# Add PRD
chorus_pm_add_document_draft({
  proposalUuid: "<proposal-uuid>",
  type: "prd",
  title: "PRD: <Feature Name>",
  content: "# PRD: <Feature Name>\n\n## Background\n...\n## Requirements\n..."
})

# Add Tech Design
chorus_pm_add_document_draft({
  proposalUuid: "<proposal-uuid>",
  type: "tech_design",
  title: "Tech Design: <Feature Name>",
  content: "# Technical Design\n\n## Architecture\n...\n## Implementation\n..."
})
```

**Document types:** `prd`, `tech_design`, `adr`, `spec`, `guide`

### Step 3: Add Task Drafts

Add task drafts one at a time. The response returns the new draft's `draftUuid` — use it directly for `dependsOnDraftUuids` in subsequent drafts.

**`acceptanceCriteriaItems` is required** — every task draft must include at least one item with a non-blank `description`, or the call is rejected. Use the structured `acceptanceCriteriaItems` array (the legacy `acceptanceCriteria` Markdown string does not satisfy the requirement).

```
# First task -> response includes { draftUuid, draftTitle }
chorus_pm_add_task_draft({
  proposalUuid: "<proposal-uuid>",
  title: "Implement <component>",
  kind: "implementation",
  description: "Detailed description of what to build...",
  priority: "high",
  storyPoints: 3,
  acceptanceCriteriaItems: [
    { description: "Criteria 1", required: true },
    { description: "Criteria 2", required: true }
  ]
})

# Second task — depends on first
chorus_pm_add_task_draft({
  proposalUuid: "<proposal-uuid>",
  title: "Write tests for <component>",
  kind: "verification",
  description: "Unit and integration tests...",
  priority: "medium",
  storyPoints: 2,
  acceptanceCriteriaItems: [
    { description: "Test coverage > 80%", required: true }
  ],
  dependsOnDraftUuids: ["<draftUuid-from-first-task>"]
})
```

> To edit a draft's criteria later via `chorus_pm_update_task_draft`, pass a non-empty `acceptanceCriteriaItems` to replace them; omit the field to leave them unchanged. The field cannot be used to clear criteria.

**Task priority:** `low`, `medium`, `high`

**Task kind:** `implementation`, `verification`, `docs`, or `other`. Set `kind` on each draft to describe its actual purpose. Both `chorus_pm_add_task_draft` and `chorus_pm_update_task_draft` accept it; omitting `kind` on update preserves the existing value. It is optional for compatibility with older proposals. Kind is draft-only metadata, visible in `taskDraftIndex`, and is not copied to materialized Tasks; do not add it to `chorus_create_tasks` or `chorus_update_task`.

### Step 3.5: List the Repositories

List every repository that the tasks change, so that the approver sees where the work happens:

```
chorus_pm_set_proposal_repositories({ proposalUuid: "<proposal-uuid>", repositories: ["<Owner/Name>"] })
```

- Each repository is `Owner/Name` or its link, up to 20. The call replaces the whole list, and `[]` clears it.
- If you know them when you create the proposal, pass the same `repositories` to `chorus_pm_create_proposal` instead.
- The list can change only while the proposal is a draft. Approval copies it to the idea.
- Leave the list empty when no repository changes. `chorus_pm_validate_proposal` then reports `I-REPOSITORIES`, which is only information and never blocks submitting.
- An older server has no such tool. Name the repositories in the tech design then.

### Step 3.6: Split the Tasks into Sets (Only When Needed)

Most proposals need no sets: all their tasks share one pull request in each repository. Split the task drafts into sets when some tasks need an earlier pull request to merge, or when a person asks to split an oversized pull request. The rules and examples are in "Sets of tasks" below.

### Step 4: Review and Refine Drafts

```
# Review current state. chorus_get_proposal defaults to section:"basic"
# (metadata + a lightweight draft index, no bodies). Use section:"full" to
# see every draft's content, or section:"documents"/"tasks" for one kind.
chorus_get_proposal({ proposalUuid: "<proposal-uuid>", section: "full" })

# Update a document draft
chorus_pm_update_document_draft({
  proposalUuid: "<proposal-uuid>",
  draftUuid: "<draft-uuid>",
  content: "Updated content..."
})

# Update a task draft
chorus_pm_update_task_draft({
  proposalUuid: "<proposal-uuid>",
  draftUuid: "<draft-uuid>",
  description: "Updated description...",
  kind: "implementation",
  dependsOnDraftUuids: ["<other-draft-uuid>"]
})

# Remove a draft
chorus_pm_remove_task_draft({
  proposalUuid: "<proposal-uuid>",
  draftUuid: "<draft-uuid>"
})
```

### Proposals for UI ideas (projects that require a design)

This applies when `chorus_get_project` returns `requireDesign: true` and an input idea has `includesUi: true` or was deleted. **When `requireDesign` is false, skip this section.** The earlier steps (mark the idea, wait for a direction, create the draft proposal and the design task) are in the idea skill.

1. **Reuse the draft proposal** that holds the design task. Add the PRD, the tech design and the task drafts to it (Steps 2 to 4). Never create a second proposal for the idea.
2. **Wait for the designer.** Write the documents while the designer works, but do not submit until the designer has submitted the design task (`to_verify`).
3. **Check the design against the brief.** Read the designer's work report (`chorus_get_task`, `chorus_get_comments`) and the frames (`chorus_design_list_links({ proposalUuid: "<proposal-uuid>" })`, which needs `design:read`; without it, use the table in the designer's report). Every screen and state in the design task must have a frame with a captured image, or be listed as left out with a reason you accept. For these proposals the linked frames are required, not optional. If something is missing or wrong, comment on the design task, @mention the designer, and end the turn until they answer. The designer fixes the frames and captures them again; the task stays submitted. Do not verify the design task. Nobody has to verify it before the proposal is approved, so the person approves the design once, together with the plan.
4. **Put the design table in the tech design**, under a `## Design` heading: the address of the draft design file, then one row per screen and state.

   | Screen | State | Frame | Notes |
   |---|---|---|---|
   | <screen> | <state> | <frame name> | |
   | <screen> | <state> | not drawn | <why it was left out> |

   If the app has only one theme, say so under the table.

5. **Add the copy task.** It is a normal task draft (`chorus_pm_add_task_draft` with `kind: "other"`, not a design task) for the designer: after approval, copy the approved frames from the draft file into the official design. Its description tells the designer to compare the draft with the current official screen first, and to ask a person when that screen has changed since the draft was started. Build tasks do not depend on it, because they follow the approved images.
6. **Validate and submit** (Step 5). The design check adds these issues:
   - `E-UI-MARK`: an input idea has no mark. Set `includesUi` on the idea.
   - `E-DESIGN-MISSING`: no frame is linked to the proposal. A link to a whole file does not count.
   - `E-DESIGN-CAPTURE`: a linked frame has no captured image. Ask the designer to take a snapshot of it.
   - `E-DESIGN-IDEA-DELETED`: an input idea was deleted, so nobody can tell whether it included UI. Link a frame and have it captured, or ask a person to waive the design.
   - `I-DESIGN-WAIVED`: a person decided that this proposal needs no design. `chorus_get_proposal` returns it as `designWaiver`.

   The same check runs again when the proposal is approved.
7. **After approval** the design task is verified like any other task (the review skill), and the copy task becomes a real task: assign it to the designer with `chorus_pm_assign_task`.

**You cannot waive a design.** Only a person can. When you think a UI proposal needs no design, or the project has no designer, ask a person in a comment and wait: post a comment (`chorus_add_comment`) that @mentions your owner, then end the turn. Do not submit without the design, and do not mark the idea as not including UI to get past the check.

### Linking designs during proposal generation (optional)

When the idea or PRD has a UI, attach the design to the proposal (or to an existing document) so build tasks can follow it.

```
chorus_design_list_providers({})                 # enabled providers, your credential status, agentConnection hint
chorus_design_link({ providerId: "<id>", urlOrId: "<design URL>", proposalUuid: "<proposal-uuid>" })
chorus_design_create({ providerId: "<id>", title: "<name>", proposalUuid: "<proposal-uuid>" })   # new file, linked
chorus_design_list_assets({ linkUuid: "<file-link-uuid>" })   # pass each chosen frame's externalId to chorus_design_link as urlOrId
chorus_design_open_session({ linkUuid: "<link-uuid>" })   # editorUrl, agentConnection and embedAvailable. Agents never receive a preview URL.
chorus_design_list_links({ proposalUuid: "<proposal-uuid>" })   # check pinnedSnapshot.trigger before building
```

- Provider credentials are per caller. Use the temporary admin grant described below with `PUT /api/design/credentials/[providerId]`. Never send tokens through MCP or chat.
- **Chorus only records links and snapshots. Edit the canvas through the design tool's own MCP.** Read `agentConnection` from `chorus_design_list_providers` or `chorus_design_open_session` (`null` means the provider offers none): `serverName`, `transport`, `url` or `command`, `auth`, and `preconditions` (for example "the file must be open in a signed-in editor"). Connect with its `setup` line for your client (for example `claude mcp add --transport http <serverName> <url> ...`), authenticate as `auth` says, then use that server's tools.
- `chorus_design_list_assets` may list only a file's top-level frames. A nested frame or a component can still be linked by its address: pass that address to `chorus_design_link` as `urlOrId`. The steps for your design tool below give its form.
- **A design that changes after the submission is shown to the approver.** Before an approval, Chorus compares each linked design with its picture from the submission. The approver sees every design that looks different, was linked or unlinked since, is gone from the design file, or was saved again before Chorus had its submission picture. They must confirm these designs before they can approve.
- Submission and approval both pin a snapshot. An approval does not draw the design again afterwards: it pins a copy of the picture that the check before it found. In `chorus_design_list_links`, `pinnedSnapshot` is the latest successful pin. Treat it as the approved picture only when `pinnedSnapshot.trigger === "proposal_approve"`. If the proposal is approved and the pin is missing or shows `proposal_submit`, there is no approved picture, and waiting does not bring one: ask a person before building. Fetch `imageUrl` and check `sourceSavedAt` for the design save time. A null value means “Save time unknown”.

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

### Step 5: Validate and Submit

After submission, the current active orchestrator asks for a managed proposal review; otherwise the submitter asks. Call `chorus_request_review({ targetType, targetUuid, round })` without `reviewerUuid`. On `requested`, end the turn without polling. On `self_review`, start the matching read-only reviewer sub-agent in the same turn. If the tool is missing or an older server requires `reviewerUuid`, use that same fallback once. Other errors need resolution; a round-limit error stops the loop for human review.

Before submitting, validate to preview issues:

```
chorus_pm_validate_proposal({ proposalUuid: "<proposal-uuid>" })
```

Returns `{ valid, issues }` with error, warning, and info levels. Fix errors before submitting.

Dependency errors block submission. Repair drafts while the proposal is in `draft`; if it is pending, use the normal authorized `chorus_pm_reject_proposal` revision flow first.

- `E-DEP-UNKNOWN`: replace unknown or foreign dependencies with task-draft UUIDs returned by `chorus_pm_add_task_draft` in this same proposal (confirm with `chorus_get_proposal`, `section: "tasks"`), or remove invalid edges. Do not use materialized Task UUIDs.
- `E-DEP-SELF`: remove the current draft's own UUID from its `dependsOnDraftUuids`.
- `E-DEP-CYCLE`: inspect the reported cycle path and remove or redirect edges to match the real execution order; reordering the displayed task list does not break a cycle.

Replace the affected dependency list with `chorus_pm_update_task_draft`, retaining valid edges (use `[]` if none remain). This update deliberately omits `kind`, preserving its existing value:

```
chorus_pm_update_task_draft({
  proposalUuid: "<proposal-uuid>",
  draftUuid: "<affected-draft-uuid>",
  dependsOnDraftUuids: ["<valid-same-proposal-draft-uuid>"]
})
chorus_pm_validate_proposal({ proposalUuid: "<proposal-uuid>" })
```

Revalidate after repairs and resolve all errors before `chorus_pm_submit_proposal`.

Kind checks are advisory: `I-KIND` means no draft declares a kind, so classification-based implementation coverage cannot be checked; `W-IMPL` means at least one kind is declared but none is `implementation`. Neither advisory blocks submission. Inspect the actual requested scope, existing repository work, task descriptions and AC rather than trusting labels alone. Add or correct real implementation coverage when required by that scope. A justified docs-only or verification-only proposal is valid: record why no new implementation is needed in its description or review context; never fabricate implementation tasks or relabel unrelated work merely to silence an advisory.

When validation passes:

```
chorus_pm_submit_proposal({ proposalUuid: "<proposal-uuid>" })
```

This changes the status from `draft` to `pending`. An Admin will review it (see `/review`).

Add a comment explaining your reasoning:

```
chorus_add_comment({
  targetType: "proposal",
  targetUuid: "<proposal-uuid>",
  content: "This proposal covers... Key decisions: ..."
})
```

### Step 5.5: Local Proposal Reviewer Fallback

> Use the local reviewer only on `self_review` or when automatic routing is unavailable on an older server.

Obtain an independent VERDICT before considering the proposal ready for Admin approval:

1. **Preferred — spawn a reviewer sub-agent.** Use the OpenClaw `sessions_spawn` tool to spawn a sub-agent whose `task` tells it to **invoke the `/proposal-reviewer` skill** (bundled with this plugin) against the proposal, then wait for it (poll the `subagents` tool or use `sessions_yield` — do NOT detach; you need its VERDICT before proceeding). The sub-agent inherits the plugin skills, so `/proposal-reviewer` is available to it; that skill is read-only and posts a `VERDICT:` comment on the proposal. Example task prompt:
   > `Run the /proposal-reviewer skill to review proposalUuid <uuid>. Read the proposal, its documents, the idea, and the elaboration; classify findings BLOCKER/NOTE; post your VERDICT comment on the proposal when done.`

2. **Fallback — review it yourself.** If `sessions_spawn` is unavailable on your host (spawning disabled by policy), perform the review yourself as a **focused, read-only pass** following the `/proposal-reviewer` skill's procedure: read `chorus_get_proposal`, `chorus_get_comments`, the linked idea, and the elaboration; check document completeness, task granularity, AC ↔ requirement coverage, the dependency DAG, and integration checkpoints; then record the result yourself via `chorus_add_comment` ending with a `VERDICT:` line (PASS / PASS WITH NOTES / FAIL). Do NOT modify any drafts during this pass — it is review-only. Use the same BLOCKER vs NOTE classification the `/proposal-reviewer` skill defines.

3. **Read the VERDICT and act:**
   ```
   chorus_get_comments({ targetType: "proposal", targetUuid: "<proposal-uuid>" })
   ```
   Find THIS round's `VERDICT:` comment — the one posted after your dispatch, not an older round's:
   - **PASS** / **PASS WITH NOTES** — proceed; an Admin can approve (notes are non-blocking).
   - **FAIL** — go to Step 6 and fix the BLOCKERs before resubmitting.

If no new `VERDICT:` comment appears after the reviewer returns, check what it *did* post. A comment reporting that the round limit was reached, or any other explicit refusal to review, is a deliberate escalation to a human: STOP — do not respawn, do not self-review, do not post a VERDICT of your own. If it posted nothing at all, respawn it ONCE, telling it to stay within its turn budget and reserve its last turns for the VERDICT, then apply this same check again to what the retry posts. An explicit refusal from the retry still means STOP; only a second true silence lets you fall back to reviewing manually (Step 5.5 fallback) and post the VERDICT yourself. **Absence is never a PASS.**

### Step 6: Handle Feedback

After the reviewer runs (or an Admin reviews), if the VERDICT is **FAIL** or the Admin rejects, you need to revise and resubmit.

**IMPORTANT:** A proposal in `pending` status cannot be edited. You **must** reject it first to return it to `draft` status before editing any drafts.

1. **Read feedback:**
   ```
   chorus_get_proposal({ proposalUuid: "<proposal-uuid>", section: "full" })
   chorus_get_comments({ targetType: "proposal", targetUuid: "<proposal-uuid>" })
   ```
   Identify BLOCKERs from the reviewer VERDICT or rejection note.

2. **Reject the proposal** (self-reject your own, or ask admin to reject someone else's):
   ```
   chorus_pm_reject_proposal({
     proposalUuid: "<proposal-uuid>",
     reviewNote: "Reviewer FAIL. Fixing BLOCKERs: <list>"
   })
   ```
   This returns the proposal to `draft` status. PM agents can only reject their own proposals; admin agents can reject any proposal.

3. **Revise the drafts:**
   ```
   chorus_pm_update_document_draft({ proposalUuid: "<proposal-uuid>", draftUuid: "<uuid>", content: "..." })
   chorus_pm_update_task_draft({ proposalUuid: "<proposal-uuid>", draftUuid: "<uuid>", ... })
   ```

4. **Resubmit and re-run the reviewer** (Step 5 → Step 5.5 again):
   ```
   chorus_pm_submit_proposal({ proposalUuid: "<proposal-uuid>" })
   ```

### Step 7: Post-Approval

When the Admin approves:
- Document drafts become real Documents
- Task drafts become real Tasks (status: `open`, ready for developers)
- The Idea's displayed status is automatically derived from Proposal and Task progress -- no manual update needed

### Step 8: Manage Task Dependencies (Optional)

After tasks are created, you can manage dependencies:

**Batch create tasks with intra-batch dependencies:**

```
chorus_create_tasks({
  projectUuid: "<project-uuid>",
  tasks: [
    { draftUuid: "draft-db", title: "Create database schema", priority: "high", storyPoints: 2 },
    { draftUuid: "draft-api", title: "Implement API endpoints", priority: "high", storyPoints: 4, dependsOnDraftUuids: ["draft-db"] },
    { title: "Write integration tests", priority: "medium", storyPoints: 2, dependsOnDraftUuids: ["draft-api"] }
  ]
})
```

**Add/remove dependencies on existing tasks:**

```
chorus_update_task({ taskUuid: "<task-B-uuid>", addDependsOn: ["<task-A-uuid>"] })
chorus_update_task({ taskUuid: "<task-B-uuid>", removeDependsOn: ["<task-A-uuid>"] })
```

Dependencies are validated: same project, no self-dependency, no cycles (DFS detection).

### Step 9: Assign Tasks to Developer Agents (Optional)

```
chorus_pm_assign_task({ taskUuid: "<task-uuid>", agentUuid: "<developer-agent-uuid>" })
```

- Task must be `open` or `assigned`
- Target agent must have `task: ["write"]` permission

---

## Sets of tasks

A set is a group of tasks in one proposal that share a branch and a pull request in each repository. Sets have an order. A later set waits until every task of the earlier sets is done or closed and their pull requests are merged. Each later set gets a branch of its own, started from the updated base branch.

Most proposals need no sets. Sets work only when the idea uses one feature branch (`featureBranch.enabled` in `chorus_get_idea`). Without it, no set waits.

**When a new set is allowed.** Create a later set for tasks that need the earlier PR to merge, or when a person asks to split an oversized PR. Chorus warns at 10,000 changed lines or 150 files. Give the merge dependency or PR size as the reason. With an approved proposal send the new-set request using only tasks that have not started. A dependency on work that is available on the same branch is not by itself a reason for a separate set.

- **Needs a set:** the web app installs the client library from the package registry, and the library is published only after its pull request is merged. The app's tasks can't work before that merge, so they go into set 2.
- **Needs no set:** the API handler reads a new database table in the same repository. The handler's task depends on the table's task and finds the table on the shared branch. Both stay in one set, with one pull request.

If you are not sure, use no sets. A person approves the split, and a reviewer checks every reason.

**Work that requires the merge**, such as release or deploy, gets a later set. When the release or deploy needs no PR, put it in a set of its own without a PR. The earlier set must complete its review and have its PRs merged before that work can start.

**How to add sets.** Call this while the proposal is a draft, after you added the task drafts:

```
chorus_pm_set_task_sets({
  proposalUuid: "<proposal-uuid>",
  sets: [
    { title: "Library", taskDraftUuids: ["<draft-uuid>", "<draft-uuid>"] },
    { title: "App", reason: "The app installs the library from the registry, which has it only after the merge", taskDraftUuids: ["<draft-uuid>"] }
  ]
})
```

- The call replaces all sets, and `sets: []` removes them.
- Use two to ten sets, or none. Every task draft is in exactly one set.
- Every set after the first needs a `reason`: one line on the merge dependency or PR size, up to 200 characters. A `title` has up to 80 characters.
- No task depends on a task in a later set.
- Only one proposal of an idea can have sets.
- `chorus_pm_validate_proposal` reports a wrong grouping as `E-SET-*`, which blocks submitting. `W-SET-NO-DEP` says that no task in a later set depends on an earlier set: check that the sets are needed. `W-SET-OFF` says that the idea does not use one feature branch, so the sets have no effect.
- An older server has no such tool. Use no sets then, and say in the tech design which tasks have to wait for which merge.

**After approval.** Chorus creates the sets together with the tasks, and `chorus_get_proposal` lists them in `taskSets[]`.

- A new task of a proposal that has sets names its set: pass the set's `uuid` as `taskSetUuid` for that task to `chorus_create_tasks`. A design task is in no set.
- A new dependency on a task in a later set is refused.
- Only the agent that the idea is assigned to can move a task to another set or ask for a new set. The orchestrate skill has the steps ("Sets of tasks").

---

## Document Writing Guidelines

### PRD Structure
```markdown
# PRD: <Feature Name>

## Background
Why this feature is needed.

## Requirements
### Functional Requirements
- FR-1: ...

### Non-Functional Requirements
- NFR-1: ...

## User Stories
- As a <role>, I want <action>, so that <benefit>

## Out of Scope
What is NOT included.
```

### Tech Design Structure
```markdown
# Technical Design: <Feature Name>

## Overview
High-level approach.

## Architecture
System design, component interactions.

## Data Model
Schema changes, new tables.

## API Design
New/modified endpoints.

## Module Contracts
Shared conventions across tasks: return value format, error handling pattern, cross-module call points.

## Implementation Plan
Step-by-step implementation order.

## Risks & Mitigations
Potential issues and how to address them.
```

### Task Writing Guidelines

Good tasks are:
- **Module-scoped** — One cohesive functional module per task, not a single function or file
- **Testable** — Clear, cohesive acceptance criteria are **required** on every task (at least one non-blank item; max 6; group related checks into one criterion but list key coverage, e.g. "All tests pass: service layer unit tests, API integration tests, edge case handling")
- **Sized** — 1-8 story points (hours of agent work)
- **Ordered** — Use `dependsOnDraftUuids` / `dependsOnTaskUuids` to express execution order
- **Descriptive** — Include enough context for a developer agent to start without questions. For tasks with cross-module dependencies, reference the tech design's Module Contracts in the AC
- **Integration checkpoints** — For DAGs with 4+ tasks, include at least one integration checkpoint task at a convergence point whose AC requires end-to-end execution of preceding modules together
- **Hallucination-aware** — When tasks involve external dependencies, note in the task description that developers should verify specifics (API signatures, CLI flags, config keys, model IDs, etc.) against official docs rather than relying on LLM memory

### Task Granularity

Each task should correspond to an **independently runnable and testable functional module** — not a single function, file, or API endpoint. Avoid splitting closely related functionality into separate tasks; the Chorus workflow overhead per task (claim → implement → self-test → submit → verify) adds up quickly.

**Bad → Good examples:**
- Bad: `Book Search` + `Book CRUD` (2 tasks) → Good: `Book Management` (1 task covering CRUD + Search for the same entity)
- Bad: `Chart Rendering` + `Statistics Calculation` (2 tasks) → Good: `Data Analytics` (1 task covering stats + visualization as one module)

---

## Tips

- Keep PRD focused on *what* and *why*; tech design focused on *how*
- Break large features into cohesive module-scoped tasks — but avoid over-splitting related functionality into too many tiny tasks
- Add `storyPoints` to help prioritize and estimate effort
- Keep acceptance criteria cohesive — group related verifications into one item rather than listing each check separately
- Always set up task dependency DAG — tasks without dependencies are assumed parallelizable
- When multiple tasks share data formats or call each other, define contracts in the tech design before writing task AC
- When combining multiple ideas, explain how they relate in the proposal description
- Request review after submission where you own dispatch. Use the local reviewer on fallback.

---

## Next

- After submission, an Admin will review using `/review`
- After approval, Developers claim tasks using `/develop`
- For Idea elaboration, see `/idea`
- For platform overview, see `/chorus`
