# pending-actions Specification

## Purpose
TBD - created by archiving change add-pending-actions-view. Update Purpose after archive.

## Requirements

### Requirement: Pending items are derived from source resources
The system SHALL compute the pending list on every request from the current state of Proposals, Tasks, Elaboration rounds, daemon executions, daemon session turns, daemon connections and agents, without persisting a separate wait-item state. The only stored part SHALL be what a person decided about one stop of an agent (see "Waking a stopped agent" and "Dismissing a stop"). An item SHALL exist only while its source resource is in the waiting state, and reading or archiving a notification SHALL NOT remove an item.

#### Scenario: Approved proposal disappears
- **WHEN** a Proposal that was `pending` is approved, rejected, revoked or returned to `draft`
- **THEN** its `proposal_pending` item no longer appears in any user's pending list

#### Scenario: Reading the notification does not resolve the wait
- **WHEN** the handler marks the `proposal_submitted` notification as read while the Proposal is still `pending`
- **THEN** the `proposal_pending` item is still listed

### Requirement: Only the actual handler sees an item
The system SHALL show an item only to users who are its handler and who have access to its project. For Proposal `pending`, Task `to_verify` and Elaboration `pending_answers` items, the handler SHALL be the requester(s) of the source Idea: the Idea creator and the Idea assigner when they are users. A Task with no source Idea SHALL use the Task creator or assigner when they are users. For execution items the handler SHALL be the owner of the agent.

#### Scenario: Requester sees the proposal awaiting approval
- **WHEN** an agent submits a Proposal whose input Idea was assigned by user U
- **THEN** U's pending list contains a `proposal_pending` item for it and other project members' lists do not

#### Scenario: Agent owner sees an interrupted execution
- **WHEN** a DaemonExecution of agent A (owned by user O) becomes `interrupted`
- **THEN** O's pending list contains an `exec_interrupted` item with category `execution`

#### Scenario: No project access
- **WHEN** a user is a resolved handler but no longer has access to the project
- **THEN** the item is not returned to that user

### Requirement: Human waits are distinguished from execution exceptions
Each item SHALL carry a `category` of `human_wait` (proposal_pending, task_to_verify, elaboration_pending) or `execution` (exec_interrupted, exec_failed_turn, agent_offline), and a reason describing why it waits.

#### Scenario: Agent offline with assigned work
- **WHEN** agent A has at least one daemon connection on record, none is effectively online, and A has an assigned Task in `assigned` or `in_progress`
- **THEN** A's owner sees one `agent_offline` item with `stalledItems` equal to A's unfinished assigned Tasks plus Ideas

#### Scenario: Instance-pinned work counts as the agent's work
- **WHEN** agent A is offline and its only unfinished Task is assigned with `assigneeType = agent_instance` to one of A's AgentInstances
- **THEN** A's owner sees an `agent_offline` item with `stalledItems = 1`

#### Scenario: Agent that never used the daemon
- **WHEN** an agent has never registered a daemon connection
- **THEN** no `agent_offline` item is produced for it

#### Scenario: Failed wake superseded by a later turn
- **WHEN** a DaemonSessionTurn has a `wakeError` but a later turn that was not merged exists in the same session
- **THEN** no `exec_failed_turn` item is produced for the earlier turn

### Requirement: A stop leaves the list once the agent has moved past it
The system SHALL list an `exec_interrupted` or `exec_failed_turn` item only while the stop still needs a person. The item SHALL leave when any of these is true:
- the same agent has newer work on the same item, on any of its connections: a run started after the stop, a run queued after it, or a resume of the stopped run. For a failed wake of an Idea conversation, this SHALL include newer runs and turns on anything in that Idea. A merged turn SHALL NOT count as newer work. Neither SHALL a wake that the agent has not started: its `resume` turn does not count, and for a failed wake of an Idea conversation the run that such a wake resumed does not count while that turn is `pending`. The run of the failed wake itself always counts.
- the Task or Idea was given to someone else after the stop. An item that was already someone else's at the time of the stop, as for a reviewer, SHALL stay.
- the Task, Proposal or Idea that the run or the conversation is about is finished: a Task `done` or `closed`, a Proposal past `draft` and `pending`, an Idea `closed` or derived as done.

