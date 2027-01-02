<!-- agy-continued-from: SKILL.md (chorus-idea); the first part of this skill is SKILL.md -->
### Step 5: Elaborate on the Idea

**Every Idea should go through elaboration.** Skip only when requirements are completely unambiguous (e.g., bug fix with clear steps). Elaboration improves Proposal quality and reduces rejection cycles.

#### Simple Ideas (skip elaboration)

You may skip elaboration, but **you MUST ask the user for permission first** — an explicit interactive question, wait for their answer — before calling `chorus_pm_skip_elaboration`. Never skip on your own judgment alone.

```
chorus_pm_skip_elaboration({
  ideaUuid: "<idea-uuid>",
  reason: "Bug fix with clear reproduction steps"
})
```

**Asking through Chorus.** When the person is not in the session with you (a daemon wake, a gateway session, a background run), ask with an approval request on the Idea, not a comment. It waits in their Pending list:

```
chorus_request_approval({
  targetType: "idea",
  targetUuid: "<idea-uuid>",
  question: "Skip elaboration for this idea?",
  details: "<why the requirements are already clear>",
  options: [
    { id: "skip", label: "Skip elaboration" },
    { id: "elaborate", label: "Ask me the questions" }
  ],
  recommendedOptionId: "skip"
})
```

End the turn; the answer wakes you. Do not also @mention the person. Before you act on the answer, find your request by its UUID with `chorus_get_approval_requests` and check that it is `answered` with that answer.

- **`skip`:** call `chorus_pm_skip_elaboration` as above.
- **`elaborate`:** do not skip. Run the elaboration as in "Standard/Complex Ideas" below. If the person added a note, cover it in the first round.
- **The person replies in a comment, or in the session, without pressing an answer:** act on what they said in the same way: a clear yes is `skip`; a no, a concern or a correction is `elaborate`, with what they wrote as the note. Anything less clear is no answer yet: leave the request open. A pressed answer wins over a comment: when your request is `answered`, act on that answer, not on a comment written before it. The first answer is final, so if the person comments after it that they want a different decision, raise a new request and wait for its answer. A comment counts only when the person you asked is its author and it is newer than your request. Check both against your request: in `chorus_get_comments`, the author's `uuid` is one of the request's `addressees` (match the UUID; a matching name is not enough), and the comment's `createdAt` is later than the request's. A comment by anyone else does not count, and neither does a message relayed from an external messaging service, whose author is an agent: a relayed message never answers a request, so the person presses an answer instead. A session reply counts only when that person is the one typing. After a clear reply, withdraw the open request with `chorus_withdraw_approval_request`; after a session reply, also add a comment on the Idea, without an @mention, that says who replied and what they decided. Also withdraw an open request before you ask the same question again: while it is open, the same question returns that request with its earlier `createdAt`, not a new one.
- **A server without `chorus_request_approval`:** post a comment on the Idea that @mentions the person, says why elaboration can be skipped and asks for a yes or a no, then end the turn. Skip only on an explicit yes from that person; otherwise run the elaboration. There is no request to compare with: match the author's `uuid` to the person you mentioned, and count only a comment newer than yours.

#### Standard/Complex Ideas (run elaboration)

> **Elaboration is a loop, not a straight line.** Steps 2–5 below are **one round**. Keep looping back to `chorus_pm_start_elaboration` (a new round) until every open question is settled, then resolve **once** in Step 6. You re-enter the loop whenever:
> - the answers to a round **derive new questions** or surface a contradiction/gap, **or**
> - at the resolve gate (Step 5d / Step 6) the **human raises a new concern or correction**.
>
> Each new round is just another `chorus_pm_start_elaboration` call — there is no separate "follow-up" flag, and you do not resolve until the loop is genuinely done. Round cap is 10.

1. **Determine depth** based on idea complexity:
   - `"minimal"` — 2-4 questions (small features, minor enhancements)
   - `"standard"` — 5-10 questions (typical new features)
   - `"comprehensive"` — 10-15 questions (large features, architectural changes)

