<!-- agy-continued-from: SKILL.md (chorus-proposal); the first part of this skill is SKILL.md -->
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

This changes the status from `draft` to `pending`. An Admin will review it (see `/chorus-review`).

Add a comment explaining your reasoning:

```
chorus_add_comment({
  targetType: "proposal",
  targetUuid: "<proposal-uuid>",
  content: "This proposal covers... Key decisions: ..."
})
```

### Step 6: Handle Feedback

Read the current review round’s VERDICT before advancing. If the VERDICT is **FAIL**, or an Admin rejects the proposal, you need to revise and resubmit.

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

4. **Resubmit:**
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

# Optional: pin the task to a specific (agent, host, cwd) AgentInstance
chorus_pm_assign_task({ taskUuid: "<task-uuid>", agentUuid: "<developer-agent-uuid>", instanceUuid: "<agent-instance-uuid>" })
```

- Task must be `open` or `assigned`
- Target agent must have `task: ["write"]` permission
- Pass `instanceUuid` to pin the task to a specific online instance (assigns as `agent_instance`; only for yourself or an agent with your owner); omit it for a plain `agent` assignment that inherits the root idea's pinned instance at wake time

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

---

## Next

- After submission, an Admin will review using `/chorus-review`
- After approval, Developers claim tasks using `/chorus-develop`
- For Idea elaboration, see `/chorus-idea`
- For platform overview, see the `chorus` overview skill (`/chorus`).
