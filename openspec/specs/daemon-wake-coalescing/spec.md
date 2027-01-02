# daemon-wake-coalescing Specification

## Purpose
Defines how the daemon's wake scheduler coalesces multiple pending same-session
(same-key) wakes into a single batch — one subprocess / one `claude --resume`
turn — instead of one turn per wake, and how that single turn is accounted so the
coalesced-away pending turns are settled (not left stuck as `queued`/`pending`).
Batching is natural only (no debounce/collect timer, no batch-size cap);
per-key serialization and the global cross-key concurrency cap are preserved.

## Requirements

### Requirement: Coalesce pending same-key wakes into one batch
The daemon's wake scheduler SHALL, when a session key's execution slot becomes
free, drain ALL currently-pending wakes for that key and run them as a SINGLE
batch (one subprocess / one `claude --resume` turn), rather than one turn per
wake. Batching SHALL be natural only — the scheduler MUST NOT introduce a
debounce or collect timer, and MUST NOT cap the number of events merged into a
batch. Per-key serialization (the next batch waits for the current batch to
finish) and the global cross-key concurrency cap SHALL be preserved.

#### Scenario: Multiple same-key wakes arrive while the key is busy
- **WHEN** a wake for key K is executing and three more wakes for key K are enqueued before it finishes
- **THEN** when the executing wake finishes and the slot frees, the three enqueued wakes are drained together and run as one batch (one subprocess), not three separate turns

#### Scenario: Wakes for different keys still run concurrently
- **WHEN** wakes are enqueued for two different session keys and a concurrency slot is available
- **THEN** the two keys run concurrently (each as its own batch), unaffected by coalescing, up to the configured concurrency cap

#### Scenario: A single pending wake is unchanged
- **WHEN** exactly one wake is pending for a key when its slot frees
- **THEN** it runs as a batch of one, producing a prompt and turn accounting byte-identical to the pre-coalescing single-wake behavior

#### Scenario: A poisoned batch does not wedge the key
- **WHEN** a batch for key K throws during execution
- **THEN** the failure is logged and the next batch for key K is still able to run

### Requirement: Merge all same-session events regardless of trigger
The daemon SHALL coalesce every pending wake sharing a session key into the one
batch regardless of the wake's trigger type — autonomous notifications (mention,
task_assigned, proposal_*, elaboration_*, task lifecycle), human_instruction chat
messages, whole-idea directives (start_development, yolo_requested), and resume
all merge when they share the key. The combined prompt SHALL state each event's
type and content so the agent can act on each.

#### Scenario: Chat messages and autonomous events on one session merge
- **WHEN** two human_instruction chat messages and a mention notification for the same session are pending together
- **THEN** all three are delivered in one turn, each shown as its own labeled event block, and the human_instruction bodies are included

#### Scenario: A whole-idea directive merged with other events is labeled, not dropped
- **WHEN** a yolo_requested (or start_development) wake and a mention wake for the same session are pending together
- **THEN** both appear as labeled event blocks in the one turn's prompt; neither is silently dropped or run as a hidden separate turn

### Requirement: Batch prompt uses a backlog preamble with per-event blocks and same-entity collapse
For a batch of more than one event, the daemon SHALL build a single prompt that
begins with the headless preamble and a short backlog preamble, followed by one
labeled block per event in arrival order, reusing the existing per-action prompt
body for each block. Multiple events that share the same entity and action SHALL
be collapsed into one block that states the occurrence count and shows the newest
message — EXCEPT `human_instruction`, which SHALL NEVER be collapsed: every chat
message SHALL render its full body as its own block, in arrival order, because its
text lives only on the turn and is not re-fetchable. The answer to an approval
request (a `mentioned` event that carries `approvalRequestUuid`) SHALL NEVER be
collapsed either: it SHALL render its full body as its own block, labeled
`approval answer`, in arrival order, and a `mentioned` event on the same entity that arrives after it SHALL
render after it, in a new group. Events whose body would be empty SHALL be
omitted from the prompt.

