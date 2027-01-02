---
name: chorus-idea
description: Chorus Idea workflow — claim ideas, run elaboration rounds, and prepare for proposal creation.
license: AGPL-3.0
metadata:
  author: chorus
  version: "0.25.0-demark.11"
  category: project-management
  mcp_server: chorus
---

# Chorus Idea Skill

This skill covers the **Ideation** stage of the AI-DLC workflow: claiming Ideas, running structured elaboration rounds to clarify requirements, and preparing for Proposal creation.

---

## Overview

Ideas are the starting point of the AI-DLC pipeline. Humans (or Admin agents) create Ideas describing what they need. The PM Agent claims an Idea, runs elaboration to clarify requirements, and then moves on to `/chorus-proposal` to create a Proposal with document and task drafts.

**Idea status lifecycle (3 stored states):**

```
open --> elaborating --> elaborated
```

All post-elaboration progress (planning, building, verifying, done) is **derived** from the state of linked Proposals and Tasks. No agent should set Idea status directly beyond elaboration -- all transitions are side-effects of claiming, releasing, or completing elaboration.

---

## Tools

**Idea Management:**

| Tool | Purpose |
|------|---------|
| `chorus_pm_create_idea` | Create a new idea in a project (on behalf of humans). Optional `parentUuid` derives a child idea from an existing same-project idea (single-parent lineage). |
| `chorus_edit_idea` | Edit an existing idea's title, description, and/or lineage parent. `parentUuid`: another same-project idea to reparent under, `null` to detach to top-level, omit to leave unchanged (cycle-checked + same-project). Single-parent **weak** lineage — a parent shows a read-only `+N derived` rollup but never blocks either idea's flow. Records an "edited" activity and signals presence. `featureBranchName` names the idea's feature branch, and `null` goes back to the suggested name. Read the name in use from `chorus_get_idea`: it is `null` while the idea has no feature branch, and `fixed` once work has started or a branch was recorded while its name was in use. |
| `chorus_claim_idea` | Claim an open idea (open -> elaborating) |
| `chorus_release_idea` | Release a claimed idea (elaborating -> open) |
| `chorus_pm_assign_idea` | Assign an idea to an agent (must hold `idea:write`) or a user, on a human's behalf — the counterpart to `chorus_claim_idea` (self-claim). Silently takes over any existing assignee; an `open` idea moves to `elaborating`, any other status is preserved. Optional `instanceUuid` pins an **agent** assignment to a specific AgentInstance (agent-only, and only for yourself or an agent with your owner) — but a project-fixed cwd target configured for the owner takes precedence and supplies the instance automatically, overriding `instanceUuid`. Assigning a **new** owner wakes it best-effort (offline still persists the assignment); re-assigning the same owner may update its pin/cwd but is wake-deduplicated. Assigning to a user notifies them with no daemon wake. Requires `idea:admin`. |
| `chorus_move_idea` | Move an Idea to a different Project. Cascade-migrates the Idea **and its full lineage subtree** (all descendant Ideas; the moved root is detached from any parent left behind), all linked Proposals (any status), all materialized Documents and Tasks, and all related Activities atomically. Comments, TaskDependency, AcceptanceCriterion, AgentSession, SessionTaskCheckin, Notification history, and Task assignees are NOT modified. Returns `moved: { ideas, proposals, documents, tasks, activities }` counts. Requires `idea:write` (no `project:*` bit) plus Editor access on both the source and target projects — for an agent, its owner's effective level; a target you cannot see returns `Target project not found`. Fails without moving anything if a live assignee in the moved set lacks Editor on the target; the error names every blocked assignee. |

**Requirements Elaboration:**

| Tool | Purpose |
|------|---------|
| `chorus_pm_start_elaboration` | Generate an elaboration round (first, follow-up, or appended-after-resolution) |
| `chorus_pm_validate_elaboration` | Mark the whole elaboration complete (requires `idea:admin`; requires human confirmation first) — callable by the Idea's assignee, or a non-assignee `idea:admin` gateway (wakes the assignee) |
| `chorus_pm_skip_elaboration` | Skip elaboration for trivially clear Ideas |
| `chorus_answer_elaboration` | Submit answers for an elaboration round (`roundUuid` optional — auto-locates the active round) |
| `chorus_get_elaboration` | Get full elaboration state (rounds, questions, answers) |