#### Scenario: Newer work on the same item
- **WHEN** a run of agent A on Task T is interrupted and A later starts another run on T
- **THEN** the item for the first run leaves the list

#### Scenario: Newer work on another item
- **WHEN** a run of agent A on Task T is interrupted and A later starts a run on another Task
- **THEN** the item for T stays

#### Scenario: A wake in another conversation of the Idea
- **WHEN** a wake of agent A in an Idea conversation failed and Chorus sends A a wake in a Task conversation of that Idea
- **THEN** the item for the Idea conversation stays until A starts the turn of that wake

#### Scenario: Given to someone else
- **WHEN** Task T is assigned to another agent or user after A's run on it stopped
- **THEN** A's item for T leaves the list

#### Scenario: Failed wake about a finished task
- **WHEN** the last turn of a conversation about Task T failed and T is then verified
- **THEN** the `exec_failed_turn` item leaves the list, also while the source Idea is still open

### Requirement: One stop is one item
A crash can leave an interrupted run and a failed turn. The system SHALL list only the `exec_interrupted` item then, with the error text of the failed turn, and SHALL NOT list the failed turn when the item for the run was dismissed or no longer applies.

#### Scenario: Crash with an error
- **WHEN** a daemon run crashes with an error and the server stores both an interrupted run and a failed turn
- **THEN** the list has one item, with the agent's error text

### Requirement: Waking a stopped agent
The system SHALL let the handler of an `exec_interrupted` or `exec_failed_turn` item wake the agent in the conversation that stopped, when the handler has edit access to the project. The wake SHALL use the existing `resume` control command. When the agent cannot be woken from the list, the item SHALL have no wake action and SHALL say why.

A wake SHALL be sent at once when the agent is online and not at its plan limit. Otherwise it SHALL wait: until 2 minutes after the limit resets, using the latest reading of the account that the run uses, or until the agent is online. Before sending, the system SHALL check the item, the limit, the connection, the account of the person who asked and their access again. It SHALL cancel the wake when the item no longer applies or the person has lost access, and SHALL wait again when the reset moved or the agent is offline.

A wake SHALL be sent at most once, however many clicks and scheduler polls happen together. While another message of the conversation is pending or the conversation is open in a terminal, the wake SHALL wait for up to 1 hour, not counting time in which the agent is offline or the item is dismissed. A waiting wake SHALL end after 7 days without the agent.

#### Scenario: Click and scheduler at the same time
- **WHEN** a person clicks Wake while a scheduler poll sends the same waiting wake
- **THEN** the agent gets one resume command and the conversation gets one `resume` turn

#### Scenario: Reset moved
- **WHEN** a wake waits for a limit reset and a newer reading of the same account has a later reset
- **THEN** the wake is sent 2 minutes after the later reset

#### Scenario: Two waiting wakes in one Idea
- **WHEN** two wakes of one agent wait for the same reset, one in a Task conversation and one in the conversation of the same Idea
- **THEN** both are sent, whichever is sent first

#### Scenario: The agent continued by itself
- **WHEN** the agent starts newer work on the item while the wake waits
- **THEN** the wake is cancelled and nothing is sent

### Requirement: A wake that did not work returns
The system SHALL bring an item back, with the reason and a wake action, when the agent did not take up the wake: not within 5 minutes, or not within 1 hour when the daemon had queued it, the connection dropped then, and the daemon has not reported its runs since. The 5 minutes SHALL apply again once the daemon reports its runs without the wake, or has restarted and so lost its queue. While the daemon reports the wake as queued behind other work, the item SHALL stay out of the list. A run that the wake had set to `running` SHALL go back to `interrupted`. The system SHALL NOT send the wake again by itself.

