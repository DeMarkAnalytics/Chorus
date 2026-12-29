# team-review-routing Specification

## Purpose
TBD - created by archiving change team-review-agent-routing. Update Purpose after archive.

## Requirements

### Requirement: Review-role recommendation

`chorus_recommend_team_agent` SHALL accept `role: "review"` with an optional review target:
- `taskUuid` targets a task;
- `proposalUuid` targets a proposal;
- neither targets the Idea-level whole-change review;
- supplying both SHALL be rejected with a 400 error.

A `proposalUuid` whose proposal does not list the Idea as a source SHALL be rejected with a 403 error. A `taskUuid` that does not belong to the Idea SHALL be rejected with a 403 error.

For an active Team-managed Idea, the recommendation SHALL use the candidates of the requirement "Chorus picks the reviewer", with the managing Team and the calling agent as the caller. Among them it SHALL prefer the reviewer of the previous round (re-review affinity), then the minimum `activeCount`. Re-review affinity SHALL also select the orchestrator when it is the reviewer of the previous round, even if it is not a candidate. A tie at minimum load SHALL return `lead_decision` with the tied candidates.

The recommendation SHALL exclude every author of the target and the calling agent. So the task developer, the proposal author and an orchestrator that asks for itself are never recommended from the roster.

Unmanaged and paused Ideas SHALL return `manual` and `paused` respectively, exactly as for the other roles.

#### Scenario: Single online reviewer is recommended
- **WHEN** the orchestrator calls `chorus_recommend_team_agent({ideaUuid, role: "review", taskUuid})` and exactly one eligible review member is online with the lowest load
- **THEN** the result is `decision: "recommended"` with that member's `agentUuid`

#### Scenario: The developer is a review member
- **WHEN** the review role has two online members, one of them the task's developer, and the orchestrator requests a recommendation for that task
- **THEN** the result recommends the other member, whatever the load of the developer

#### Scenario: Re-review goes to the previous reviewer
- **WHEN** a task was reopened after reviewer R posted `VERDICT: FAIL`, the task is resubmitted, and R is still a candidate
- **THEN** the review recommendation is R with `reason: "rereview_affinity"`, even if another review member has a lower load

#### Scenario: Both targets supplied
- **WHEN** the call passes both `taskUuid` and `proposalUuid`
- **THEN** it fails with a 400 error and recommends nobody

#### Scenario: Proposal from another Idea
- **WHEN** `proposalUuid` names a proposal whose source Ideas do not include `ideaUuid`
- **THEN** it fails with a 403 error

### Requirement: Review never stalls for lack of a reviewer

When the review role of an active Team-managed Idea has no candidate, `chorus_recommend_team_agent` with `role: "review"` SHALL return `decision: "recommended"` with `agentUuid` set to the Idea's orchestrator and `reason: "review_orchestrator_subagent_fallback"`. This covers a role that is empty, has only ineligible members, has only offline members, has only authors of the target or the caller, or has only members at their plan-limit stop. The fallback SHALL stay when the orchestrator is itself an author: it means "run your own reviewer sub-agent", not "this agent is the reviewer". The Team review protocol SHALL instruct an orchestrator receiving itself as the reviewer to run the matching reviewer sub-agent in the same turn rather than waiting.

#### Scenario: Empty review role
- **WHEN** the project Team has no review members and the orchestrator requests a review recommendation
- **THEN** the result recommends the orchestrator with `reason: "review_orchestrator_subagent_fallback"` and never `manual`

#### Scenario: All reviewers offline
- **WHEN** every eligible review member is offline
- **THEN** the result recommends the orchestrator with `reason: "review_orchestrator_subagent_fallback"`

#### Scenario: The orchestrator did the work
- **WHEN** the orchestrator is the task's developer and the only review member
- **THEN** the result recommends the orchestrator with `reason: "review_orchestrator_subagent_fallback"` and `candidates: []`

### Requirement: Chorus picks the reviewer

`chorus_request_review` SHALL accept a call without `reviewerUuid`. Chorus then picks the reviewer and answers with one of:
- `{ decision: "requested", reviewRequestUuid, commentUuid, targetType, targetUuid, reviewerUuid, round, sessionId, turnUuid }`: the request comment is posted and only that reviewer is woken;
- `{ decision: "self_review", reason }`: nobody else can review now, and the agent that asked starts its own reviewer sub-agent.

A call with `reviewerUuid` SHALL answer with the first form or an error.

**Team.** The Team that applies to a target is the Team that manages its Idea. For an Idea that no Team manages, it is the Team that the owner of the author has in the project: the owner of the task's or Idea's assignee, or of the proposal's creator. The review warnings use the same Team.