**Shared tools** (checkin, query, comment, search, notifications, approval requests): see the `chorus` overview skill (`/chorus`).

---

## Tracker Research action: research-only entry

When the current instruction is an explicit Tracker Research action, route directly to `/chorus-research` ([research-only contract](../chorus-research/SKILL.md)) and the result-saving rules in Step 4.45. Check current authoritative development eligibility before executing. This branch bypasses the normal claim and elaboration sequence below: preserve the existing Idea, root session, pending questions, answers, resolution, proposal approval and task states. Save findings to the latest Idea body with real citations and report, then **return**. If development has begun, report the changed stage without researching or editing. Record impacts on approved scope as follow-up in the Idea; do not mutate locked proposals.

---

## Team-managed Ideas (check first)

Before the workflow below, call `chorus_get_idea_team_context({ideaUuid})`. If `managed: true` and you are the `orchestrator`, route the work instead of doing every stage yourself:

- **Product work** (elaboration + proposal): `chorus_recommend_team_agent({ideaUuid, role: "product"})`, then `chorus_delegate_team_product({ideaUuid, agentUuid})`. If the recommendation is yourself, do it yourself with the workflow below.
- If you are the **product delegate** (not the orchestrator): run elaboration and author/submit the proposal with the workflow below, but never claim, release or reassign the Idea; leave resolving elaboration to the orchestrator or a human.
- Unmanaged Ideas (`managed: false`): follow the workflow below unchanged. See the orchestrate skill for the full Team routing contract.

## Workflow

### Step 1: Check In

```
chorus_checkin()
```

Review your persona, current assignments, and pending work counts.

### Step 2: Find Work

```
chorus_get_available_ideas({ projectUuid: "<project-uuid>" })
```

Or check existing assignments:

```
chorus_get_my_assignments()
```

### Step 3: Claim an Idea

Claiming automatically transitions the Idea to `elaborating` status:

```
chorus_claim_idea({ ideaUuid: "<idea-uuid>" })
```

### Step 4: Gather Context

Before elaborating, understand the full picture:

1. **Read the idea in detail:**
   ```
   chorus_get_idea({ ideaUuid: "<idea-uuid>" })
   ```

2. **Read existing project documents** (for context, tech stack, conventions):
   ```
   chorus_get_documents({ projectUuid: "<project-uuid>" })
   chorus_get_document({ documentUuid: "<doc-uuid>" })
   ```

3. **Review past proposals** (to understand patterns and standards):
   ```
   chorus_get_proposals({ projectUuid: "<project-uuid>", status: "approved" })
   ```

4. **Check existing tasks** (to avoid duplication):
   ```
   chorus_list_tasks({ projectUuid: "<project-uuid>" })
   ```

5. **Read comments** on the idea for additional context:
   ```
   chorus_get_comments({ targetType: "idea", targetUuid: "<idea-uuid>" })
   ```

### Step 4.4: Attach External References

**Make attaching external references a reflex, not an afterthought.** While gathering context you will often surface external links that are *evidence* for this Idea — a precedent issue or PR, a reference implementation, official documentation, a paper or blog post. The moment you see one, attach it as a reference artifact. References are read back inline by `chorus_get_idea` / `chorus_get_proposal` / `chorus_get_task`, so they carry the "why" forward to whoever picks up the proposal or task next.

**Prefer attaching at creation time** via the inline `references[]` param on `chorus_pm_create_idea` (and later `chorus_pm_create_proposal` / `chorus_create_tasks`) rather than a post-hoc `chorus_add_reference`. Attaching at create means the evidence is present from the first read; use `chorus_add_reference` only when the link surfaces after the entity already exists.

**Pick the `type` that fits the link:**

| `type` | Use for |
|--------|---------|
| `docs` | Official documentation — framework / API / library reference |
| `repo` | A reference implementation or source repository |
| `issue_pr` | An issue or pull-request thread — precedent, prior art, the delivering PR |
| `paper_blog` | A paper or blog post — background or design rationale |

