# instance-addressed-assignment Specification

## Purpose
TBD - created by archiving change add-agent-instance-addressing. Update Purpose after archive.
## Requirements
### Requirement: agent_instance is a third polymorphic assignee type

Ideas and Tasks SHALL support a third polymorphic assignee type `agent_instance` in addition
to `user` and `agent`. A pinned assignment SHALL be represented as `assigneeType = "agent_instance"`
with `assigneeUuid` referencing an `AgentInstance.uuid`; an un-pinned agent assignment SHALL
remain `assigneeType = "agent"` with `assigneeUuid` referencing an `Agent.uuid`. No additional
pin columns SHALL be added to Idea or Task — the polymorphic `assigneeType`/`assigneeUuid`
pair SHALL carry the instance reference. The legacy `Task.targetHost` and `Task.targetCwd`
columns SHALL be removed.

This is the stored form. A caller who may not see the agent's connections SHALL get a pinned
assignment as a plain `agent` assignment (see `daemon-cwd-instance-addressing`).

#### Scenario: Pinned assignment uses the instance type

- **WHEN** an Idea is assigned to a specific online instance
- **THEN** its `assigneeType` is `"agent_instance"` and `assigneeUuid` is that
  `AgentInstance.uuid`

#### Scenario: Un-pinned assignment stays agent

- **WHEN** an Idea is assigned to an agent without choosing an instance, no fixed folder applies, and the
  Idea has no pin to that agent that the caller may not see
- **THEN** its `assigneeType` is `"agent"` and `assigneeUuid` is that `Agent.uuid`

### Requirement: An agent_instance assignment resolves to its owning agent everywhere

The system SHALL treat an `agent_instance` assignment as belonging to the agent named by
`AgentInstance.agentUuid` at every site that determines whether work belongs to an agent —
assignment filters ("my assignments", the checkin idea tracker), ownership gates (release,
report, proposal authorship, elaboration), and wake-notification recipient resolution.
A flat equality on `assigneeUuid` against the agent's uuid is insufficient because an
`agent_instance` row's `assigneeUuid` is an instance uuid; resolution SHALL go through the
shared helper that maps an assignment to its canonical agent uuid. A wake-notification
recipient derived from an `agent_instance` assignment SHALL be the agent (type `agent`), not
the instance.

#### Scenario: Checkin idea tracker includes instance-pinned ideas

- **WHEN** an agent checks in and an Idea is assigned to one of that agent's instances
  (`assigneeType = "agent_instance"`)
- **THEN** the idea tracker includes that Idea (it is not dropped)

#### Scenario: Owner of an instance-pinned task may act on it

- **WHEN** an agent attempts an ownership-gated action on a Task assigned to one of that
  agent's instances
- **THEN** the action is permitted, because the assignment resolves to that agent

#### Scenario: Wake recipient is the agent, not the instance

- **WHEN** a notification recipient is derived from an `agent_instance` assignment
- **THEN** the recipient is `{ type: "agent", uuid: <AgentInstance.agentUuid> }`

### Requirement: Wake resolution inherits the root idea's instance for the same agent

For a Task, Proposal or Document, daemon wake pin-resolution SHALL resolve the target instance in
this order: the wake's own task override (a Task whose `assigneeType = "agent_instance"`), then the
root Idea's pinned instance, then the pinned instance of the Idea it belongs to (its own Idea), then
the un-pinned order in `project-cwd-anchoring` (online idea-session-origin, the owner's fixed cwd,
online-first). An Idea's instance SHALL be inherited ONLY when it resolves to the same agent as the
wake's target; a Task assigned to a different agent SHALL NOT inherit the instance of its root Idea
or own Idea and SHALL resolve against its own agent. A wake for an Idea itself SHALL use that Idea's
own pin before the root Idea's. When an
Idea is pinned to an instance, the elaboration-resolve / Verify-Elaborate handoff wake and the
idea-claimed wake SHALL target that instance through this resolution, taking priority over the
existing session-origin heuristic; only when the Idea has no assignee-instance does the
existing online-first / session-origin behavior apply.

#### Scenario: Task inherits the root idea instance (same agent)

- **WHEN** a Task has no instance override, its root Idea is pinned to instance A, and the
  Task resolves to the same agent that owns instance A
- **THEN** the wake targets instance A

#### Scenario: Task override beats the root idea instance

- **WHEN** a Task is itself pinned to instance B and its root Idea is pinned to instance A
- **THEN** the wake targets instance B

#### Scenario: Task inherits its own idea's instance

- **WHEN** a Task has no instance override, its own Idea below the root is pinned to instance A of
  the Task's agent, and the root Idea is not pinned to that agent
- **THEN** the wake targets instance A, also when the Idea has an online session in another folder or
  the Agent's owner saved a fixed cwd
- **AND** a wake for a Proposal or Document of that Idea targets instance A in the same way

#### Scenario: Root idea instance beats the task's own idea

