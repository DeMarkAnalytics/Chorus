# project-cwd-anchoring Specification

## Purpose
TBD - created by archiving change unify-project-agent-cwd-anchoring. Update Purpose after archive.
## Requirements
### Requirement: Fixed project-Agent cwd is the authoritative new-work anchor

For the current user, Chorus SHALL resolve a saved fixed cwd before any temporary cwd,
registered instance, auto-selection, or picker behavior whenever new project work targets
that Agent. The resolved target MUST include the actor user, Agent, host, cwd, source, and
availability state, and callers MUST NOT independently reinterpret the preference.

This SHALL hold for the assign dialogs, the REST claim routes, `chorus_pm_assign_task`,
`chorus_pm_assign_idea` and the non-waking re-pin actions, also when the caller sends an instance
id. The preference is the user's own, or the owner's when an agent assigns. An agent that claims
work itself is not pinned. A Task whose own Idea or root Idea is already anchored to the same Agent
is not new work (see "Root Idea anchor governs same-Agent downstream flows").

A target stored with an assignment or stage action for later delivery MUST include the Agent it
was resolved for. Delivery MUST use the stored target only when that Agent is the recipient; a
target without an Agent, or for another Agent, MUST be dropped and the recipient's target MUST
be resolved as if none had been stored. This applies to fixed and one-off folders.

#### Scenario: Idea is assigned to an Agent with a fixed cwd
- **WHEN** a user assigns a new or existing Idea to an Agent with a ready fixed cwd
- **THEN** Chorus MUST persist that host and cwd as the Idea's hard execution anchor
- **AND** it MUST NOT display an instance or cwd picker

#### Scenario: The caller sends another instance
- **GIVEN** a saved fixed cwd for an Agent
- **AND** the work is an Idea, or a Task whose own Idea and root Idea are not anchored to that Agent
- **WHEN** it is assigned to that Agent with the id of another instance, through any of these paths
- **THEN** Chorus MUST persist the fixed host and cwd
- **AND** without a saved fixed cwd it MUST persist the instance that was sent

#### Scenario: Task targets another Agent
- **WHEN** a Task is assigned to Agent B while its root Idea is anchored to Agent A
- **THEN** Chorus MUST resolve Agent B's own project preference independently
- **AND** it MUST NOT inherit Agent A's cwd

#### Scenario: Fixed preference is cleared
- **WHEN** the user clears the Agent's fixed cwd and starts a later assignment
- **THEN** Chorus MUST restore the existing online-instance auto-selection or picker behavior
- **AND** temporary discovered-cwd selection MUST again be available for that operation

#### Scenario: One operation spans multiple stages
- **WHEN** an assignment or stage-entry operation resolves its project-Agent cwd target
- **THEN** every later stage of that operation MUST reuse the same actor-bearing resolved target
- **AND** it MUST NOT re-resolve against a changed preference, actor, or connection registry

#### Scenario: The Idea is reassigned before delivery
- **WHEN** an Idea is reassigned to Agent B after an assignment, Start Development or Yolo stored a target for Agent A
- **THEN** Agent B MUST NOT start in the folder stored for Agent A
- **AND** Agent B's own target MUST be resolved as usual

### Requirement: Root Idea anchor governs same-Agent downstream flows

Once a root Idea has a hard cwd anchor, Chorus MUST make same-Agent proposal, task,
stage-advance, Yolo, wake, and continuation entry points inherit that immutable target
through the shared resolution chain. They MUST NOT reopen an instance/cwd picker or re-read
a mutable project preference to replace the established anchor.

For a Task whose own Idea or root Idea is anchored to the same Agent, the task assign dialog, the REST
claim route, `chorus_pm_assign_task` and the non-waking re-pin action SHALL NOT apply the fixed cwd. An
instance that is sent there remains an override for that Task. When a fixed cwd is saved, the dialog
SHALL show that Idea's folder read-only instead of the fixed cwd or a picker; the root Idea's folder
wins when both Ideas are anchored to the Agent. Without a saved fixed cwd the dialog keeps its picker.

#### Scenario: Start Development inherits the root anchor
- **WHEN** Start Development is invoked for an Idea anchored to a fixed host and cwd
- **THEN** Chorus MUST use that exact target without another picker

