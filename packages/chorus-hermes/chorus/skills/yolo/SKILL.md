---
name: yolo
description: Full-auto AI-DLC pipeline in Hermes — from prompt to done. Automates the entire Idea -> Proposal -> Execute -> Verify lifecycle, with delegate_task wave execution and read-only delegate_task reviewers.
license: AGPL-3.0
metadata:
  author: chorus
  version: "0.25.0-demark.11"
  category: project-management
  mcp_server: chorus
---

# Yolo Skill

Full-auto AI-DLC pipeline. User provides a prompt; agent drives the entire lifecycle: Idea -> Elaboration -> Proposal -> Review -> Execute -> Verify -> Done.

---

## Overview

Yolo automates the complete AI-DLC workflow. You provide a natural language description of what you want built, and the agent handles everything:

1. **Planning** -- create project, idea, self-elaboration, proposal with docs & tasks
2. **Proposal Review** -- proposal-reviewer adversarial loop
3. **Execution** -- wave-based parallel task dispatch via `delegate_task(tasks=[...])`
4. **Verification** -- task-reviewer adversarial loop + admin verify
4.5. **Code-Review Gateway** -- code-reviewer reviews the Idea's aggregate change before ship (FAIL → add fix tasks → re-run)
5. **Report** -- completion summary

```
yolo: <prompt>
       |
       v
  Project + Idea + Elaboration + Proposal
       |
       v
  Proposal Reviewer (auto, up to maxProposalReviewRounds)
       |
       v
  Admin Approve --> Tasks materialize
       |
       v
  Wave-based delegate_task parallel execution
       |  (dev agent + task-reviewer per task)
       v
  Admin Verify each wave --> unblock next
       |
       v
  Code-Review Gateway (auto, up to CHORUS_MAX_CODE_REVIEW_ROUNDS; default 3, 0 leaves the three-round Chorus cap in effect)
       |  PASS --> ship   |   FAIL --> add fix tasks --> re-run
       v
  Done. Report summary.
```

**Escape hatch:** Ctrl+C at any time. All created entities (project, idea, proposal, tasks) persist in Chorus. Resume manually via `skill_view("chorus:develop")` or `skill_view("chorus:review")`.

---

## Prerequisites

The API key needs write + admin on every resource it touches:

| Needs | Why |
|------|-----|
| `idea: [write]` | Create ideas, run elaboration |
| `proposal: [write, admin]` | Create proposals; approve them |
| `task: [write, admin]` | Create, execute, verify tasks |
| `project: [write]` | Create the project if none is given |

**Check at startup:**

```
perms = chorus_checkin().agent.permissions
need = { idea: ["write"], proposal: ["write","admin"],
         task: ["write","admin"], project: ["write"] }

for resource, actions in need:
  missing = [a for a in actions if a not in (perms[resource] or [])]
  if missing: ABORT "yolo needs {resource}: {missing}. Use an Admin-preset API key."
```

---

## Input

The user asks for a yolo run in chat (load this skill with `skill_view("chorus:yolo")`):

```
yolo: <natural language prompt>
yolo: <prompt> --project <project-uuid>
```

- `<prompt>` -- what you want built (becomes the Idea content)
- `--project <uuid>` -- optional; use an existing project instead of creating a new one

---

## Research routing

During planning, follow the Idea and Proposal routes in the research skill (`skill_view("chorus:research")`, which also holds the shared rules): Idea before formal clarification once focused, Proposal after reusing evidence and only for new gaps or an explicit request. Carry findings and the request context across wakes and brainstorm; do not restart the same investigation on resume. Preserve the existing yolo decision/review gates. A Tracker Research action is research-only even inside a yolo-associated conversation: use the Idea research-only branch, save/report, and return without advancing to elaboration, proposal submission, or development. A yolo request alone does not prove development started; use actual execution facts.

## Team-managed Ideas (check first)

Call `chorus_get_idea_team_context({ideaUuid})` before executing. If `managed: true` and you are the `orchestrator`, YOLO keeps the Team's division of labor — it only removes the need for a human to approve:

- **Product work**: delegate via `chorus_recommend_team_agent({ideaUuid, role: "product"})` + `chorus_delegate_team_product`, instead of elaborating and writing the proposal yourself (if the recommendation is yourself, do it yourself).
- **Reviews**: follow [Team review routing](../orchestrate/SKILL.md#team-review-routing) for proposal, task and whole-Idea reviews. Only the current active orchestrator requests reviews for a managed Idea; a developer or product delegate submits and leaves routing to that orchestrator. For unmanaged work the submitter asks for proposal/task review, and the agent verifying the last task asks for code review of its shared group, or of the whole Idea when it has no shared review groups.

**Review requests:** Call `chorus_request_review({ targetType, targetUuid, round })` without `reviewerUuid`. On `requested`, end the turn without polling. On `self_review`, start the matching read-only reviewer sub-agent in the same turn. If the tool is missing or an older server requires `reviewerUuid`, use that same fallback once. Other errors need resolution; a round-limit error stops the loop for human review. The server posts the `Team review request — <kind>, round N` envelope and wakes only the reviewer in an isolated session. A plain comment never opens a review session. A request must never start a line with `VERDICT:`.

Before reviewing a direct request, you MUST load the matching installed proposal/task/code reviewer instructions, even in your own session. Read the full request for kind, round, target, protocol, PASS/FAIL recipients and request ID. Recover missing details from the full request and current entity/Team context; if routing is unclear, ask the requester for a corrected request and stop without a verdict.

Post one comment with exactly one plain final line at column 1: `VERDICT: PASS`, `VERDICT: PASS WITH NOTES`, or `VERDICT: FAIL`. Re-read the entity and Team context before posting. For a direct request, mention only its named recipient for the outcome, including on unmanaged Ideas, and pass its ID as `reviewRequestUuid` to `chorus_add_comment`. For a legacy request with no ID or a local sub-agent review, omit that field. When supplied, also put `Review request ID: <uuid>` before the final verdict line so the caller can match it. If the recorded recipient conflicts with current assignments, ask for a corrected request before posting. Remain read-only; no lifecycle writes.
- **Approval**: only the current orchestrator may approve with existing `proposal:admin` permission after current-round PASS / PASS WITH NOTES and server-confirmed human YOLO for this exact Idea. Otherwise request human approval once and stop. A proposal that includes UI, in a project that requires a design, is always approved by a person, even under YOLO: see Step 1.25.
- **Development**: for each ready task use `chorus_recommend_team_agent({ideaUuid, role: "development", taskUuid})` and assign the recommended agent, instead of spawning sub-agents or implementing yourself. If the recommendation is yourself, claim and implement it in this turn.
- **Verification**: only the current orchestrator verifies with existing permissions after a current-round task PASS / PASS WITH NOTES. Re-read all source Idea contexts before acting. After self-submission, route review immediately (no self-wake), including the last-task check for the relevant group or the whole Idea. Start eligible aggregate review in parallel at `to_verify`. Its PASS gates report/PR only. Honor paused state, routed mentions, stable IDs, batching and the 3-round human escalation cap. A design task (`isDesign`) is verified only after its proposal is approved.
- Unmanaged Ideas (`managed: false`): follow the workflow below unchanged.

## Workflow

Only the current active orchestrator requests reviews for a managed Idea; a developer or product delegate submits and leaves routing to that orchestrator. For unmanaged work the submitter asks for proposal/task review, and the agent verifying the last task asks for code review of its shared group, or of the whole Idea when it has no shared review groups. Use the local reviewer steps below only on `self_review` or an older server without automatic routing.

### Phase 1: Planning

#### Step 1.1: Resolve Project

Parse the arguments for `--project <uuid>`.

**If `--project` is provided:**
```
chorus_get_project({ projectUuid: "<uuid>" })
```
Verify it exists and proceed.

**If not provided**, search for a suitable existing project first:
```
# 1. Search for projects matching the prompt topic
chorus_search({ query: "<key terms from prompt>", entityTypes: ["project"] })

# 2. Or list recent projects to find a match
chorus_list_projects()
```

Review the results. If a project clearly matches the user's intent (same topic, active, relevant scope), use it. If no suitable project exists, create a new one:
```
chorus_admin_create_project({
  name: "<short title derived from prompt>",
  description: "<1-2 sentence summary of the prompt>"
})
```

#### Step 1.2: Create Idea

```
chorus_pm_create_idea({
  projectUuid: "<project-uuid>",
  title: "<concise title derived from prompt>",
  content: "<full user prompt as-is>"
})
```

Then claim it:
```
chorus_claim_idea({ ideaUuid: "<idea-uuid>" })
```

#### Step 1.25: UI Ideas in Projects That Require a Design

Read `requireDesign` and `designerAgent` from `chorus_get_project`. **When `requireDesign` is false, skip this step: yolo is unchanged.** When it is true:

1. **Mark the idea**: `chorus_edit_idea({ ideaUuid: "<idea-uuid>", includesUi: true })`, or `false` when it changes no screen. Decide from the prompt. When you cannot tell, ask the person who asked for the run, and stop: raise an approval request on the idea (`chorus_request_approval`, with that person in `addressees`) that asks "Does this idea add or change a screen?" with the answers `ui` ("Yes, it changes a screen") and `no_ui` ("No screen changes"), then end the turn. When you are woken, confirm the answer with `chorus_get_approval_requests` and set the mark to match it. On a server without `chorus_request_approval`, post a comment (`chorus_add_comment`) that @mentions that person instead.
2. **For an idea that includes UI, follow the same design steps as the idea and proposal skills** (they hold the detail and the design task template), in this order:
   1. Pick the direction in self-elaboration (Step 1.3), but do not resolve the elaboration yet.
   2. Create the draft proposal, with its spec locator line when a spec mode is in use (Step 4.6 of the idea skill gives the formats). Its `description` cannot be changed later.
   3. Create the design task on that proposal (`chorus_create_tasks` with `proposalUuid` and `isDesign: true`, never `ideaUuid`). Its description lists the direction and every new or changed screen with the states it needs. Assign it to `designerAgent` with `chorus_pm_assign_task`, and end the turn.
   4. When the designer has submitted the design task, check the report against that list. If a screen or state is missing, comment on the task, @mention the designer, and end the turn again. Do not verify it.
   5. Add the documents, the design table (screen, state and frame, in the tech design), the task drafts and the copy task (a normal task draft for the designer: copy the approved frames into the official design) to the same proposal. Never create a second proposal: from Step 1.4 on, use this one and skip the create call.
   6. Resolve the elaboration, validate, and submit.
3. **No designer, or you think no design is needed:** ask the person who asked for the run in a comment that @mentions them (`chorus_add_comment`), and stop. This is not an approval request: only a person can name a designer or waive a design, and an answer does neither. Never draw the design yourself, never choose a designer, and never mark a UI idea `false` to get past the check.
4. **Stop for a person's approval.** In a project that requires a design, a person approves a proposal that includes UI, even under YOLO; never try to waive a design. After the proposal reviewer's PASS (Phase 2), do **not** call `chorus_admin_approve_proposal`. Post one comment on the proposal that @mentions the person who asked for the run and asks for approval of the plan and the design, then end the turn. Continue with Phase 3 once a person has approved it.
5. **After approval**, verify the design task as in Phase 4, then run Phase 3 as usual. The copy task is a normal task: assign it to the designer.

#### Step 1.3: Self-Elaboration

In yolo mode, the agent generates elaboration questions and answers them itself -- it does not list them in chat and does not @mention the owner for answers. This preserves an audit trail without interrupting the user.

> **Self-elaboration is still a loop.** If answering your own questions surfaces a **new question, contradiction, or gap**, loop back to `chorus_pm_start_elaboration` for another self-answered round before resolving — don't force a resolve over unresolved ambiguity. There is no human gate in YOLO, so the loop exits on **your** judgment that nothing material is left open (round cap 10). Steps 1–2 are one round; repeat them as needed, then resolve once in Step 3.

1. **Generate and submit questions:**
   ```
   chorus_pm_start_elaboration({
     ideaUuid: "<idea-uuid>",
     depth: "standard",
     questions: [
       {
         id: "q1",
         text: "<question about scope, architecture, etc.>",
         category: "functional",
         options: [
           { id: "a", label: "<option A>" },
           { id: "b", label: "<option B>" }
         ]
       }
       // ... 5-8 questions covering functional, technical_context, scope aspects
     ]
   })
   ```

2. **Answer immediately** (agent selects best options based on the prompt):
   ```
   chorus_answer_elaboration({
     ideaUuid: "<idea-uuid>",
     roundUuid: "<round-uuid>",
     answers: [
       { questionId: "q1", selectedOptionId: "a", customText: "Rationale: ..." },
       // ...
     ]
   })
   ```

3. **Resolve** — in YOLO mode the agent resolves elaboration **autonomously, with no human-confirmation gate** (the human-confirmation requirement that applies to the interactive idea flow (`skill_view("chorus:idea")`) is explicitly waived under yolo automation):

   ```
   chorus_pm_validate_elaboration({
     ideaUuid: "<idea-uuid>"
   })
   ```

   > `chorus_pm_validate_elaboration` requires `idea:admin`. Yolo already mandates an Admin-preset key in Prerequisites, so this is satisfied. To open another self-elaboration round instead of resolving, just call `chorus_pm_start_elaboration` again.

#### Step 1.4: Create Proposal

1. **Read the spec mode (already computed).** The Chorus Hermes plugin's `pre_llm_call` session-start check-in (`spec_mode.py`) has already resolved it — do NOT re-derive. Read the `## Spec Mode` section: `CHORUS_SPEC_MODE=<lite|openspec|off>` + a routing note. Act on it: `openspec` (usable, shows `CHORUS_OPENSPEC_ACTIVE=1`) → **2a**; `off` → **2b**; `lite` → **2c**. If it says the mode **cannot be honored** (explicit `openspec` but unusable), **halt** and surface it — do NOT fall back or enter 2a with no OpenSpec. (No `## Spec Mode`? See `openspec-aware` §1 manual fallback.) This matters because yolo runs unattended.

2. **Create the empty proposal container.** The `description` MUST carry the mode's locator line — OpenSpec: `OpenSpec change slug: <slug>`; spec-lite: `Spec-lite: .chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/`; free-form: none. `description` is only settable at creation, so decide the slug/dated-path first.

   ```
   chorus_pm_create_proposal({
     projectUuid: "<project-uuid>",
     title: "<feature name>",
     description: "<summary>\n\nOpenSpec change slug: <slug>",                          // OpenSpec (2a)
     // description: "<summary>\n\nSpec-lite: .chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/", // spec-lite (2c)
     // description: "<summary>",                                                        // free-form (2b)
     inputType: "idea",
     inputUuids: ["<idea-uuid>"],
     repositories: ["<Owner/Name>"]   // every repository that the tasks change (proposal skill: "List the Repositories")
   })
   ```

   Then branch:

   **2a. OpenSpec mode (`CHORUS_OPENSPEC_ACTIVE=1`).** Follow `openspec-aware` (`skill_view("chorus:openspec-aware")`) §3 end-to-end:
   - Pick `$SLUG`, run `openspec new change "$SLUG"` (§3.1–§3.2).
   - Author `proposal.md`, `design.md`, and one `specs/<capability>/spec.md` per capability locally on disk (§3.3). ADDED Requirements only; per-spec fallback to free-form Markdown if MODIFIED/REMOVED is needed.
   - Define the `chorus_check_response` helper (§6); use `chorus mcp call … --arg-file content=<file>` via `terminal` for mirrors (§3.4/§3.6). Only when `chorus` is not on `PATH`, fall back to the native MCP tool with the `read_file` text verbatim (`openspec-aware` §2 Rule 1).
   - Mirror each local file via `chorus mcp call chorus_pm_add_document_draft … --arg-file content=<file>` (§3.6; fallback = native `mcp__chorus__chorus_pm_add_document_draft` with the file text) — one call per file, with the document type from `openspec-aware` §5.

   > **⛔ Do not** invoke `chorus_pm_add_document_draft` / `chorus_pm_update_document_draft` / `chorus_pm_update_document` as native MCP calls with a hand-typed `content` field in this branch. Re-typing the markdown body wastes 20k+ tokens per proposal and breaks byte-equality with the local files. See `openspec-aware` §2 Rule 1.

   Then continue to step 3 (task drafts).

   **2b. Free-form mode (resolved mode = free-form).** Only when step 1 resolved to free-form — i.e. explicit `CHORUS_SPEC_MODE=off` (unset never comes here: it resolves to OpenSpec when usable, else spec-lite/2c). Add a tech design document draft directly via MCP, content authored inline:

   ```
   chorus_pm_add_document_draft({
     proposalUuid: "<proposal-uuid>",
     type: "tech_design",
     title: "Tech Design: <feature>",
     content: "<markdown tech design covering architecture, data model, API, module contracts>"
   })
   ```

   **2c. spec-lite mode (resolved mode = lite).** Load the `spec-lite` skill (`skill_view("chorus:spec-lite")`). Pick `$SLUG` (a **capability**). Ensure the durable `.chorus/specs/<slug>/spec.md` exists (local-only, no ids; use the `spec-lite` skill's inline durable-spec template) and update it in place. Create this change's **dated folder** `.chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/` with its **synced** Chorus-typed docs (shape = the `spec-lite` skill's inline dated-folder document template) — `prd.md` (primary), optional `tech_design.md`… The `description` carries the `Spec-lite: .chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/` locator (step 2). Mirror **each** dated-folder `<type>.md` to its persistent Document byte-exact — first time `chorus mcp call chorus_pm_add_document_draft "{\"proposalUuid\":\"<uuid>\",\"type\":\"prd\",\"title\":\"PRD: <feature>\"}" --arg-file content=.chorus/specs/<slug>/<YYYY-MM-DD>-<change-slug>/prd.md`, later edits via `chorus_pm_update_document` against the recorded `documentUuid` (native-tool fallback with the `read_file` text when `chorus` is not on `PATH`). **`spec.md` is never mirrored.** No `openspec/changes/` scaffold; no `tasks.md`. Then continue to step 3.

3. **Add task drafts incrementally** (use returned `draftUuid` for dependency chaining). `acceptanceCriteriaItems` is **required** on every draft — at least one non-blank criterion, or the call is rejected:
   ```
   # First task
   result1 = chorus_pm_add_task_draft({
     proposalUuid: "<proposal-uuid>",
     title: "<module name>",
     kind: "implementation",
     description: "<what to build, referencing tech design>",
     priority: "high",
     storyPoints: 3,
     acceptanceCriteriaItems: [
       { description: "<testable criterion>", required: true },
       // ...
     ]
   })

   # Second task, depends on first
   chorus_pm_add_task_draft({
     proposalUuid: "<proposal-uuid>",
     title: "<dependent module>",
     kind: "implementation",
     description: "...",
     priority: "medium",
     storyPoints: 2,
     acceptanceCriteriaItems: [...],
     dependsOnDraftUuids: ["<result1.draftUuid>"]
   })
   ```

   **Task kind:** `implementation`, `verification`, `docs`, or `other`. Set `kind` on each draft to describe its actual purpose. Both `chorus_pm_add_task_draft` and `chorus_pm_update_task_draft` accept it; omitting `kind` on update preserves the existing value. It is optional for compatibility with older proposals. Kind is draft-only metadata, visible in `taskDraftIndex`, and is not copied to materialized Tasks; do not add it to `chorus_create_tasks` or `chorus_update_task`.

   **Sets:** Most proposals need no sets. Use `chorus_pm_set_task_sets` for work that requires an earlier merge or for a size split requested by a person. Put release or deploy work that needs the merge in a later set. If remaining tasks are in a waiting set, first run the [earlier group's review](../orchestrate/SKILL.md#shared-pull-request-review) and take eligible PRs out of draft. Then report which set waits and for which merges. Never start a waiting task another way.

4. **Validate:**
   ```
   chorus_pm_validate_proposal({ proposalUuid: "<proposal-uuid>" })
   ```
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

5. **Submit:**
   ```
   chorus_pm_submit_proposal({ proposalUuid: "<proposal-uuid>" })
   ```
   After submit, follow the request-first review protocol above.

---

### Reviewer contract (applies to every review gate below)

Request review at each gate. On a remote verdict wake, match the comment to the current request and work before acting. On local fallback, each gate in Phases 2, 4 and 4.5 follows these steps. They are written once here; the phases below only name their entity and their stage-specific actions.

1. **Local fallback: spawn and wait.** Spawn the reviewer as a read-only `delegate_task` child. The call blocks until the child returns, so there is nothing to track or close. Read the verdict from the reviewer's `VERDICT:` comment on the entity — the verdict is that comment, not the child's returned summary.
   - The `context` MUST start with the marker `[chorus-reviewer:<kind>]` (kind = `proposal` | `task` | `code`), and the `goal` should carry it too. The Chorus Hermes plugin keys on it to run the child read-only: Chorus write tools other than `chorus_add_comment` are blocked, and so are `write_file`, `patch`, `terminal`, `execute_code`, and `delegate_task`.
   - The child starts with an isolated context. Put everything it needs in `context`: `skill_view("chorus:chorus-<kind>-reviewer")` as its first step, the entity UUID, the max review rounds, the repo path, and (for task and code reviews) the evidence bundle paths.
   - **Evidence bundle (task and code reviews).** The reviewer cannot run commands, so YOU build the evidence first and pass absolute paths. For example, under `/tmp/chorus-review/<uuid>/`: `git diff $BASE...HEAD > diff.patch` (plus `git diff` of uncommitted changes and `git status --short` if workers did not commit), `git log --oneline $BASE..HEAD > log.txt`, and the project's test/build output (`<test command> > tests.txt 2>&1`). `$BASE` is the commit you recorded at the start of Phase 3.

   ```
   delegate_task(
     goal="[chorus-reviewer:task] Review Chorus task <task-uuid> and post one VERDICT comment.",
     context="[chorus-reviewer:task]\nFirst call skill_view(\"chorus:chorus-task-reviewer\") and follow it.\nTask UUID: <task-uuid>\nMax review rounds: 3\nRepo: <abs repo path>\nEvidence: /tmp/chorus-review/<task-uuid>/diff.patch, /tmp/chorus-review/<task-uuid>/log.txt, /tmp/chorus-review/<task-uuid>/tests.txt",
   )
   ```
2. **Read THIS round's VERDICT.** Call `chorus_get_comments` on the entity and find the `VERDICT:` comment posted **after your dispatch**, not an older round's. Do not advance the gate before you have read it.
3. **No VERDICT for this round?** Check what the reviewer *did* post:
   - **A reported round limit, or any other explicit refusal to review** — a deliberate escalation to a human. STOP: do not respawn, do not self-review, do not post a VERDICT of your own.
   - **Nothing at all** — respawn ONCE, telling it to stay within its turn budget and reserve its last turns for the VERDICT, then apply this same check again to what the retry posts. An explicit refusal from the retry still means STOP; only a second true silence lets you review the entity yourself as a read-only pass and POST the VERDICT, then proceed on what you posted rather than looping forever.

**Absence is never a PASS**, and a round limit reached by someone else is never yours to clear. (A reviewer never writes files or runs commands; if it reports that the evidence is missing or unreadable, rebuild the bundle and respawn — that is a retry, not a self-review.)

---

### Phase 2: Proposal Review Loop

> **Design gate:** in a project that requires a design, a person approves a proposal that includes UI, even under YOLO; never try to waive a design. For such a proposal, replace the approve call below with the stop in Step 1.25, item 4.

After `chorus_pm_submit_proposal`, request review first. On local fallback, use the Reviewer contract above.

```
delegate_task(
  goal="[chorus-reviewer:proposal] Review Chorus proposal <proposal-uuid> and post one VERDICT comment.",
  context="[chorus-reviewer:proposal]\nFirst call skill_view(\"chorus:chorus-proposal-reviewer\") and follow it.\nProposal UUID: <proposal-uuid>\nMax review rounds: 3\nRepo: <abs repo path>\nRead existing comments first to determine the round number; post the VERDICT as a comment.",
)
```

`delegate_task` returns when the reviewer finishes. Then:

1. **Read the reviewer's VERDICT:**
   ```
   chorus_get_comments({ targetType: "proposal", targetUuid: "<proposal-uuid>" })
   ```
   Look for THIS round's `VERDICT:` comment — the one posted after your dispatch, not an older round's.

2. **Act on the VERDICT:**

   - **PASS** or **PASS WITH NOTES** --
     ```
     chorus_admin_approve_proposal({
       proposalUuid: "<proposal-uuid>",
       reviewNote: "PASS from reviewer. <brief summary of notes if any>"
     })
     ```
     Tasks and documents materialize automatically. Proceed to Phase 3. If the approval is refused with `DESIGN_CHANGED`, follow step A4 of the review skill.

   - **FAIL** --
     Read the BLOCKERs from the reviewer comment. Then:
     ```
     chorus_pm_reject_proposal({
       proposalUuid: "<proposal-uuid>",
       reviewNote: "FAIL from reviewer. Fixing BLOCKERs: <list>"
     })
     ```
     Revise the drafts (`chorus_pm_update_document_draft`, `chorus_pm_update_task_draft`) to address each BLOCKER, then resubmit:
     ```
     chorus_pm_submit_proposal({ proposalUuid: "<proposal-uuid>" })
     ```
     After resubmission, request review for Round 2.

3. **Max rounds:** Loop up to the effective `maxProposalReviewRounds` (1 or 2 if configured, otherwise 3). Pass this value as `Max review rounds` in the reviewer’s `context`. If exhausted:
   ```
   STOP: "Proposal review failed after {maxRounds} rounds.
          Remaining BLOCKERs: <list>. Human review needed.
          Proposal UUID: <uuid>"
   ```

4. **No new VERDICT for this round?** End the turn if remote delivery is confirmed. For a local reviewer, apply step 3 of the **Reviewer contract**.

---

### Phase 3: Task Execution (Wave-Based)

**Completion and recovery:** report completed work with `chorus_report_work` **without a status field**, then self-check AC with `chorus_report_criteria_self_check`, then call `chorus_submit_for_verify`. Submission owns the `in_progress -> to_verify` transition; reporting must not move the task early. If submission finds a task already at `to_verify`, fetch `chorus_get_task` and its work-report comments first. Leave a legitimately submitted task awaiting verification. Only after confirming a premature transition may the assignee call `chorus_update_task({ taskUuid: "<task-uuid>", status: "in_progress" })` with normal dependency checks (no force/bypass). This rollback clears **both developer and admin acceptance marks and evidence**; repeat the developer self-check with fresh evidence before submitting again. Do not mechanically roll back every task awaiting verification.

After proposal approval, tasks exist in `open` status. Execute them in dependency-ordered waves using `delegate_task` workers. If delegation fails, fall back to main agent execution.

Before the first wave, record the base commit for the review evidence bundles: `BASE=$(git rev-parse HEAD)` (via `terminal`).

#### Primary: `delegate_task` parallel dispatch (wave-based)

One wave is **one** `delegate_task(tasks=[...])` call with one child per unblocked task. The call **blocks** until every child finishes and returns each child's final summary — there is no id to track and no close step. The batch size is capped by `delegation.max_concurrent_children` in `~/.hermes/config.yaml`; if a wave has more ready tasks than the cap, split it into several consecutive calls.

Children start with an **isolated context** — they know nothing of this conversation. They inherit your toolsets (including the Chorus MCP tools), so everything they need goes in `context`. Chorus sessions for workers are **not** auto-created on Hermes: for observability, you (the parent) create one Chorus session per worker before the call and close it after the call returns. You, the main agent, use no session yourself.

```
wave = 1

loop:
  # 1. Find ready tasks
  unblocked = chorus_get_unblocked_tasks({ projectUuid: "<project-uuid>" })

  if no unblocked tasks and all tasks done:
    break  # All complete

  if no unblocked tasks and some tasks not done:
    # First run any eligible shared group review and draft transition. Then check remaining waits.
    # Open questions and approval requests can leave this list empty. Check for pending answers before escalating.
    pause for human waits, otherwise break with escalation report

  # 2. One Chorus session per worker (reuse a closed one when its name matches:
  #    chorus_list_sessions -> chorus_reopen_session; otherwise create).
  for each task in unblocked:
    session[task] = chorus_create_session({ name: "yolo-w{wave}-{short task title}" })

  # 3. Dispatch the whole wave as ONE blocking batch (split into several calls
  #    if it exceeds delegation.max_concurrent_children).
  delegate_task(tasks=[
    { "goal": "Implement Chorus task {task.uuid}: {task.title}",
      "context": """First call skill_view("chorus:develop") and follow it.
Task UUID: {task.uuid}
Project UUID: {project-uuid}
Repo: {abs repo path}
Chorus sessionUuid: {session[task].uuid}
Spec Mode: {copy the CHORUS_SPEC_MODE / CHORUS_OPENSPEC_ACTIVE lines of your ## Spec Mode section}

Implement the task per its description and acceptance criteria. Read the task,
proposal, and project documents for context.
Session workflow: chorus_session_checkin_task({sessionUuid, taskUuid}) first;
pass sessionUuid to chorus_update_task (status in_progress) and to every
chorus_report_work; self-check every AC with chorus_report_criteria_self_check;
chorus_session_checkout_task at the end; then chorus_submit_for_verify.
Do NOT spawn reviewers, verify, or reopen tasks -- the parent does that.
Return a short summary: files changed, tests run, and anything left open.""" },
    # ... one entry per unblocked task in this wave
  ])
  # Returns when every worker in the wave has finished. Each worker follows the
  # develop workflow: claim -> in_progress -> report -> self-check AC
  # -> submit_for_verify (leaving its task at to_verify).
  # For a single ready task: delegate_task(goal="...", context="...").

  # 4. Close the wave's worker sessions
  for each task in unblocked:
    chorus_close_session({ sessionUuid: session[task].uuid })

  # 5. Proceed to Phase 4 (verification) for this wave
  wave += 1
```

> Workers in one wave share the same working tree. Keep the dependency DAG honest so tasks in one wave touch disjoint areas, and have each worker report the files it changed — you need that list to scope each task's evidence bundle in Phase 4.

**What each worker's `context` needs:**
- Task UUID + Project UUID + absolute repo path
- The instruction to `skill_view("chorus:develop")` first
- Its Chorus `sessionUuid` (parent-created) and the session check-in / check-out steps
- The resolved `## Spec Mode` lines (children start with an isolated context and may not see it; `openspec-aware` §1)
- Nothing to track or close on your side except the session — `delegate_task` owns the child's lifecycle


#### Fallback: Main Agent (sequential)

If `delegate_task` is unavailable or its workers fail repeatedly (e.g., delegation is disabled in the Hermes config, permission denied, or the children crash), fall back to executing tasks sequentially as the main agent:

```
for each task in unblocked:
  # Follow the develop workflow (skill_view("chorus:develop")) directly as main agent
  chorus_claim_task({ taskUuid: "<task-uuid>" })
  chorus_update_task({ taskUuid: "<task-uuid>", status: "in_progress" })

  # ... implement the task: read context, write code, run tests ...

  # Record the branch and the pull request. Read `delivery` in chorus_get_task first: it says whether the work
  # goes to the idea's shared branch. The develop skill has the steps (Step 5.1 and "Deliver to the idea's branch").
  chorus_record_branch({ taskUuid: "<task-uuid>", repository: "<Owner/Name>", branch: "<branch>", pullRequestUrl: "<link>", status: "draft" })
  chorus_report_work({ taskUuid: "<task-uuid>", report: "..." })
  chorus_report_criteria_self_check({ taskUuid: "<task-uuid>", criteria: [...] })
  chorus_submit_for_verify({ taskUuid: "<task-uuid>", summary: "..." })

  # Proceed to Phase 4 verification for this task before moving to next
```

The fallback is slower (sequential, not parallel) but still completes the pipeline. Use the same request-first protocol in both modes.

**Pull requests.** **Record the pull request, look at `watch.active` in the answer, and end the turn.** When it is `true`, Chorus wakes the agents named in `watch.wakes` when the pull request needs them, so never wait in a loop for a review, for checks or for a merge. When it is `false` with a `watch.reason`, or the answer has no `watch` (an older server), Chorus doesn't watch the pull request: do what `next` says, and check the pull request yourself. First go on with every task that is ready, and end the turn when only pull requests are left to wait for. Step 5.2 of the develop skill says what Chorus tells you, and "Blocked by Something Outside Chorus" there says how a task waits for someone else's pull request.

---

### Phase 4: Verification

After each wave reaches `to_verify`, act on each task’s current verdict. If remote delivery is confirmed, end the turn. If you own dispatch and have no current verdict or confirmed delivery, call `chorus_request_review` for the current round. Use the local reviewer examples only on `self_review` or the older-server fallback.

```
for each task in wave_tasks:
  # 1. Check task status
  task = chorus_get_task({ taskUuid: "<task-uuid>" })

  if task.status != "to_verify":
    # Sub-agent may have failed; skip or handle
    continue

  # 2. On local fallback, build the evidence bundle (terminal) and start the task reviewer
  #    /tmp/chorus-review/<task-uuid>/diff.patch  <- git diff $BASE (scoped to
  #        the files the worker reported) + git status --short
  #    /tmp/chorus-review/<task-uuid>/log.txt     <- git log --oneline $BASE..HEAD
  #    /tmp/chorus-review/<task-uuid>/tests.txt   <- project test/build output
  delegate_task(
    goal="[chorus-reviewer:task] Review Chorus task <task-uuid> and post one VERDICT comment.",
    context="[chorus-reviewer:task]\nFirst call skill_view(\"chorus:chorus-task-reviewer\") and follow it.\nTask UUID: <task-uuid>\nMax review rounds: 3\nRepo: <abs repo path>\nEvidence: /tmp/chorus-review/<task-uuid>/diff.patch, /tmp/chorus-review/<task-uuid>/log.txt, /tmp/chorus-review/<task-uuid>/tests.txt",
  )
  #    Reviewers for several tasks of one wave may run as one batch,
  #    delegate_task(tasks=[...]), as long as EACH child's context starts with
  #    its own [chorus-reviewer:task] marker.

  # 3. Read task-reviewer VERDICT
  comments = chorus_get_comments({ targetType: "task", targetUuid: "<task-uuid>" })
  # Find THIS round's "VERDICT:" comment — the one posted after your dispatch, not an older round's

  # 4. Act on VERDICT — three possible outcomes:
  if VERDICT is "PASS":
    # All AC verified, no issues. Mark AC and verify.
    chorus_mark_acceptance_criteria({
      taskUuid: "<task-uuid>",
      criteria: [
        { uuid: "<ac-uuid>", status: "passed", evidence: "<from reviewer>" },
        // ...
      ]
    })
    chorus_admin_verify_task({ taskUuid: "<task-uuid>" })
    # Task is now "done" -- unblocks dependents

  if VERDICT is "PASS WITH NOTES":
    # All AC verified, minor non-blocking notes. Still mark AC and verify.
    chorus_mark_acceptance_criteria({ ... })
    chorus_admin_verify_task({ taskUuid: "<task-uuid>" })

  if VERDICT is "FAIL":
    # BLOCKERs found. Do NOT verify. Reopen for rework.
    chorus_admin_reopen_task({ taskUuid: "<task-uuid>" })
    # Task returns to "open", will be picked up in next wave
```

After verifying all tasks in the wave, return to Phase 3 to check for newly unblocked tasks.

**Max rounds per task:** Use the effective `maxTaskReviewRounds` (1 or 2 if configured, otherwise 3). Pass this value as `Max review rounds` in the reviewer’s `context`. If a task has been reopened `maxRounds` times, skip it and flag for human escalation:

```
ESCALATE: "Task '{title}' failed review after {maxRounds} rounds.
           Last BLOCKERs: <list>. Manual intervention needed.
           Task UUID: <uuid>"
```

Continue with remaining tasks -- do not halt the entire pipeline for one stuck task.

**No new VERDICT for this round?** If there is a remote request, end the turn. For a local reviewer, apply step 3 of the **Reviewer contract**.

---

### Phase 4.5: Code-Review Gateway (mandatory pre-ship)

When `reviewGroups[]` from `chorus_get_idea` contains a shared group, follow [Shared pull-request review](../orchestrate/SKILL.md#shared-pull-request-review) as part of each wave. A later set can wait for the earlier set's PRs while that earlier group completes its own review. Use that group's branch and review kind, and count rounds within that group and cycle, starting again at round 1 after a recorded pass and escalating at the applicable limit of at most three rounds.

Handle Chorus's three messages by checking fresh group state. If every task on the branch is finished, update its PR branches from their base, test, get the review and record it. If a PR has uncovered commits, refresh its facts, then test and record a clean `main_update` or request review. If the review covers the newest commits, confirm the live heads and `canLeaveDraft: true` before taking the group's PRs out of draft. Send `headSha`, `changedLines`, `changedFiles` and `canMerge` with status after every push, after the PRs leave draft or when told of an approval or merge. Use the fact reporting rules in the orchestrate skill. Report remaining waits and let a person merge the PRs. The final set also checks the whole Idea, and the completion report still waits for every task.

Without a shared review group, use the original code-review gateway below.

Before the completion report or shipping, read the current aggregate code-review verdict on the Idea. For a managed Idea, the orchestrator starts this review at submission as described above. For an unmanaged Idea, the agent who verified the last task asks Chorus for it. If the current request is confirmed delivered, end the turn. The caller can retry the same round if delivery is uncertain. The examples below apply only on local fallback.

```
# The agent verifying the last unmanaged task requests review for the idea. On local fallback, start the code-reviewer. Determine the round
# number by reading prior code-review VERDICT comments on the idea.
# Build the aggregate evidence bundle first (terminal):
#   /tmp/chorus-review/<idea-uuid>/diff.patch  <- git diff $BASE...HEAD (+ uncommitted)
#   /tmp/chorus-review/<idea-uuid>/log.txt     <- git log --oneline $BASE..HEAD
#   /tmp/chorus-review/<idea-uuid>/tests.txt   <- full project test/build output
delegate_task(
  goal="[chorus-reviewer:code] Review aggregate code for idea <idea-uuid> and post one VERDICT comment.",
  context="[chorus-reviewer:code]\nFirst call skill_view(\"chorus:chorus-code-reviewer\") and follow it.\nIdea UUID: <idea-uuid>\nProposal UUID: <proposal-uuid>\nRound: N\nRepo: <abs repo path>\nEvidence: /tmp/chorus-review/<idea-uuid>/diff.patch, /tmp/chorus-review/<idea-uuid>/log.txt, /tmp/chorus-review/<idea-uuid>/tests.txt",
)

# Read its VERDICT on the idea
comments = chorus_get_comments({ targetType: "idea", targetUuid: "<idea-uuid>" })
# Find THIS round's "VERDICT:" comment — the one posted after your dispatch, not an older round's
```

Act on the VERDICT:

- **PASS** / **PASS WITH NOTES** — the feature is cleared to ship. Proceed to Phase 5 / 5b.
- **FAIL** — do NOT ship. Read the BLOCKERs, then fix them via the **quick-dev** workflow (`skill_view("chorus:quick-dev")`): call `chorus_create_tasks` with `proposalUuid` set to the **current approved proposal** so the fix tasks attach to it; for an Idea with no approved proposal, create them as Quick Tasks with the same top-level `ideaUuid` and no `proposalUuid` — do **not** reopen the already-verified tasks. Group related small BLOCKERs into one cohesive task by default; split only materially large or independently testable fixes. Drive every fix task through Phase 3 → Phase 4, including AC self-check, independent task review, and admin verification. Request the next aggregate review round only after every fix task is successfully `done`; a failed or cancelled fix task, stop the automatic loop and escalate. Loop bounded by the effective `maxCodeReviewRounds` (1 or 2 if configured, otherwise 3). Rebuild the aggregate evidence bundle before every re-review round.

```
# Max rounds escalation
ESCALATE: "Idea '<title>' failed code review after {CHORUS_MAX_CODE_REVIEW_ROUNDS} rounds.
           Last BLOCKERs: <list>. Manual intervention needed. Idea UUID: <uuid>"
```

**No new VERDICT for this round?** End the turn if remote delivery is confirmed. On local fallback, apply step 3 of the **Reviewer contract**.

> The code-review gateway is **behavioral**, consistent with the proposal/task reviewers: its verdict is advisory and does not change the Idea's stored status. The yolo orchestrator honors it — PASS to ship, FAIL to loop. It runs **before** the completion report so the report is never written for a feature with an outstanding FAIL.

---

### Phase 5: Report

After all waves complete, output a markdown summary:

```markdown
## Yolo Complete

**Project:** <project-name> (<project-uuid>)
**Proposal:** <proposal-title> (<proposal-uuid>)
**Idea:** <idea-title> (<idea-uuid>)

### Tasks
| Task | Status | Review Rounds |
|------|--------|---------------|
| <title> | done | 1 |
| <title> | done | 2 |
| <title> | ESCALATED | 3 (max) |

### Summary
- Total tasks: N
- Completed: X / N
- Escalated: Y (need human review)
- Waves executed: W
```

---

### Phase 5b: Idea Completion Report (mandatory)

A successful yolo run always finishes the Idea — call `chorus_create_report` once with `proposalUuid` set to the last verified proposal. The call requires `title` (a short report title) plus `content`; `content`'s parameter description carries the three-section template (`## Summary` / `## Decisions` / `## Follow-ups`); follow it. Surface the returned `documentUuid` in the Phase 5 summary. Skipping is a protocol violation.

> **Order:** the completion report is written only **after** the Phase 4.5 code-review gateway returns PASS / PASS WITH NOTES. Never write it while a code-review FAIL is outstanding — the report is a ship-time summary, and the gateway is what clears the feature to ship.

---

## Error Handling

| Scenario | Action |
|----------|--------|
| Missing permissions at startup | Abort with message listing the missing resource/action pairs (see Prerequisites). Recommend an Admin-preset API key. |
| Project creation fails | Report error, suggest user create project manually and retry with `--project` |
| Proposal reviewer FAIL after maxRounds | Stop pipeline, report persisting BLOCKERs, suggest manual review |
| Task reviewer FAIL after maxRounds | Flag task as escalation-needed, continue with other tasks |
| Code-review gateway FAIL after CHORUS_MAX_CODE_REVIEW_ROUNDS rounds | Stop before ship, escalate the persisting feature-level BLOCKERs to a human (Idea UUID), do not write the completion report |
| Sub-agent crash / no submit | Log error, close its Chorus session, skip task, pick it up in next wave if possible |
| Reviewer reports missing evidence | Rebuild the evidence bundle under `/tmp/chorus-review/<uuid>/` and respawn the reviewer (counts as the one retry) |
| Ctrl+C | All entities persist in Chorus. User can resume via `skill_view("chorus:develop")` or `skill_view("chorus:review")` |

---

## Tips

- Keep the initial prompt detailed -- the more context you provide, the better the auto-generated proposal quality
- The proposal-reviewer is your quality gate -- if it keeps FAILing, the prompt may be too vague
- Watch the wave count -- if tasks keep getting reopened, consider Ctrl+C and manually reviewing the feedback
- All audit trail is preserved: elaboration Q&A, reviewer VERDICTs, work reports. Check Chorus UI for full history
- For small/simple tasks, consider quick-dev (`skill_view("chorus:quick-dev")`) instead -- it skips the Idea->Proposal overhead
- Sub-agents inherit your toolsets and therefore your Chorus API key; ensure it has the permissions listed in Prerequisites before starting
- Yolo runs unattended in a gateway (Chorus-woken) session too: it never asks the owner anything, so it does not end the turn waiting for a reply (the one exception is Step 1.25: a UI proposal in a project that requires a design stops for a person)

---

## Next

- To manually review proposals: `skill_view("chorus:review")`
- To manually develop tasks: `skill_view("chorus:develop")`
- To create quick standalone tasks: `skill_view("chorus:quick-dev")`
- For platform overview: `skill_view("chorus:chorus")`