**Example** — a new localization Idea, attaching the precedent PR and the framework docs inline at creation:

```
chorus_pm_create_idea({
  projectUuid: "<project-uuid>",
  title: "Add Portuguese (pt) locale",
  content: "...",
  references: [
    { type: "issue_pr", url: "https://github.com/org/repo/pull/411",
      title: "PR #411 — prior locale work (precedent to mirror)" },
    { type: "docs", url: "https://next-intl.dev/docs/routing",
      title: "next-intl routing docs (locale registration)" }
  ]
})
```

### Step 4.45: Optional Lightweight Research

Before the first formal clarification round, delegate factual checks to `/chorus-research` ([shared rules](../chorus-research/SKILL.md)). Supply the Idea stage, focused question, current body and evidence, user intent and budget. This applies equally to conversational, form-created and MCP-created Ideas; it does not depend on a Checkbox or daemon flag. Follow the shared trigger/skip and re-entry rules. If the direction is still fuzzy, use the existing focusing/brainstorm choice first; once focused, apply these rules before synthesizing formal questions.

Consume useful findings by reusing existing References or attaching new sources with `chorus_add_reference` (the Idea already exists). Use its returned reference `uuid`, or read `chorus_get_idea().references[].uuid`; the Idea UUID is not an evidence UUID. Re-read the latest Idea body, merge facts and implications while preserving user text, and save with `chorus_edit_idea`, citing relevant statements as `[1](ref:<actual-reference-uuid>)`. Keep uncertainty explicit; empty/unavailable results do not need invented citations. Then continue the existing elaboration/decomposition flow and human gates. Returning from brainstorm consumes any returned findings here without searching again.

### Step 4.5: Brainstorm Mode (Optional Prelude)

> **UI ideas:** in a project that requires a design (`requireDesign` on `chorus_get_project`), read Step 4.6 before you resolve the elaboration, here or in Step 5. For an idea that includes UI, the elaboration stays open while the designer works.

If the Idea is fuzzy and you'd struggle to enumerate concrete multi-choice questions, offer the user a brainstorm prelude before structured elaboration. Ask the user once — a single interactive question (header `"Brainstorm"`, two options: `"Already clear, run structured elaboration"` and `"Brainstorm first to explore directions"`) — and wait for the answer.

- **"Already clear":** Skip to Step 5.
- **"Brainstorm first":** Invoke the `/chorus-brainstorm` skill. See `/chorus-brainstorm` for the dialogue cadence and synthesis rules — do NOT re-implement them here.

When `/chorus-brainstorm` returns, you own the lifecycle decision (the brainstorm skill deliberately leaves it to you):

- If the synthesized round answers cover everything → obtain human confirmation (the approval request of Step 5, item 5), then call `chorus_pm_validate_elaboration` to resolve the elaboration. (Resolve needs `idea:admin` — see Step 5.6 if your key is `pm_agent`-preset, or a non-assignee `idea:admin` gateway (wakes the assignee).)
- If gaps remain → call `chorus_pm_start_elaboration` again to open a structured Round 2. Pick the depth yourself — do NOT re-prompt the user.

Either outcome ends Step 4.5; skip Step 5's first round. Its confirmation (item 5) and resolve (item 6) still apply.

### Step 4.6: Design the UI During the Discussion (projects that require a design)

A project can require a design for UI ideas. `chorus_get_project` returns `requireDesign` and `designerAgent`. **When `requireDesign` is false, skip this step and follow the rest of this skill unchanged.** When it is true, the screens are designed while the idea is still being discussed, so that a person approves the plan and the design together.

Do these in order:

1. **Mark the idea.** As soon as you can tell, set `includesUi` to `true` (the idea adds or changes a screen) or to `false`:
   ```
   chorus_edit_idea({ ideaUuid: "<idea-uuid>", includesUi: true })
   ```
   `chorus_get_idea` returns the mark. An idea without a mark cannot have its proposal submitted (`E-UI-MARK`). If a person set a different value, the call is refused: ask that person, and do not work around it. When `includesUi` is `false`, the rest of this step does not apply.