#### Scenario: Proposal stage advance inherits the root anchor
- **WHEN** an approval or elaboration transition wakes the same Agent under an anchored Idea
- **THEN** the wake MUST target the root Idea's host and cwd or, when the root Idea is not anchored to the Agent, those of the Idea that the work belongs to
- **AND** a wake for an Idea that has its own anchor to the Agent MUST target that Idea's host and cwd, also when the root Idea is anchored

#### Scenario: A Task of an anchored Idea is assigned after the preference changed
- **GIVEN** an Idea anchored to an Agent in one folder, and a fixed cwd for that Agent saved later for another folder
- **WHEN** a Task of that Idea is assigned to that Agent through the task assign dialog, the REST claim route or `chorus_pm_assign_task` without an instance id
- **THEN** the Task MUST be stored without a pin of its own
- **AND** its wake MUST inherit the host and cwd of the root Idea or, when only the Task's own Idea is anchored to the Agent, of that Idea
- **AND** neither an online session of the Idea elsewhere nor the fixed cwd of the Agent's owner may replace that folder

#### Scenario: The task assign dialog shows the anchored Idea's folder
- **GIVEN** a Task whose own Idea or root Idea is anchored to the selected Agent, and a saved fixed cwd for that Agent
- **WHEN** a user who may manage the Agent selects it in the task assign dialog
- **THEN** the dialog MUST show the Idea's host, cwd and state, and say that they come from the Idea
- **AND** it MUST name and link the Idea only when the user can open the Idea's project
- **AND** a user who may not manage the Agent MUST see no folder

#### Scenario: Preference changes after anchoring
- **WHEN** a user replaces or clears the project preference after an Idea was anchored
- **THEN** the existing Idea and its active sessions MUST keep their original target
- **AND** the new preference MUST apply only to later anchors
- **AND** assigning the work again MUST count as a later anchor, while a re-pin before a wake MUST NOT

### Requirement: Fixed anchors preserve hard-pin failure behavior

A fixed project cwd SHALL remain a hard target when its host is offline or its path is
invalid. Chorus MUST expose a typed state and MUST NOT silently fall back to another
connection, cwd, or Agent instance.

#### Scenario: Autonomous wake targets an offline fixed host
- **WHEN** an autonomous wake resolves to a fixed target whose host is offline
- **THEN** no turn is created at that moment, and the message MUST be kept (see cli-daemon, "Messages that find no online target are kept and delivered later")
- **AND** it MUST be delivered once a connection on that fixed host is online, with the run in the fixed folder, and never to another host

#### Scenario: Require-online action targets an unavailable fixed cwd
- **WHEN** Start Development, Yolo, or another require-online action resolves an offline or invalid fixed target
- **THEN** the action MUST fail with a distinguishable typed error
- **AND** no other cwd of the Agent may be woken

#### Scenario: UI encounters an unavailable fixed cwd
- **WHEN** an assignment or stage-entry surface resolves an offline or invalid fixed target
- **THEN** it MUST show the fixed host, cwd, and state with a project-settings replace or clear action
- **AND** it MUST NOT show an alternate cwd picker

### Requirement: Active session cwd remains sticky

Every directed session SHALL persist its runtime cwd and origin connection, and resume,
continuation, and delivered instruction turns MUST reuse those values regardless of later
project preference changes.

#### Scenario: Preference changes during an active session
- **WHEN** the user replaces or clears the fixed cwd after a directed session starts
- **THEN** the next resume or continuation MUST use the session's original runtime cwd and origin connection

#### Scenario: Origin host is unavailable during resume
- **WHEN** an active session's origin host is offline
- **THEN** Chorus MUST report the existing resume failure state
- **AND** it MUST NOT start a replacement session in the current project preference

### Requirement: Fixed-anchor UI suppresses cwd selection

Every project workflow surface that would otherwise ask for an Agent instance or cwd SHALL
hide that picker when a fixed target exists. Assignment and stage-entry surfaces other
than the Proposal header MUST display a read-only anchor summary and a route to manage the
preference in Project Settings, except where the task assign dialog shows an anchored Idea's
folder. The Proposal header MUST suppress its redundant read-only anchor card while retaining
fixed-target execution behavior.

#### Scenario: Fixed target is ready
- **WHEN** a fixed Agent target is available on an assignment or stage-entry surface other than the Proposal header
- **THEN** the surface MUST display the resolved host and cwd, or the anchored Idea's in the task assign dialog
- **AND** no selectable instance or temporary-directory control may be rendered