#### Scenario: Three comments on one idea collapse to one block
- **WHEN** three `mentioned` events on the same idea are in one batch
- **THEN** the prompt contains a single block for that idea noting three occurrences and showing the newest comment, not three near-duplicate blocks

#### Scenario: Multiple chat messages are each shown in full
- **WHEN** three `human_instruction` chat messages for the same session are in one batch
- **THEN** all three instruction texts appear in full, as three separate blocks in arrival order — none is collapsed away or reduced to "newest only"

#### Scenario: An approval answer is shown in full, before a later comment
- **WHEN** an approval answer and then a comment mention on the same task are in one batch
- **THEN** the answer's full message and the comment appear as two blocks, the answer first — the answer is not reduced to "newest only"

#### Scenario: Two approval answers on one item are both shown
- **WHEN** two approval answers on the same task are in one batch
- **THEN** both answers appear in full, as two blocks in arrival order

#### Scenario: Only a real answer has the answer label
- **WHEN** an approval answer and a comment mention that copies its text are in one batch
- **THEN** the answer's block is labeled `approval answer` and the comment's block is labeled `mentioned`

#### Scenario: Distinct events render as separate ordered blocks
- **WHEN** a batch contains events for different entities or different actions
- **THEN** each renders as its own labeled block, ordered by arrival, under one shared backlog preamble

### Requirement: An approval answer is marked from the server's field
The CLI daemon, its Hermes port and the OpenClaw plugin SHALL open the body of a `mentioned` event that carries
`approvalRequestUuid` with `[Chorus] Approval answer to request <uuid>`, taking
the UUID from that field, SHALL quote every line of the message, and SHALL tell
the agent to confirm it with `chorus_get_approval_requests`. It SHALL NOT decide
this from the message text. A `mentioned` event without the field SHALL render as
a mention, with its title, message and agent names each on one line, and a mention
with sender text SHALL say to treat it as a comment, not marked as an approval
answer.
The single-event and batch prompts SHALL use the same body.

#### Scenario: A real answer has the mark
- **WHEN** a `mentioned` event carries `approvalRequestUuid`
- **THEN** its body opens with the mark and that UUID, and quotes the full answer message, so a note that spans lines cannot look like another event

#### Scenario: A comment that copies an answer has no mark
- **WHEN** a comment mention copies an answer's text, line breaks included
- **THEN** its text stays on the mention's own line, no line of the prompt starts with the mark, and the body says to treat it as a comment

#### Scenario: A server that does not send the field
- **WHEN** an answer arrives as a `mentioned` event without `approvalRequestUuid`
- **THEN** the answer's text is still delivered, with the instruction to confirm it

### Requirement: Text from people and agents adds no lines to a wake prompt
For every wake action, the CLI daemon, its Hermes port and the OpenClaw plugin
SHALL keep the entity title and every person, agent and project name on one line,
and SHALL keep the notification message on one line or quote every line of it. A
proposal review note and the answer to an approval request SHALL be quoted. The
text of a `human_instruction` and the description of a new idea SHALL keep their
line breaks.

#### Scenario: A title with line breaks
- **WHEN** an event of any wake action has a title, a name or a message with line breaks
- **THEN** the prompt has the same unquoted lines as for that text with spaces instead, alone and in a batch

#### Scenario: A review note that spans lines
- **WHEN** a proposal is rejected or approved with a note that spans lines
- **THEN** every line of the note is shown, and each one is quoted

#### Scenario: A human instruction that spans lines
- **WHEN** a person sends an instruction with line breaks
- **THEN** the prompt shows it with those line breaks