**Candidates.** The candidates SHALL be the eligible members of the review role of that Team who can reach the project of the target, without the authors of the target and the caller, without offline agents, and without agents whose plan-limit state is `stop`. The authors are those the review verdict records use: the task's assignee and its earlier assignees, the proposal's creator, and for an Idea the authors of its tasks.

**Reasons.** `reason` SHALL be that of the first step that leaves nobody: `no_idea` (the target belongs to no Idea), `no_reviewer` (no Team applies, or its review role has no eligible member with access), `only_author`, `offline`, `plan_limit`. `not_delivered` means that the picked reviewer could not be woken. The answer SHALL name no Team member other than the picked reviewer.

**Order.** Among the candidates Chorus SHALL pick the reviewer of the previous round, then the lowest `activeCount`, then the reviewer whose last delivered request is oldest (a reviewer never asked comes first), then the lowest UUID. It SHALL never return a tie. The reviewer of the previous round is the reviewer of the target's last delivered review request. Without a request it is the agent that posted the target's last recorded verdict. A request counts as delivered here once its reviewer has a wake turn; a request that a call stored and never sent does not count.

**Recipients.** The request names who receives the result, as for a call with `reviewerUuid`: a PASS goes to the agent the Idea is assigned to, and a FAIL on a task to its developer. When Chorus picks the reviewer and the Idea or the task has no agent assignee, the caller SHALL receive that result. A call with `reviewerUuid` SHALL still be refused then.

**Asking again.** An open request is one that was delivered, was not replaced, and has no verdict that answers it. A call for the same target, round and version as an open request SHALL return that request, and post nothing, while its reviewer is still a candidate. For a call with `reviewerUuid` this applies when the open request went to that reviewer and the reviewer is online. In both forms this applies only while the review has not stopped. Otherwise the open requests of the target SHALL be ended and Chorus picks again, or sends the request to the named reviewer, with the round of the call. A review has stopped when the reviewer's turn is over (ended, interrupted or merged into another turn), no later turn of its review session is waiting or running, and the reviewer has no running or queued run for that session on a live connection. From OpenClaw and Hermes, which report runs without their session, a run on the same target counts too. From OpenClaw a run on the direct Idea of the review session counts as well, because it reports a wake that it got by its turn as a run on the Idea. From any other client, a run without a session is not the review and SHALL NOT hold it back. This covers a resumed run, which has no turn of its own for most clients. For a merged turn an earlier turn counts too, because it can be the one that was joined. A turn that is not found counts as not over. A stopped review SHALL start again only when somebody asks again. A request that was sent is ended by marking it `replaced`; one that never got a wake turn is ended as the paragraph "Two calls at the same moment" says. A verdict for a replaced request SHALL still count for the version that request asked for. A whole-Idea target has no version, so for it the round alone decides whether the work is the same. The caller is never a candidate: when the reviewer of the open request itself calls without `reviewerUuid`, that request is ended, and Chorus picks another reviewer or answers `self_review`.

**Two calls at the same moment.** A request SHALL be stored in the transaction that stores its comment, under the lock of the target's row. A call that finds a request it did not see before SHALL post nothing and decide again. So two calls at the same moment create one request and one comment. A call that sees a request whose wake is still being sent SHALL wait for the outcome, at most 10 seconds from when that request was stored. A request that has no wake turn after that time was never sent: it SHALL NOT be returned. The next call that ends the open requests SHALL mark it `delivered: false`, so no verdict can answer it. A wake that still arrives for it SHALL be refused, and the call that sent it SHALL decide again. A call SHALL also decide again when a request it saw without a wake turn has got one since.

**Failed wake.** When the reviewer's wake is not queued, the stored request SHALL get `delivered: false`. Such a request is never open and cannot be answered. Without `reviewerUuid` the answer is `self_review` with `not_delivered`. With `reviewerUuid` it is an error, as before. A request whose reviewer has a queued wake turn SHALL stay delivered when a later step of the call fails: the call returns the error, and asking again returns that request unless its review has stopped.

**Round limit.** A round above 3 SHALL be refused in both forms, with a message that says to stop the review loop and ask a person. It SHALL never answer `self_review`.

**Named reviewer.** A call with `reviewerUuid` SHALL be refused when that agent is an author of the target.

#### Scenario: A reviewer is picked
- **WHEN** an agent calls `chorus_request_review({targetType: "task", targetUuid, round: 1})` and the Team's review role has the task's developer, the caller, an offline member, a member at its plan-limit stop and one other online member
- **THEN** the answer is `decision: "requested"` with that other member as `reviewerUuid`, and only that member is woken