#### Scenario: Proposal header has a fixed target
- **WHEN** Proposal actions resolve a fixed Agent target
- **THEN** the Proposal header MUST NOT render `FixedCwdAnchor`
- **AND** proposal actions MUST retain the fixed target for execution without showing an alternate cwd picker

#### Scenario: Multiple Agents have fixed targets
- **WHEN** a project has independent fixed cwd preferences for Agent A and Agent B
- **THEN** selecting either Agent outside the Proposal header MUST display only that Agent's anchor, or the anchored Idea's folder in the task assign dialog
- **AND** changing one preference MUST NOT alter the other Agent's UI or resolution

### Requirement: Autonomous wakes resolve the agent-owner's fixed project cwd
Autonomous server-minted wakes SHALL resolve a fixed project-Agent cwd before falling back to raw first-online-connection selection, closing the gap where only UI-threaded and stage-advance wakes honored the fixed anchor. The project pin SHALL replace exactly the first-online ("first cwd") fallback and SHALL sit below the existing higher-priority resolution steps: it SHALL apply only when the selection would otherwise be a raw first-online pick — that is, when no idea/task instance pin, no pre-resolved cwd target, and no existing ONLINE idea-session-origin apply. An existing online idea-session-origin (the cwd where the idea's live conversation already runs) SHALL take precedence over the project pin so a live conversation is never rerouted. When those higher-priority steps do not apply, Chorus SHALL look up the `ProjectAgentCwdPreference` of that **Agent's owner** for the wake's `(project, Agent)` pair, and when one exists SHALL treat its `(host, cwd)` as a hard execution anchor and SHALL NOT select the first online connection. When the Agent owner has no preference for that `(project, Agent)`, resolution SHALL fall back to the existing online-first behavior unchanged. This change SHALL add no database schema change, no migration, and no new permission bit.

For this fallback, "autonomous server-minted wakes" SHALL include the un-pinned `mentioned` wake: the `Agent` is the mentioned agent, and the `project` is the mention target's project (via the mention's root Idea when one exists). Thus an `@mention` of an agent that is pinned only at the project level — with no explicit in-mention pin, no instance pin, and no online idea-session-origin for that agent — SHALL land in the owner-pinned `(host, cwd)` rather than an arbitrary first-online cwd. A `human_instruction` wake SHALL remain excluded from this fallback (its target is resolved by the instruction send path, not this chokepoint).

#### Scenario: Autonomous wake uses the owner's project pin instead of the first cwd
- **WHEN** an autonomous wake is minted for an Agent that has a fixed project cwd pin set by its owner, the Idea/Task carries no instance pin, and the Agent is online in that pinned cwd plus another cwd
- **THEN** the wake MUST target the owner-pinned `(host, cwd)`
- **AND** it MUST NOT select the other (first-online) cwd

#### Scenario: An un-pinned mention uses the owner's project pin
- **WHEN** an un-pinned `@mention` wakes an Agent whose owner has a fixed project cwd pin for the mention target's project, the mention carries no explicit pin, no instance pin applies, and the mentioned Agent has no online idea-session-origin for that idea
- **THEN** the wake MUST target the owner-pinned `(host, cwd)`
- **AND** it MUST NOT select an arbitrary first-online cwd

#### Scenario: Pinned cwd offline does not reroute
- **WHEN** an autonomous wake resolves to the owner's fixed project cwd but that `(host, cwd)` has no online connection, while the same Agent is online in a different cwd
- **THEN** the wake MUST NOT reroute to the other online cwd, at that moment or later
- **AND** the message MUST be kept and delivered once the owner's fixed `(host, cwd)` is online again

#### Scenario: An online idea-session-origin outranks the project pin
- **WHEN** an autonomous idea-anchored wake has no instance pin, the idea already has an online session-origin in cwd A, and the Agent owner's project pin names a different cwd B
- **THEN** the wake MUST target the existing online session-origin cwd A (the live conversation)
- **AND** it MUST NOT reroute to the project-pinned cwd B

#### Scenario: No owner preference falls back to online-first
- **WHEN** an autonomous wake is minted for an Agent whose owner has no fixed project cwd preference for that project and Agent
- **THEN** resolution MUST fall back to the existing online-first selection unchanged

#### Scenario: Pre-resolved and instance-pinned wakes are unaffected
- **WHEN** a wake already carries a pre-resolved cwd target or an idea/task instance pin
- **THEN** its existing resolution precedence MUST be preserved
- **AND** the owner-project-pin step MUST NOT override it