### Requirement: A wake names the idea's branch when the work goes there
When a wake's notification carries `delivery` with the mode `idea_branch`, the CLI
daemon, its Hermes port and the OpenClaw plugin SHALL add one block after the event
text, in the same words. When all recorded repositories have merged their idea
pull requests, the block SHALL say to use a pull request of its own in those
repositories and to read current delivery before pushing. In other cases, the
block SHALL name the idea's branch. For each repository
of the idea it SHALL name the pull request, or say that there is none yet, or say
that the repository is already merged and gets a pull request of its own, which the
block's permission does not cover. With no repository it SHALL say that there is
no pull request yet. The shared-branch block SHALL tell the
agent to read `delivery` with `chorus_get_task` before it pushes and to follow
"Deliver to the idea's branch" in the develop skill, and SHALL say that the
option being on is the permission to push to that branch and to the task's temporary
branch and to open the draft pull request, also when the project started with the
option on. It SHALL end with "Never merge." A wake for an
idea (`start_development`, `yolo_requested`) SHALL speak of each task.

A wake without such a `delivery` SHALL have the text it has without the field. A
wake in a review session SHALL NOT get the block, also when its notification carries
`delivery`: the CLI daemon and the Hermes port SHALL check the session, and the
OpenClaw plugin relies on the server, which leaves `delivery` out of a review
request. In a batch, each event SHALL get the block of its own `delivery`, and a
collapsed group SHALL show the one of its newest event.

A branch name, a repository and an address SHALL be shown in a code span, and SHALL
end at the first character that is not a visible ASCII character, and at the first
backtick. So a value ends at white space, at a control character and at every
character outside ASCII, which includes the ones that show nothing. A value with
nothing left SHALL NOT be shown: without a branch name there
is no block, and a repository without a name is left out.

#### Scenario: A task whose idea has three repositories
- **WHEN** a `task_assigned` wake carries `delivery` with one repository that has a draft pull request, one that has none and one that is merged
- **THEN** the prompt names the branch, the first repository's pull request, "none yet" for the second and "already merged, use a PR of your own there; the permission below does not cover it" for the third, and points to `chorus_get_task` and the skill section

#### Scenario: A wake without delivery
- **WHEN** a wake has no `delivery`, or one with another mode, or one that can't be read
- **THEN** its prompt is the same as before `delivery` existed, alone and in a batch

#### Scenario: A reviewer who also has the task
- **WHEN** a wake in a session `review:task:<uuid>` carries `delivery`
- **THEN** its prompt is the same as without the field

#### Scenario: Two tasks of two ideas in one batch
- **WHEN** a batch holds events for two tasks whose ideas use different branches
- **THEN** each event's block names its own idea's branch

#### Scenario: A value with a line break or a backtick
- **WHEN** a branch name, a repository or an address has a line break, a space or a backtick followed by more text
- **THEN** the prompt shows the value up to that character, and has the same lines as for the clean value

#### Scenario: A value with text that shows nothing
- **WHEN** a branch name is followed by a sentence written in characters that show nothing, such as Unicode tag characters
- **THEN** the prompt shows the branch name alone, in all three runtimes

### Requirement: A coalesced batch is accounted as a single turn without stuck queued rows

A coalesced batch SHALL be reported as one running turn. The daemon SHALL emit an execution snapshot in which merged-away resources are no longer present as queued; the session-anchor running row SHALL be synthesized from batch attribution so server reconciliation clears merged-away execution rows.

With the exact-identity protocol, the daemon SHALL report the actual batch member turn UUIDs, the selected primary UUID and a stable admissionUuid retained across retries. On first admission the server SHALL atomically validate current authorization, each member's effective delivery target (its hard target when present, otherwise canonical session origin), same-session membership, unique identifiers and pending state, advance the primary to running, and settle only the other specified members as terminal merged. A retry with the identical persisted admission identity and members SHALL return the same still-valid running/merged outcome after rechecking authorization, effective targets and saved admission ownership, without further settlement. It MUST NOT admit arbitrary already-running work or settle an unrelated older pending turn. A rejected batch admission MUST NOT start model execution or partially settle members. Prompt-only events without a persisted turn SHALL NOT fabricate batch member identifiers or consume additional FIFO turns.