#### Scenario: Second round goes to the same reviewer
- **WHEN** reviewer R reviewed round 1 of a task, and round 2 is asked for while R is a candidate and another candidate has a lower load
- **THEN** R is picked

#### Scenario: Equal load
- **WHEN** two candidates have the same load and neither reviewed the target before
- **THEN** the one whose last delivered request is older is picked, and with no difference the one with the lower UUID

#### Scenario: An Idea that no Team manages
- **WHEN** no Team manages the Idea of a task, and the owner of the task's developer has a Team in the project with an online reviewer who is not an author
- **THEN** that reviewer is picked

#### Scenario: No Team at all
- **WHEN** no Team manages the Idea and the owner of the author has no Team in the project
- **THEN** the answer is `decision: "self_review"` with `reason: "no_reviewer"`, and no comment is posted

#### Scenario: Task without an Idea
- **WHEN** the call targets a task that belongs to no Idea
- **THEN** the answer is `decision: "self_review"` with `reason: "no_idea"`

#### Scenario: The wake fails
- **WHEN** Chorus picked a reviewer and posted the request, and no review turn could be queued
- **THEN** the answer is `decision: "self_review"` with `reason: "not_delivered"`, the `review_requested` activity has `delivered: false`, and a verdict that names its ID is refused

#### Scenario: Nobody is assigned
- **WHEN** Chorus picks the reviewer for a task whose Idea has no agent assignee
- **THEN** the request names the caller as the recipient of the result

#### Scenario: Asking twice
- **WHEN** the same call is made again while the reviewer of the open request is still a candidate, its turn is waiting or running, and the task was not submitted again
- **THEN** the answer repeats the open request, and no second comment, activity or wake is created

#### Scenario: The reviewer went offline
- **WHEN** the call is made again after the reviewer of the open request went offline
- **THEN** the open request is marked `replaced` and another candidate is picked, or the answer is `self_review` with `offline` when there is none

#### Scenario: The review stopped without a verdict
- **WHEN** the review of the open request has stopped without a verdict, for example because its turn was interrupted or ended, and the call is made again for the same round
- **THEN** the open request is marked `replaced`, and a reviewer is woken with a new request for the same round, or the answer is `self_review` with the reason

#### Scenario: The stopped review was resumed
- **WHEN** a person resumed the interrupted run of the reviewer, and the call is made again while that run is active
- **THEN** the answer repeats the open request, and nobody is woken

#### Scenario: Two calls at once
- **WHEN** two agents call `chorus_request_review` for the same task and round at the same moment
- **THEN** one `review_requested` activity and one request comment exist, and both calls return that request

#### Scenario: A request that was never sent
- **WHEN** a request has had no wake turn for more than 10 seconds, and an agent asks for a review of the same target
- **THEN** that request gets `delivered: false`, a verdict that names it is refused, it does not make its reviewer the reviewer of the previous round, and a new request is posted

#### Scenario: A wake that arrives late
- **WHEN** the wake of a request runs after a later call has ended that request
- **THEN** no turn is stored on it, its reviewer is not woken, and the call that sent it decides again

#### Scenario: The same reviewer is asked for two versions
- **WHEN** reviewer R is asked for version 1 of a task, the task is submitted again, R is asked for version 2, and R then posts a PASS for version 1, with or without the ID of the first request
- **THEN** the PASS is recorded for version 1, the task has no current PASS, and the second request stays open

#### Scenario: Round 4
- **WHEN** a call passes `round: 4`, with or without `reviewerUuid`
- **THEN** it fails with a message that says to ask a person, and nothing is posted

#### Scenario: The named reviewer is an author
- **WHEN** a call names the task's developer, or an agent that had the task before, as `reviewerUuid`
- **THEN** it fails and nothing is posted

### Requirement: Review handoff wording

The Team handoff notification sent to the orchestrator SHALL name the review step:
- On a proposal submission it SHALL instruct the orchestrator to ask for the proposal review with `chorus_request_review`, `targetType: "proposal"` and no `reviewerUuid`.
- On a task submission for verification it SHALL instruct the orchestrator to ask for the task review with `chorus_request_review`, `targetType: "task"` and no `reviewerUuid`, and to verify only after a PASS verdict.
- When the submitted task is the last task of the Idea that is not in `to_verify`, `done` or `closed`, the notification SHALL additionally instruct the orchestrator to start the whole-Idea code review with `chorus_request_review`, `targetType: "idea"` and no `reviewerUuid`. The Idea's tasks are the tasks of every proposal sourced from the Idea.
- For both task and proposal it SHALL say what to do with the answer: end the turn on `requested`, run the reviewer sub-agent on `self_review`.

On a Team-managed Idea the notification SHALL go to the orchestrator only. So exactly one agent asks for each review, and a developer or product delegate only submits.

