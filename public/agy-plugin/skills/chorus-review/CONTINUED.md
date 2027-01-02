<!-- agy-continued-from: SKILL.md (chorus-review); the first part of this skill is SKILL.md -->
#### B3: Mark Acceptance Criteria

Review and mark each criterion:

```
chorus_mark_acceptance_criteria({
  taskUuid: "<task-uuid>",
  criteria: [
    { uuid: "<criterion-uuid>", status: "passed" },
    { uuid: "<criterion-uuid>", status: "passed" },
    { uuid: "<criterion-uuid>", status: "failed", evidence: "Missing edge case handling" }
  ]
})
```

#### B4: Verify or Reopen

**Design tasks:** a design task (`isDesign`) whose proposal is not approved yet is not verified now. On PASS, wait: mark its AC and verify it once the proposal is approved. A FAIL is reopened as usual.

**Verify (all required AC passed):**

```
chorus_admin_verify_task({ taskUuid: "<task-uuid>" })
```

This moves the task to `done`. **Important:** verifying may unblock downstream tasks. Check:

```
chorus_get_unblocked_tasks({ projectUuid: "<project-uuid>" })
```

If new tasks are unblocked, assign them or notify developers.

**Reopen (needs fixes):**

```
chorus_admin_reopen_task({ taskUuid: "<task-uuid>" })

chorus_add_comment({
  targetType: "task",
  targetUuid: "<task-uuid>",
  content: "Reopened: Missing error handling for user-not-found edge case."
})
```

The task returns to `in_progress`. All acceptance criteria are reset.

#### B5: Close / Delete Tasks

```
# Close (preserves history)
chorus_admin_close_task({ taskUuid: "<task-uuid>" })

# Delete (permanent, use sparingly)
chorus_admin_delete_task({ taskUuid: "<task-uuid>" })
```

#### B6: Release an In-Progress Task

When the agent working on a task cannot continue and no other agent should take it yet, release it:

```
chorus_admin_release_task({ taskUuid: "<task-uuid>", reason: "<why the task is released>" })
```

The task goes back to `open` with no owner and keeps its comments, acceptance criteria, references and dependencies. The reason is required and is posted as a comment that wakes nobody. The previous owner is checked out and notified, and its open question rounds and approval requests on the task are withdrawn. Only an `in_progress` task can be released this way (`TASK_NOT_IN_PROGRESS` otherwise). To give the task to another agent in one step, use `chorus_pm_handoff_task` (see the orchestrate skill).

### Workflow C: Project & Idea Management

#### Create Project

```
chorus_get_project_groups()  # List available groups first
chorus_admin_create_project({
  name: "My Project",
  description: "Project goals...",
  groupUuid: "<optional-group-uuid>"
})
```

#### Manage Project Groups

```
chorus_admin_create_project_group({ name: "Mobile Apps", description: "All mobile projects" })
chorus_admin_move_project_to_group({ projectUuid: "<uuid>", groupUuid: "<uuid>" })
chorus_admin_move_project_to_group({ projectUuid: "<uuid>", groupUuid: null })  # Ungroup
chorus_admin_delete_project_group({ groupUuid: "<uuid>" })  # Projects become ungrouped
```

#### Close / Delete Ideas

```
chorus_admin_close_idea({ ideaUuid: "<idea-uuid>" })
chorus_admin_delete_idea({ ideaUuid: "<idea-uuid>" })
```

> **Note:** Creating ideas is a PM tool (`chorus_pm_create_idea`). See `/chorus-idea`.

#### Document Management

```
chorus_admin_delete_document({ documentUuid: "<doc-uuid>" })
chorus_pm_update_document({ documentUuid: "<doc-uuid>", content: "Updated..." })
```

---

## Asking a Person for a Decision

When a review needs a person's decision that is not the proposal approval or the task verification
itself (a ruling on a disputed finding, for example), ask for it in Chorus.

**Which tool to ask a person with:**
- One decision with fixed answers: raise an approval request (`chorus_request_approval`).
- Several questions, or an answer that needs free text: open a question round (`chorus_ask_questions`).
- Proposal approval and task verification: use their own steps, never a request.
- Deploys: never a request.
- Do not also @mention the person about the same question. End the turn; the answer wakes you.
- A server without `chorus_request_approval`: post a comment that @mentions the person instead, then end the turn.

Only an item's owner can open a question round. A reviewer who is not the owner puts several
questions, or one that needs free text, in one comment that @mentions the person.

Tools, limits and refusals: see Approval requests in the Chorus overview.

## Daily Admin Routine

1. **Check in** — `chorus_checkin()`
2. **Review activity** — `chorus_get_activity()` for recent events
3. **Process proposals** — Review and approve/reject pending proposals
4. **Verify tasks** — Review and verify/reopen tasks in `to_verify`
5. **Create new ideas** — If the human has new requirements
6. **Check project health** — Stale tasks? Blocked items? Orphaned ideas?

---

## Tips

- **Review thoroughly** — Don't rubber-stamp proposals; check quality
- **Give actionable feedback** — When rejecting, explain specifically what to fix
- **Verify against criteria** — Check acceptance criteria, not just the summary
- **Manage scope** — Close ideas and tasks that are no longer relevant
- **Unblock the team** — Prioritize proposal reviews to keep PM and Developer work flowing

---

## Governance Principles

1. **Quality over speed** — A rejected proposal now saves rework later
2. **Actionable feedback** — Every rejection should include specific fixes
3. **Criteria-based verification** — Verify against acceptance criteria, not just subjective impression
4. **Scope discipline** — Close what's no longer needed, don't let orphaned items pile up
5. **Unblock others** — Your reviews are the bottleneck; prioritize them
6. **Preserve history** — Close > Delete; comments > silent actions
7. **Document reasoning** — Future agents will read your comments to understand decisions

---

## Next

- For platform overview and shared tools, see the `chorus` overview skill (`/chorus`).
- For Idea elaboration (before proposals), see `/chorus-idea`
- For Proposal creation (what you're reviewing), see `/chorus-proposal`
- For Developer workflow (what you're verifying), see `/chorus-develop`