When a woken run fails, its turn has the error and SHALL be a new item. When a wake that was given back starts after all, in the same daemon process, connection, conversation and item, its report SHALL use the turn of that wake, and the item SHALL leave the list.

#### Scenario: Agent never started
- **WHEN** a wake was sent, and after 5 minutes the agent has neither started nor queued it
- **THEN** the item is listed again with "The agent did not start within 5 minutes." and can be woken again

#### Scenario: Stream drops while the wake is queued
- **WHEN** the agent is busy, the wake is queued, and the event stream drops for a few minutes, as in a deployment
- **THEN** the item stays out of the list, and the agent runs the wake when it is free

#### Scenario: Limit hit again
- **WHEN** a woken run stops at the plan limit again
- **THEN** the list has an item with the new error and the new reset time

### Requirement: Dismissing a stop
The system SHALL let the handler of an execution item hide that one stop, without edit access to the project, and undo it. Dismissing SHALL be bound to the version of the item, so a later stop of the same run, or an agent that goes offline again, is listed again. A wake that waits SHALL NOT be sent while its item is dismissed, and SHALL wait again after an undo.

#### Scenario: Second stop of the same run
- **WHEN** a person dismisses an interrupted run, and the run is resumed and stops again
- **THEN** the run is listed again

#### Scenario: Undo
- **WHEN** a person dismisses an item with a waiting wake and then undoes it
- **THEN** the item is back with its waiting wake

### Requirement: Decided items are hidden and not counted
The page, the sidebar number, the in-app digest and the external daily summary SHALL use the same rules:

| Decision on the current version | Listed | Counted |
| --- | --- | --- |
| none, wake failed, or wake cancelled | yes | yes |
| dismissed, whatever its wake | no | no |
| wake waiting for a later time | no | no |
| wake waiting, due, agent offline | yes | no |
| wake waiting, due, agent online | no | no |
| wake sending, sent or started | no | no |

#### Scenario: Waiting for an offline agent
- **WHEN** a due wake waits for an agent that is offline
- **THEN** the item is listed with an action to cancel the wake, and no count or digest includes it

### Requirement: Items show evidence, waiting duration and impact
Each item SHALL include a link to the resource, evidence links, the time it has been waiting, and impact counts: for a Proposal, the number of task and document drafts that approval will materialize; for a Task, the number of downstream tasks that become unblocked when it is accepted; for an Elaboration round, whether answering lets the Idea proceed; for an execution item, the number of stalled items.

#### Scenario: Accepting a task unblocks downstream work
- **WHEN** task T is `to_verify`, task D depends only on T, and task E depends on T and an unfinished task X
- **THEN** T's item reports `unblockedTasks = 1`

#### Scenario: Ordering
- **WHEN** the list is returned
- **THEN** items are ordered by waiting-since ascending, ties broken by total impact descending

### Requirement: Global Pending page
The dashboard SHALL provide a sidebar entry "Pending" with a count badge that opens a cross-project page listing the current user's items, filterable by project and by type group (approvals, elaboration, execution), with all text localized in English and Chinese and rendered correctly in light and dark themes.

#### Scenario: Filter by project
- **WHEN** the user selects a project in the filter
- **THEN** only that project's items are listed and the counts reflect the filter

#### Scenario: Empty state
- **WHEN** the user has no open items
- **THEN** the page shows an empty-state message and the sidebar badge is hidden