When the orchestrator itself submits a proposal or task, no handoff is sent. The Team review protocol SHALL instruct the orchestrator to ask for the review in the same turn, including the last-task check.

The notification SHALL keep using the existing `mentioned` action. No new turn trigger SHALL be introduced.

#### Scenario: Last task submitted
- **WHEN** a Team-managed Idea's proposal has three tasks, two already `done`, and the third moves to `to_verify`
- **THEN** the orchestrator's handoff message instructs it both to ask for the task review and to start the whole-Idea code review, each with `chorus_request_review` and no `reviewerUuid`

#### Scenario: Not the last task
- **WHEN** a task moves to `to_verify` while another task of the same proposal is still `in_progress`
- **THEN** the handoff message instructs only the task review and does not mention the whole-Idea code review

#### Scenario: Orchestrator submits its own proposal
- **WHEN** the orchestrator submits a proposal it authored itself
- **THEN** no handoff notification is sent, and the orchestrator asks for the review with `chorus_request_review` in the same turn

#### Scenario: Unmanaged Idea unchanged
- **WHEN** a task of an Idea without an active Team moves to `to_verify`
- **THEN** no Team handoff notification is created, exactly as before this change

### Requirement: VERDICT routing and reviewer duty

Every host's skill documentation and reviewer definitions SHALL define the Team review protocol.

**Reviewer duty.** A Team reviewer woken for a review SHALL only read and post exactly one `VERDICT:` comment per round, listing all findings with stable IDs. It SHALL NOT reject, reopen, approve, verify or create tasks.

**VERDICT @mention target.** The VERDICT SHALL contain exactly one @mention of the actor that must act next:
- for a proposal review with PASS or PASS WITH NOTES, the orchestrator;
- for a proposal review with FAIL, the Idea's product delegate, or the orchestrator if no product agent was delegated;
- for a task review with PASS or PASS WITH NOTES, the orchestrator;
- for a task review with FAIL, the task's developer;
- for the whole-Idea review, the orchestrator.

**No acknowledgement mentions.** VERDICTs, handoff receipts and acknowledgements SHALL NOT @mention anyone who is not required to act. The mention wake prompt of every daemon client SHALL tell the woken agent to @mention the sender only when the sender must act on its result.

#### Scenario: Task FAIL goes to the developer
- **WHEN** a Team reviewer posts `VERDICT: FAIL` on a task developed by agent D
- **THEN** the VERDICT @mentions only D, and D fixes and resubmits without posting an acknowledgement mention

#### Scenario: Wake prompt does not demand an acknowledgement
- **WHEN** an agent is woken by an @mention and its work needs nothing further from the sender
- **THEN** the wake prompt does not instruct it to @mention the sender, and it posts no acknowledgement-only mention

#### Scenario: Task PASS goes to the orchestrator
- **WHEN** a Team reviewer posts `VERDICT: PASS` on a task
- **THEN** the VERDICT @mentions only the Idea's orchestrator, which verifies the task

### Requirement: Review gates and rounds

The Team review protocol SHALL require:
- The orchestrator SHALL verify a task only after a PASS or PASS WITH NOTES VERDICT for the task's current round.
- Under human-requested YOLO, the orchestrator SHALL approve a proposal only after a PASS or PASS WITH NOTES VERDICT. Without YOLO, the VERDICT is advisory, a human approves, and after a PASS or PASS WITH NOTES the orchestrator SHALL post one comment @mentioning the human owner to request approval.
- The whole-Idea review SHALL start when the last task reaches `to_verify`, in parallel with task reviews. Its PASS SHALL gate only the completion report and the pull request; a FAIL SHALL lead to fix tasks created with `proposalUuid` set to the approved proposal, or to reopened tasks.
- A resubmitted entity SHALL be re-reviewed by the same reviewer when available, reusing finding IDs.
- After 3 review rounds without a PASS on one entity, the orchestrator SHALL stop the automatic loop and @mention the human owner.

#### Scenario: YOLO approval waits for PASS
- **WHEN** a YOLO Team-managed Idea's proposal is submitted and its review VERDICT is FAIL
- **THEN** the orchestrator does not approve the proposal and routes the findings to the product delegate (or revises the proposal itself)

#### Scenario: Non-YOLO proposal PASS asks the human
- **WHEN** a non-YOLO Team-managed Idea's proposal receives `VERDICT: PASS`
- **THEN** the orchestrator does not approve it and posts one comment @mentioning the human owner to request approval

#### Scenario: Round cap reached
- **WHEN** a task receives a third `VERDICT: FAIL`
- **THEN** the orchestrator does not request a fourth review and @mentions the human owner with the outstanding BLOCKER IDs