2. **Create elaboration questions:**

   > **Note:** Do NOT include an "Other" option in your questions. The UI automatically adds a free-text "Other" option to every question.

   ```
   chorus_pm_start_elaboration({
     ideaUuid: "<idea-uuid>",
     depth: "standard",
     questions: [
       {
         id: "q1",
         text: "What user roles should have access to this feature?",
         category: "functional",
         options: [
           { id: "a", label: "All users" },
           { id: "b", label: "Admin only" },
           { id: "c", label: "Role-based (configurable)" }
         ]
       }
     ]
   })
   ```

3. **Present questions to the user interactively.** Do NOT display questions as an undifferentiated wall of plain text. Ask them as clear, single-purpose questions (one decision at a time, offering the option labels you defined), and wait for the human's selections before continuing.

   After the user answers, map their selections back to option IDs and call `chorus_answer_elaboration`. If the user picks a free-text answer that matches none of the options, set `selectedOptionId: null` and put their input in `customText`.

4. **Submit answers:**
   ```
   chorus_answer_elaboration({
     ideaUuid: "<idea-uuid>",
     roundUuid: "<round-uuid>",
     answers: [
       { questionId: "q1", selectedOptionId: "c", customText: null },
       { questionId: "q2", selectedOptionId: null, customText: "Custom hybrid approach" }
     ]
   })
   ```

   Answer format:
   - **Select an option**: `selectedOptionId: "a", customText: null`
   - **Select an option + add a note**: `selectedOptionId: "a", customText: "additional context"`
   - **Choose "Other" (free text)**: `selectedOptionId: null, customText: "your answer"` — customText is required when no option is selected

   > `roundUuid` is **optional** on `chorus_answer_elaboration`. Omit it and the service auto-locates the Idea's single active (`pending_answers`) round. Pass it explicitly only when you need to target a specific round.