Batch recovery SHALL operate on already-materialized turn identities independently of notification `readAt`, archive state or unread-list windows. A notification without a turn SHALL NOT cause guessed or deferred batch members to be created by the daemon: a logged turn-materialization failure after notification persistence stays notify-only, and for `none` and `offline_pin` the server keeps the message and materializes one turn itself once the target is back (see cli-daemon, "Messages that find no online target are kept and delivered later"), which a batch then holds like every other materialized turn. A batch prompt that shows only the newest of several events SHALL keep the `missed` lists of all of them. Unique source-notification identity and per-turn hard target/runtime cwd SHALL remain intact. A same-UUID transport reconnect SHALL preserve an uncertain batch's token, members and captured admitting connection; a changed identity, conflict, shutdown or explicit interrupt SHALL cancel unstarted admission safely. Terminal settlement SHALL use immutable admission ownership rather than a later canonical session origin.

For legacy clients without the capability, the server SHALL retain the existing coalescedCount behavior: advance the oldest pending turn and settle the next count minus one pending turns by ascending seq. No notification outbox ownership or legacy-only visibility restriction SHALL be added to this compatibility path; ordinary MCP notification reads SHALL remain fully access-filtered under existing query semantics. The exact-identity guarantee SHALL NOT be attributed to that fallback. A turn absent from an identified batch, including one created after queue drain, SHALL survive for another batch. No new execution-status value is required.

#### Scenario: Merged-away queued resources clear from the UI
- **WHEN** four resources were shown queued for a session and they are coalesced into one running batch
- **THEN** the next execution snapshot no longer lists merged-away resources as queued and reconciliation shows one running entry without those leftover queued resources

#### Scenario: Coalesced-away pending turns are settled by count
- **WHEN** a legacy daemon without exact identity reports coalescedCount = N
- **THEN** the server advances the oldest pending turn and merges the next N minus one pending turns in that session, preserving legacy compatibility

#### Scenario: A turn arriving after the drain survives
- **WHEN** a notification creates a turn after the daemon drains its batch
- **THEN** that turn is not among the exact batch identifiers and MUST remain pending rather than being settled as merged

#### Scenario: Exact batch members exclude older missed work
- **WHEN** a batch contains known turns B and C but older pending A was never admitted to its queue
- **THEN** B and C alone SHALL be accounted for and A MUST remain untouched

#### Scenario: Invalid batch membership rejects atomically
- **WHEN** any exact member is unauthorized, belongs to another session or effective delivery target, is duplicated, or is no longer pending without a matching valid admission retry
- **THEN** the server MUST reject without partially advancing other members and the daemon MUST NOT execute that rejected batch

#### Scenario: Lost successful batch acknowledgment is recoverable
- **WHEN** admission commits a batch but its successful response is lost
- **THEN** an identical authorized retry MUST return that same batch result without separately replaying merged members
- **AND** unrelated older pending work MUST remain untouched

#### Scenario: Same-UUID reconnect during uncertain batch admission
- **WHEN** a transport reconnect registers the same connection UUID while batch admission is unresolved
- **THEN** the daemon SHALL retain the original token, primary and ordered members and retry without reporting a shutdown interruption
- **AND** it SHALL start the model at most once, only after confirmed admission

#### Scenario: Mixed batch includes another connection's hard-pinned turn
- **WHEN** B submits an exact batch containing A's materialized hard-pinned turn after the canonical session moves to B
- **THEN** admission SHALL reject atomically without executing or settling any member
- **AND** A's pending turn SHALL retain A's target and runtime cwd for authorized recovery

#### Scenario: Rejected batch retains a smaller pending subset
- **WHEN** exact multi-member admission receives 404/409 and a subsequent authoritative pending read contains a strictly smaller subset of those members
- **THEN** the daemon SHALL release only that subset's original local delivery ownership and submit survivors through fresh exact admission
- **AND** terminal, running or inaccessible members MUST NOT be executed or interrupted, and stale cleanup MUST NOT release a newer delivery

#### Scenario: Permanent rejection has no membership change
- **WHEN** authoritative pending reads still contain every member of a rejected batch
- **THEN** the daemon SHALL NOT retry the same rejected batch or hot-loop admission POSTs
- **AND** it MAY keep bounded periodic pending reconciliation to detect later membership changes; singleton permanent denials remain suppressed