- **WHEN** a Task has no instance override, its root Idea is pinned to instance A and its own Idea is
  pinned to instance B, both of the Task's agent
- **THEN** the wake targets instance A

#### Scenario: Cross-agent task does not inherit

- **WHEN** a Task is assigned to agent Y while its root Idea or own Idea is pinned to an instance
  of agent X
- **THEN** the Task does not inherit instance X and resolves against agent Y

#### Scenario: Elaboration-resolve wake targets the idea instance over the session-origin heuristic

- **WHEN** an Idea pinned to instance A has its elaboration resolved (Verify-Elaborate
  handoff), waking the assigned agent
- **THEN** the wake targets instance A, taking priority over the existing idea-session-origin
  upgrade and over agent-overall online-first

### Requirement: Instance selection at assignment offers only online instances

When assigning an Idea or Task to an instance, the instance picker SHALL offer only instances
that currently have an online connection. A persisted pin remains hard if its folder later
goes offline. Idea assignment SHALL support choosing an instance, re-assigning to a different
agent, choosing a different instance, and reverting to a plain agent.

#### Scenario: Offline instance cannot be pinned

- **WHEN** the user opens the instance picker for an agent that has both online and offline
  instances
- **THEN** only the online instances are selectable

#### Scenario: Idea can be reverted to a plain agent

- **WHEN** a user who may see the pin, and has no fixed folder for the agent, re-assigns an instance-pinned Idea back to the plain agent
- **THEN** the Idea's `assigneeType` becomes `"agent"` and downstream wakes resolve
  online-first

### Requirement: Mention markup identifies an instance without changing the wire format

The agent mention token SHALL continue to use the `@[Name](agent:uuid?cwd=…&host=…)` wire
format and the existing pin codec. The optional `?cwd=…&host=…` suffix SHALL be interpreted
as identifying the `AgentInstance` for that agent at `(host, cwd)`, when the author may pin
work to that agent (see `daemon-cwd-instance-addressing`). Existing stored comment
tokens SHALL require no migration.

#### Scenario: Pinned mention resolves to an instance

- **GIVEN** an author who may pin work to that agent
- **WHEN** a comment contains `@[Name](agent:uuid?cwd=/work&host=prod)` and an `AgentInstance`
  exists for that agent at `(host="prod", cwd="/work")`
- **THEN** the mention resolves to that `AgentInstance` for wake targeting, with no change to
  the stored token

### Requirement: A wake for an unreachable assignment-pinned instance waits for that instance

An assignment pin (a Task `agent_instance` override or an inherited Idea instance) SHALL be a **HARD** pin, with the same offline policy as a mention's typed `?cwd=&host=` markup pin. When a HARD pin resolves to an instance that has no online connection, the system SHALL NOT hang, error opaquely, or silently re-route the wake to a different connection of the same agent; no turn SHALL be created and no wake delivered at that moment, and the server SHALL keep the message and deliver it once the pinned instance is online again (see cli-daemon, "Messages that find no online target are kept and delivered later"). For a `require_online` stage-advance action, the action SHALL fail with a distinguishable instance-offline error rather than waking a different cwd. A HARD assignment pin SHALL NOT degrade to an un-pinned `agent` for downstream inheritance: it remains the pinned instance, and later resolve wakes continue to target that instance (kept while it is offline, and delivered there when it is back). This unifies the offline policy of assignment pins with mention pins — there is no SOFT assignment pin.

#### Scenario: Assignment pin to an offline instance is not re-routed

- **WHEN** a wake for a Task/Idea assignment resolves to instance A, A has no online connection, and the agent has another online connection
- **THEN** no turn MUST be created at that moment, and the wake MUST NOT be re-routed to the agent's other online connection, then or later

#### Scenario: A require-online action on an offline pinned instance fails distinguishably

- **GIVEN** an Idea pinned to instance A which currently has no online connection
- **WHEN** a user invokes a `require_online` stage-advance action (Start Development or Yolo) for that Idea
- **THEN** the action MUST fail with an instance-offline error distinguishable from other precondition failures
- **AND** no other cwd of the agent MUST be woken

#### Scenario: Mention pin to an offline instance is not re-routed

- **WHEN** a wake from a mention's `?cwd=&host=` markup resolves to an offline instance
- **THEN** no wake is delivered at that moment and the wake is NOT re-routed to online-first
- **AND** the message is kept and delivered when the typed instance is online again

#### Scenario: A message for an offline assignment pin is delivered when the instance is back

- **GIVEN** an Idea pinned to instance A and an autonomous notification generated while A was offline
- **AND** target selection returned `offline_pin` without creating a turn
- **WHEN** instance A reconnects
- **THEN** the server's next delivery pass MUST create one turn for the kept message on instance A, unless the message was settled meanwhile
- **AND** the daemon's reconnect recovery MUST NOT create a turn from the notification by itself
- **AND** a new eligible wake SHALL resolve against the same persisted pin

A hard-pinned turn already created before a disconnect remains eligible for pending-turn recovery at its original target, as described in `cli-daemon`.