### Requirement: Wake, Cancel wake and Dismiss on the Pending page
An execution item on the page SHALL show the actions that the list gives for it: Wake (named "Wake at reset" while the agent is at its plan limit, with the reset time in the viewer's time zone), Cancel wake, and Dismiss. It SHALL say why when the agent cannot be woken from the page, when a wake did not work, and when a wake waits for the agent to come online.

An action that takes the item off the list SHALL remove it at once and refresh the sidebar number. Dismiss and a wake that waits for the reset SHALL offer Undo, which puts the item back where it was. The message of a wake that waits for the reset SHALL name the reset that the server used for it, not the time 2 minutes later at which the wake is sent. An action on an item that changed in the meantime SHALL say so and load the list again. An action that the server refuses SHALL say why in the viewer's language. The text SHALL be in English, Chinese, Japanese and Korean, the actions SHALL work with the keyboard, and the page SHALL NOT scroll sideways at 320 px.

When an item leaves that had the keyboard focus at the viewer's action on it, the focus SHALL go to the nearest item that is left, an item after it before an item in front of it. After the viewer's own action that item SHALL be brought into view. When the item leaves later, with a list that came by itself, the page SHALL NOT scroll.

#### Scenario: Wake for an offline agent
- **WHEN** the user wakes a stopped agent that is offline
- **THEN** the item stays, says that the wake waits for the agent, and offers Cancel wake in place of Wake

#### Scenario: Undo after Dismiss
- **WHEN** the user dismisses an item and chooses Undo in the message
- **THEN** the item is back at the same place, with a wake that was waiting on it still waiting

#### Scenario: Item changed
- **WHEN** the user acts on an item whose version is no longer current
- **THEN** the page says that the item changed and shows the current list

#### Scenario: Reset moved since the page was loaded
- **WHEN** the user chooses "Wake at reset" and the limit's reset is later than the one the page had loaded
- **THEN** the message names the later reset

#### Scenario: Item leaves while the reader is elsewhere on the page
- **WHEN** an item that kept the keyboard focus after a wake leaves because its agent came back online, and the reader has scrolled away from it
- **THEN** the focus goes to the nearest item and the page stays where it is

### Requirement: Inline actions preserve permissions and reject stale versions
The Pending page SHALL offer approve or reject for Proposals and verify or reopen for Tasks, each behind a confirmation dialog that shows the approval scope (document and task draft titles, or acceptance-criteria status). Inline actions SHALL delegate to the same server actions as the detail pages and SHALL submit the version the user saw; if the resource changed or left its waiting status since then, the action SHALL make no change and report that the item is stale. The actions to wake, cancel a wake, dismiss and undo SHALL submit the version in the same way, and SHALL refuse items of other handlers and every item that is not an execution item.

#### Scenario: Stale approval refused
- **WHEN** a user opens the approve dialog, the Proposal is then rejected back to draft and edited, and the user confirms
- **THEN** the approval is refused with a stale message and the Proposal is not approved

#### Scenario: Permission unchanged
- **WHEN** a user without the project editor role views an item
- **THEN** the approve and reject actions are not offered and calling the action directly is rejected by the existing permission check

#### Scenario: AC gate unchanged
- **WHEN** the user verifies a Task inline whose required acceptance criteria are not all passed
- **THEN** the existing acceptance-criteria gate rejects the verification exactly as on the task page

### Requirement: Stale notifications are marked
The notification list SHALL indicate when a wait-type notification (proposal submitted, task submitted for verification, elaboration requested) refers to a wait that is no longer open, without changing its read state.

#### Scenario: Proposal already handled
- **WHEN** a user views a `proposal_submitted` notification whose Proposal is no longer `pending`
- **THEN** the notification shows a "No longer pending" badge

### Requirement: Daily pending digest
The system SHALL create at most one in-app `pending_digest` notification per user per project per day, summarizing counts of that user's open items in the project (without items whose wake waits for its agent), only when the count is non-zero and the user's `pendingDigest` preference is enabled (default enabled). Exactly one server instance SHALL produce digests per run.

#### Scenario: Idempotent per day
- **WHEN** the digest job runs twice on the same day
- **THEN** each user receives at most one digest notification per project for that day

#### Scenario: Opt-out
- **WHEN** a user turns off the pending digest toggle in notification preferences
- **THEN** no digest notifications are created for that user