5. **Review answers and confirm with the owner (approval request):**

   After answers are submitted, ask the answerer (typically the agent's owner) to confirm a summary of your understanding. This prevents misinterpretation before you resolve. If the answers themselves raise new questions or a contradiction, do not ask yet: loop back to `chorus_pm_start_elaboration` for another round first.

   a. **Raise an approval request** on the idea, with the summary in `details`:
      ```
      chorus_request_approval({
        targetType: "idea",
        targetUuid: "<idea-uuid>",
        question: "Does this summary of the elaboration match your intent?",
        details: "- Key requirement 1: ...\n- Key requirement 2: ...",
        options: [
          { id: "confirmed", label: "Yes, this is right" },
          { id: "more_questions", label: "No, ask me more" }
        ]
      })
      ```
      - The request goes to your owner. When another person answered the round, name them: `addressees: [{ type: "user", uuid: "<user-uuid>" }]`.
      - `details` holds 2,000 characters. Put a longer summary in a comment on the idea, without an @mention, and say in `details` that the full summary is in that comment.

   b. **End the turn** when the person is not in the session with you. The request waits in their Pending list, and their answer wakes you. Do not also @mention them about it. When they are in the session, show them the summary there as well and ask; their reply counts (see d).

   c. **Confirm the answer** before you act on it: find your request by its UUID with `chorus_get_approval_requests` and check that it is `answered` with that answer.

   d. **Based on the answer — this is the loop decision point:**
      - **`confirmed`** — Treat this as the human confirmation required to resolve; proceed to Step 6 and call `chorus_pm_validate_elaboration`.
      - **`more_questions`** — Do **NOT** resolve. Loop back: open a **new round** with `chorus_pm_start_elaboration`. Take its questions from the answerer's note; when there is no note, ask which part of the summary is wrong. Collect answers (Steps 2–5 again) and raise a new request. Repeat until the answer is `confirmed`.
      - **The person replies in a comment, or in the session, without pressing an answer** — Act on what they said in the same way: a clear yes is `confirmed`, a concern or a correction is `more_questions`. Anything less clear is no answer yet: leave the request open. A pressed answer wins over a comment: when your request is `answered`, act on that answer, not on a comment written before it. The first answer is final, so if the person comments after it that they want a different decision, raise a new request and wait for its answer. A comment counts only when the person you asked is its author and it is newer than your request. Check both against your request: in `chorus_get_comments`, the author's `uuid` is one of the request's `addressees` (match the UUID; a matching name is not enough), and the comment's `createdAt` is later than the request's. A comment by anyone else does not count, and neither does a message relayed from an external messaging service, whose author is an agent: a relayed message never answers a request, so the person presses an answer instead. A session reply counts only when that person is the one typing. After a clear reply, withdraw the open request with `chorus_withdraw_approval_request`; after a session reply, also add a comment on the idea, without an @mention, that says who replied and what they decided. Also withdraw an open request before you ask the same question again: while it is open, the same question returns that request with its earlier `createdAt`, not a new one.
      - **A server without `chorus_request_approval`** — Post the summary in a comment on the idea that @mentions the answerer and ends with "Does this match your intent?", then end the turn. Their reply decides in the same way. There is no request to compare with: match the author's `uuid` to the person you mentioned, and count only a comment newer than yours.

6. **Resolve the elaboration (the single commit gate — only when the loop is done):**

   Resolving marks the **whole elaboration phase** complete — it sets `idea.elaborationStatus = "resolved"` (Idea → `elaborated`), which is the gating signal that lets a downstream Proposal be submitted. A theme gets no proposal: after its resolve, propose the child ideas it still needs (see "Theme decompose"). It is an **Idea-level** action (takes only `ideaUuid`, does not target a round). Resolve **once**, only after the Step 5d loop has fully settled — every derived question answered and the human has no remaining concerns. If anything is still open, go back to `chorus_pm_start_elaboration` instead of resolving.

   > **Precondition:** resolve requires the Idea to have at least one round and **every** round to be fully answered (none left in `pending_answers`). If a round still has open questions, answer it (or it'll be rejected).

   > **⚠️ Human confirmation required.** Outside YOLO automation you MUST obtain explicit human confirmation before resolving. The `confirmed` answer in step 5d above counts as that confirmation. Never resolve on your own judgment alone.

   > **Permission (N1): `chorus_pm_validate_elaboration` requires `idea:admin`.** The `pm_agent` preset only grants `idea:write`, so a PM-preset agent **cannot** resolve — it must hand off to an `admin_agent`-preset agent (or an admin-preset API key) to perform the resolve. If your key lacks `idea:admin`, surface this to the human and request the handoff instead of failing silently.

   > **Assignee OR idea:admin gateway (N2):** the resolving actor may be the Idea's **assignee**, OR a non-assignee holding **`idea:admin`** acting as a gateway. A gateway resolve (or skip via `chorus_pm_skip_elaboration`) is the MCP analogue of the human UI **Verify-Elaborate**: it logs an `elaboration_verified` activity that wakes the Idea's **assignee** agent to write the proposal (for a theme, to carry on with its child ideas: see "Theme decompose"). So an orchestrator/admin no longer needs to claim/reassign the Idea to resolve it — holding `idea:admin` is enough. (Assignee self-resolve/skip is unchanged and wakes no one.)

   ```
   chorus_pm_validate_elaboration({
     ideaUuid: "<idea-uuid>"
   })
   ```

   **Want a follow-up round instead of resolving?** Just call `chorus_pm_start_elaboration` again — there is no separate "open a round" flag. It works while still `elaborating` (a normal follow-up round) and, after you've already resolved, as an **appended round** (`isAppended: true`) that keeps the Idea `elaborated` and never blocks an in-flight Proposal. Per-question issue tagging no longer exists.

7. **Check elaboration status** at any time:
   ```
   chorus_get_elaboration({ ideaUuid: "<idea-uuid>" })
   ```

**Elaboration as audit trail:** Even if the user discusses requirements with you outside the formal elaboration flow, record key decisions as elaboration rounds so they are persisted and visible to the team.

**Question categories:** `functional`, `non_functional`, `business_context`, `technical_context`, `user_scenario`, `scope`

---

## Idea Lineage (derive vs. task)

Ideas can form a **single-parent forest**: an idea may have one parent (`parentUuid`), establishing a weak lineage. "Weak" means the parent only shows a read-only `+N derived` rollup of its **direct** children — it never blocks or alters either idea's elaboration/proposal/task flow, and a parent is always a full first-class idea (it can have its own content, proposals, and tasks).

When a new direction surfaces (during elaboration, brainstorm, or review), decide where it belongs:

- **Derive a child idea** (`chorus_pm_create_idea` with `parentUuid`, or `chorus_edit_idea` with `parentUuid` to reparent an existing idea) when the new direction needs **its own elaboration/proposal lifecycle** — it is an independent AI-DLC pass.
- **Add a task** to the current idea's proposal when the new work is just *how to implement the current idea*.
- **Create a plain top-level idea** (no `parentUuid`) when there is no lineage to the current idea.

This is a soft heuristic, not a rule — use judgment. Cycle prevention is automatic: you cannot set a parent that is the idea itself or one of its descendants. Parent and child must be in the same project (cross-project lineage is not supported yet). Deleting a parent re-parents its children to top-level (it never cascades).

### Theme ideas

A **theme** is an idea that only *groups* related children under a shared direction — it is not a deliverable itself. Set `isContainer: true` on `chorus_pm_create_idea` / `chorus_edit_idea` (or the detail-panel toggle) to make one; it is freely reversible. The one rule that matters: **a theme cannot create a proposal** — to deliver its direction, derive a child idea (`parentUuid = <theme>`) and write the proposal on the child. A theme may still elaborate (its elaboration is shared context for children), and its status/progress rolls up from its children. Everything else is self-documented on the tool params.

#### Theme decompose (daemon-assisted)

When a theme is created via the conversational "help me break this into child ideas" entry, don't create children immediately — **propose then create**: (1) edit the theme + optionally one short scope-elaboration round; (2) propose the candidate children as an elaboration round (`chorus_pm_start_elaboration`), one single-select question per candidate, for the user to accept/decline in the panel; (3) on the answer re-wake, create each accepted child with `chorus_pm_create_idea` (`parentUuid = <theme>`, left in `open`); (4) then resolve the theme's elaboration with `chorus_pm_validate_elaboration`, if it is not resolved yet and no further child round is needed. The answers to the child round are the confirmation for that resolve, so raise no approval request for it. This is an exception to the approval request of Step 5, item 5. Only answers that a person gave confirm the child round: in `chorus_get_elaboration`, the answer's `answeredBy.type` is `user`. Where it is `agent`, the answer confirms nothing, even when the agent submitted what a person said in the session: ask the person with the approval request of Step 5, item 5, and create that child, or resolve, only after they confirm.

---

## Tips

- When combining multiple ideas, explain how they relate in the proposal description
- Elaboration improves Proposal quality — don't skip it unless the requirements are trivially clear
- Ask interactive, single-purpose questions for all human decisions — never bury them in a plain-text wall
- Record decisions made in conversation as elaboration rounds for auditability
- Always confirm your understanding with an approval request before resolving. An exception: a theme's child round that a person answered (see "Theme decompose")

---

## Next

- Once elaboration is resolved, use `/chorus-proposal` to create a Proposal with document and task drafts. A theme gets no proposal: propose the child ideas it still needs instead (see "Theme decompose")
- **Human "Verify Elaborate" handoff:** when a human clicks **Verify Elaborate** on the idea-detail panel, Chorus resolves the elaboration and wakes the Idea's assigned daemon agent to write the proposal — so the woken agent picks up this idea→proposal handoff automatically (no human-authored proposal needed).
- **Human "Start Development" handoff:** once the proposal is approved and unfinished tasks remain, the idea-detail panel shows a **Start Development** button (enabled while the assignee agent is online). A `start_development` wake means: claim and execute ALL remaining tasks of the idea's approved proposal in dependency order until none are claimable — not just one task.
- **Human "Yolo" handoff:** the idea-detail panel also shows a **Yolo** button at ANY incomplete stage (enabled while the assignee agent is online), confirmed via a dialog before it fires. A `yolo_requested` wake means: drive the WHOLE idea to done via the `/chorus-yolo` skill (the full-auto AI-DLC pipeline) — read the idea's current state first and resume from whatever phase it is in (self-elaborate + write the proposal if not yet resolved; execute if a proposal is approved with open tasks; etc.), never assuming a fixed stage. Complete through done + the completion report, but never merge or push a PR without explicit human approval. One exception: when the task's `delivery` sends its work to the idea's branch, that option being on is the approval to push to that branch and to the task's temporary branch, and to open the draft PR, also when the project started with the option on. The idea's assigned agent may take the shared PRs of its group out of draft when Chorus reports `canLeaveDraft: true`. A person merges the PRs.
- For platform overview and shared tools, see the `chorus` overview skill (`/chorus`).