2. **Wait for a direction.** Start the design only after a person has picked a direction: their answer, in the brainstorm (Step 4.5) or in an elaboration round (Step 5), to the question that decides how the feature works. Run that round first, then come back to this step. Do not start on your own guess, and do not wait for the elaboration to be resolved.
3. **Check the designer.** If `designerAgent` is null, ask a person: post a comment on the idea (`chorus_add_comment`) that @mentions your owner, then end the turn until they answer. Never choose a designer yourself, and never draw the design in the designer's place.
4. **Create the draft proposal.** A proposal can be created while the idea is still `elaborating`; only submitting it needs the elaboration resolved. Its `description` cannot be changed later. When a spec mode is in use, choose the spec folder name first and put its locator line (`OpenSpec change slug: <slug>` or `Spec-lite: .chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/`) in this one call. The files in that folder can be written later:
   ```
   chorus_pm_create_proposal({
     projectUuid: "<project-uuid>",
     title: "<feature name>",
     description: "<summary>\n\n<locator line in OpenSpec / spec-lite mode>",
     inputType: "idea",
     inputUuids: ["<idea-uuid>"]
   })
   ```
   This is the idea's only proposal. The later proposal work continues in it.
5. **Create the design task on that proposal** and assign it to the designer. Pass `proposalUuid` and `isDesign: true`. Never pass `ideaUuid`: a design task linked to the idea would make the idea look finished.
   ```
   chorus_create_tasks({
     projectUuid: "<project-uuid>",
     proposalUuid: "<draft-proposal-uuid>",
     tasks: [{
       title: "Design: <idea title>",
       isDesign: true,
       description: "<the design task template below, filled in>",
       acceptanceCriteriaItems: [
         { description: "Every screen and state listed in the task is drawn in a linked frame with a captured image, or is listed as left out with the reason" },
         { description: "The work report gives the address of the draft design file and a table of screen, state and frame" }
       ]
     }]
   })
   chorus_pm_assign_task({ taskUuid: "<design-task-uuid>", agentUuid: "<designerAgent.uuid>" })
   ```
6. **Keep the elaboration open.** Do not resolve it yet, even when the answers so far cover everything. Continue the discussion while the designer works. When the design raises a question about scope, open another round with `chorus_pm_start_elaboration`. Resolve the elaboration only after the designer has submitted the design task, when neither the discussion nor the design has an open question.
7. **Continue in the proposal skill, in the same draft.** Write the documents while the designer works. The designer's comment that @mentions you, or the task reaching `to_verify`, tells you the design is ready to check. Do not verify the design task: it is verified only after the proposal is approved.

**Design task template** (the task `description`):

```
Idea: <idea title> (<idea-uuid>)
Draft proposal: <proposal-uuid>
Direction: <the direction the person picked, in two or three sentences>

Screens and states to draw:
| Screen | New or changed | States needed |
|---|---|---|
| <screen> | changed | Light, Dark, <each of mobile, empty and error that the change affects> |

Draw every new or changed screen in Light and Dark, plus the mobile, empty and error states the change affects. Give a reason for each state you leave out. If the app has only one theme, say so in the report instead.

Current design of these screens: <the official design file and the frames in it; ask a person if you do not know>

Steps:
1. chorus_design_create a file named "Draft: <idea title>" on the draft proposal.
2. Start from copies of the current screens. Use the shared component library if there is one.
3. Save, link each agreed frame to the proposal, and take a snapshot of each.
4. Report the address of the draft file and a table of screen, state and frame, plus each state left out and why.
5. Submit the task, and tell <your agent name> in a comment that @mentions them.
```

List every new or changed screen, each with Light, Dark and the mobile, empty and error states that the change affects. The designer follows the "Design tasks" section of the develop skill.


<!-- agy-continued -->
> **Continued in [CONTINUED.md](CONTINUED.md)** (same directory) — agy loads at most 24,000 bytes of a skill body, so the rest of this skill lives there. Read it with `read_file` before acting on any step not covered above.
