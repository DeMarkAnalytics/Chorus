# project-resource-graph Specification

## Purpose
TBD - created by archiving change add-project-resource-graph. Update Purpose after archive.
## Requirements
### Requirement: Per-project Graph navigation entry and route

The project left navigation SHALL include a "Graph" entry that links to a per-project route `/projects/[uuid]/graph`, alongside the existing Overview / Documents / Proposals / Tasks / Activity entries. The entry SHALL use a localized label (`nav.graph`) available in both `en` and `zh`, and the route SHALL be project-scoped, resolving the project from the `uuid` route param. The Graph entry SHALL show as active when the current path is the graph route.

#### Scenario: Graph entry appears in project nav

- **WHEN** a user views any page within a project
- **THEN** the left navigation shows a "Graph" entry linking to `/projects/<projectUuid>/graph`, localized per the active locale

#### Scenario: Graph route renders the project's graph

- **WHEN** a user navigates to `/projects/<projectUuid>/graph`
- **THEN** the graph view for that project renders and the "Graph" nav entry is shown active

### Requirement: Project resource aggregation across four entity types

The system SHALL provide a project-scoped aggregation that returns the project's Ideas, Proposals, Tasks, and Documents as graph nodes, and their relationships as typed graph edges, scoped strictly by company and project so no entity from another company or project is ever returned. Each node SHALL carry its UUID, entity type, title, and a **status value** describing the entity's state for display on the node. The status value SHALL be: for an Idea, its derived pipeline status (the same derivation the idea tracker uses, reflecting the idea's proposals and tasks, not merely its stored three-state value); for a Proposal, its lifecycle status; for a Task, its lifecycle status; for a Document, its document type (a Document has no lifecycle status). The status value SHALL be computed server-side from existing columns with no additional per-entity query (no N+1). Each edge SHALL carry a relationship kind of `derive`, `lineage`, or `depends`. An entity with no relationships SHALL still be returned as a standalone node. To keep the graph legible, a Proposal SHALL emit a `derive` edge to a Task only when that Task is a **root task** of the proposal — i.e. it has no dependency on another task within the same proposal; non-root tasks SHALL be reached only transitively through `depends` edges and SHALL NOT receive a direct Proposal→Task `derive` edge. A Proposal SHALL emit a `derive` edge to every Document it materialized.

#### Scenario: Aggregation returns the four entity types as nodes

- **WHEN** the aggregation runs for a project containing ideas, proposals, tasks, and documents
- **THEN** it returns one node per entity, each tagged with its type (`idea`, `proposal`, `task`, or `document`), title, and status value

#### Scenario: Node status reflects the entity's state per type

- **WHEN** the aggregation builds a node
- **THEN** an Idea node's status is its derived pipeline status (computed from its proposals and tasks), a Proposal node's status is its lifecycle status, a Task node's status is its lifecycle status, and a Document node's status is its document type

#### Scenario: Aggregation derives the three relationship kinds

- **WHEN** the aggregation runs for a project
- **THEN** it emits a `lineage` edge for each `Idea.parentUuid` link, a `derive` edge from an Idea to each Proposal whose inputs include that idea, a `derive` edge from a Proposal to each Document materialized from it and to each of its root Tasks, and a `depends` edge for each task dependency

#### Scenario: Proposal links only to its root tasks

- **WHEN** a proposal has materialized a task A with no dependency and a task B that depends on A
- **THEN** the aggregation emits a `derive` edge from the proposal to A but not to B, and B is reachable from A via a `depends` edge

#### Scenario: Aggregation is scoped to the company and project

- **WHEN** the aggregation runs for a project
- **THEN** every returned node and edge belongs to that project within the caller's company, and no entity outside that company or project is included

#### Scenario: Orphan entity appears as a standalone node

- **WHEN** a project contains an entity with no relationships to any other entity
- **THEN** the aggregation returns it as a node with no incident edges, still carrying its status value

### Requirement: Origins and independent expand and collapse

On initial load, the graph SHALL open with every node visible. An idea SHALL contain its
proposals and directly linked tasks. A proposal SHALL contain its tasks and
documents. A task SHALL follow its first same-container prerequisite in the
tree. Tasks with no container can form a chain together. A task with no
qualifying prerequisite SHALL appear under its own container, if it has one.
Within a placement cycle the oldest task SHALL fall back to its container.

A collapsed idea SHALL display a count of its proposals and directly linked
tasks. A collapsed proposal SHALL display a count of its tasks and documents.
Counts SHALL be independent of the type switches. Leaf nodes SHALL have no
expand affordance. Child ideas SHALL stay visible when their parent idea closes.

#### Scenario: Closing one source of a proposal

- **WHEN** a user closes one of a proposal's source ideas
- **THEN** the proposal remains visible under the first open source idea, while resources that only came from the closed idea hide

#### Scenario: All source ideas or the proposal are closed

- **WHEN** every source idea of a proposal is closed, or the visible proposal itself is closed
- **THEN** the proposal's tasks and documents hide until their container is visible and open again

#### Scenario: A project receives a new item during exploration

- **WHEN** a live update introduces a new node
- **THEN** it appears immediately unless its type is switched off or a closed container hides it, and existing closures are preserved

### Requirement: Type-based node styling and entity-type filtering

Every node SHALL encode its entity type by color. At 40% zoom and above, the node SHALL also display its type icon and label and a status indicator drawn from the node's status value. The status indicator SHALL show: for an Idea, Proposal, or Task, a label and color reflecting the entity's status; for a Document, a label and color reflecting its document type. The status indicator's labels and colors SHALL reuse the application's existing status/type vocabulary (the idea tracker's pipeline-status labels and colors for Ideas; the established proposal, task, and document-type labels and colors for the others) so a node reads consistently with the rest of the app. The status indicator SHALL be placed so it does not overflow the card or obscure the node's title (a long label may be truncated). The graph SHALL provide a filter that toggles the visibility of each of the four entity types.

#### Scenario: Node shows type and status

- **WHEN** the graph renders a node at 40% zoom or above
- **THEN** the node shows a type-specific color, icon, and label, plus a status indicator whose label and color reflect the entity's status (or, for a Document, its document type)

#### Scenario: Status indicator updates live on entity change

- **WHEN** an entity shown in the graph changes status (for example a task moves to done, or a proposal is approved) while a user has the graph open
- **THEN** the affected node's status indicator updates without a manual page refresh

#### Scenario: Filtering hides a node type

- **WHEN** a user toggles off an entity type in the filter
- **THEN** nodes of that type are hidden and each visible descendant connects to its next visible ancestor, if any. With proposals hidden, a task or document can connect to every visible source idea of its proposal. Re-enabling the type restores its open nodes

### Requirement: Agent-presence node highlighting

A graph node SHALL highlight in real time when any agent operates on its corresponding entity, reusing the existing per-entity presence signal and presence indicator. A node being viewed by an agent SHALL be highlighted with the read (dashed) treatment; a node being mutated by an agent SHALL be highlighted with the write (solid) treatment; when both occur for a node, the write treatment SHALL take precedence. The highlight SHALL identify the acting agent. When no agent is operating on an entity, its node SHALL show no presence highlight. The highlight SHALL apply in the canvas rendering.

#### Scenario: Viewing agent highlights a node with the read treatment

- **WHEN** an agent performs a read operation on an entity shown in the graph
- **THEN** that entity's node is highlighted with the read (dashed) treatment and identifies the acting agent

#### Scenario: Mutating agent highlights a node with the write treatment

- **WHEN** an agent performs a write operation on an entity shown in the graph
- **THEN** that entity's node is highlighted with the write (solid) treatment and identifies the acting agent

#### Scenario: Highlight clears when presence ends

- **WHEN** no agent has operated on an entity within the presence signal's active window
- **THEN** that entity's node shows no presence highlight

### Requirement: Live structural updates on entity changes

The graph SHALL update its structure in real time as the project's entities
change, reusing the same project-scoped realtime delivery it uses for presence,
without requiring a manual page refresh. When an entity is created, deleted, or
updated, or when a dependency or lineage relationship changes, the graph SHALL
add, remove, or update the corresponding nodes and edges. On such an update, the
graph SHALL recompute the deterministic tree layout and animate surviving nodes
to their new positions (rather than re-randomizing or re-simulating), and SHALL
preserve the user's current expand/collapse state where the affected subtree is
still present. This live structural update SHALL be distinct from presence
highlighting, which changes only a node's highlight and not the set of nodes and
edges.

#### Scenario: New entity appears in the graph live

- **WHEN** an entity relevant to the project is created while a user has the graph open
- **THEN** a corresponding node (and any new connectors) appears in the tree without a manual refresh, and surviving nodes animate to their recomputed positions

#### Scenario: Deleted entity disappears from the graph live

- **WHEN** an entity shown in the graph is deleted
- **THEN** its node and incident edges are removed from the tree without a manual refresh, and the remaining nodes animate to their recomputed positions

#### Scenario: Dependency change updates edges live

- **WHEN** a task dependency is added or removed, or an idea is reparented
- **THEN** the graph updates the affected `depends` or `lineage` edges (and any Proposal→root-task `derive` connector that changes as a result) without a manual refresh

### Requirement: Node click opens a reused side panel

Clicking a node SHALL open its detail view. An Idea node SHALL open the existing Idea detail panel; a Task node SHALL open the existing Task detail panel; a Proposal node with a source idea SHALL open the idea tracker focused on its Proposal tab; a Proposal without a project-local source idea SHALL open its own proposal page; a Document node SHALL open the existing standalone Document panel. The graph SHALL remain mounted while the panel is open so exploration can continue, and the selected node SHALL retain a selection indication.

#### Scenario: Clicking an Idea node opens the Idea panel

- **WHEN** a user clicks an Idea node
- **THEN** the existing Idea detail panel opens for that idea while the graph stays mounted

#### Scenario: Clicking a Proposal with a project-local source idea

- **WHEN** a user clicks a Proposal that has a project-local source idea
- **THEN** the idea tracker opens focused on that source idea’s Proposal tab

#### Scenario: Clicking a Proposal without a project-local source idea

- **WHEN** a user clicks a Proposal that has no project-local source idea
- **THEN** the proposal page opens

#### Scenario: Clicking a Task node opens the Task panel

- **WHEN** a user clicks a Task node
- **THEN** the existing Task detail panel opens for that task while the graph stays mounted

#### Scenario: Clicking a Document node opens the Document panel

- **WHEN** a user clicks a Document node
- **THEN** the existing standalone Document panel opens for that document while the graph stays mounted

### Requirement: Mind-map placement, connectors, and camera

The graph SHALL render a deterministic horizontal forest on every viewport.
Ideas and roots with children SHALL stack vertically. Single non-idea roots
SHALL occupy a grid below the chains with comparable spacing and stable order
across viewport sizes. The viewport SHALL fit the entire graph at first paint
and following Expand all or Collapse all. Live updates SHALL preserve the view.
The toolbar SHALL offer Expand all when anything is closed and Collapse all
when everything is open.

The camera SHALL support pointer and touch pan and zoom. All incremental zoom
controls SHALL use the smaller of 20% and the fit scale as the minimum and 250%
as the maximum. When a layout change leaves the camera below its new minimum,
wheel and button zoom-out SHALL preserve the current scale, and zoom-in SHALL
increase it by the usual step until the normal bounds apply. Pinch SHALL use
the smaller of its starting scale and the graph's minimum as its lower bound.
Below 40%, cards SHALL render as plain blocks in their type colors. Read and
write highlights SHALL remain visible. Agent names SHALL use legible labels
where they fit clear of cards and other names.
Lines SHALL stay at least 1 px wide in screen space. A double-tap zoom-in SHALL
reach at least 40%.


#### Scenario: Several source ideas

- **WHEN** a proposal has multiple project-local source ideas
- **THEN** the graph renders one proposal card and a solid directional connector from each visible source idea, including the secondary sources

#### Scenario: Dependencies that do not determine placement

- **WHEN** a task waits for a task outside its container or has an additional prerequisite in its own container
- **THEN** the waiting link between visible endpoints is a straight dashed orange arrow toward the waiting task, behind the cards, at 60% opacity. It strengthens to full opacity when either endpoint is hovered or selected

#### Scenario: Directional highlighting

- **WHEN** a card is hovered or selected
- **THEN** the card, its upstream origins and its downstream results stay highlighted. Sibling branches and tasks from another container connected only through waiting links stay dim. A clicked proposal remains the highlighted card while its idea panel is open

### Requirement: Proposal draft counts

The service SHALL count task and document drafts for proposals in draft or
pending status within the requested company and project, without selecting
draft contents. Null and non-array draft data SHALL count as zero. A proposal
card SHALL show nonzero counts in a compact dashed pill beside its title
without changing card dimensions or suppressing its expand affordance.

### Requirement: Desktop hover tooltip previewing a node's title and status

On the canvas rendering of the resource graph, hovering a node with a pointer SHALL, after a short delay, display a tooltip anchored beside that node's card showing the entity's full (untruncated) title. Because the node card itself already shows the entity's status, the tooltip SHALL NOT show a status badge — its sole purpose is to reveal the full title that the card may truncate. The tooltip SHALL be anchored to the node card (not tracking the cursor), SHALL NOT occlude the hovered card, SHALL disappear when the pointer leaves the node, and SHALL NOT interfere with the existing hover lineage-highlight or with clicking a node. The title shown by the tooltip SHALL come from data already present in the graph payload, so the tooltip SHALL NOT issue a per-entity network request on hover. Because it is driven by a hovering pointer, the tooltip appears only on a device with a mouse; on a touch device, where there is no hover, the tooltip SHALL NOT appear, and a tap SHALL instead open the node's side panel so the full title is read there. All user-facing text in the tooltip SHALL be localized in all supported locales.

#### Scenario: Hovering a node shows its full title

- **WHEN** a user hovers a node on the graph canvas with a pointer and pauses briefly
- **THEN** a tooltip appears beside that node's card showing the entity's full, untruncated title and no status badge

#### Scenario: Tooltip does not fetch on hover

- **WHEN** a user hovers nodes on the graph canvas
- **THEN** no per-entity detail network request is issued for the tooltip (the title is taken from the already-loaded graph payload)

#### Scenario: Tooltip clears on mouse-out and does not block interaction

- **WHEN** the pointer leaves the hovered node
- **THEN** the tooltip disappears, and while shown it neither occludes the hovered card nor intercepts clicks intended for the canvas

#### Scenario: Tooltip does not appear on touch

- **WHEN** the graph is used on a touch device, where there is no hover
- **THEN** no hover tooltip is shown, and tapping a node opens that entity's side panel instead

### Requirement: Node search with highlight, dim, and auto-expand to matches

The resource-graph view SHALL provide a search input that filters nodes by a case-insensitive substring match on the node title only (not on type or status text, and not fuzzy). As the query changes, the graph SHALL keep every matching node at full opacity, SHALL dim every non-matching node using the same dim treatment the hover lineage-highlight uses, and SHALL automatically expand the ancestor hubs (the matching node's idea and, where applicable, its proposal) so that every match becomes visible even when it was hidden under a collapsed hub. Matching SHALL be restricted to entity types currently visible under the type filter, so a filtered-out type produces no matches, and search SHALL NOT change the type-filter selections. The title used for matching SHALL come from data already present in the graph payload, so search SHALL NOT issue any per-entity or backend search request. When the query is empty or blank the graph SHALL behave as if no search is active (all nodes at normal opacity, no forced expansion). All user-facing search text SHALL be localized in all supported locales.

#### Scenario: Typing a query highlights matches and dims the rest

- **WHEN** a user types a query that matches one or more node titles
- **THEN** the matching nodes stay at full opacity, every other node is dimmed, and the ancestor hubs of each match are expanded so the matches are visible

#### Scenario: Match is case-insensitive substring on title only

- **WHEN** a user types a query in any letter case
- **THEN** a node matches when its title contains the query as a case-insensitive substring, and a node does not match merely because the query appears in its type or status text

#### Scenario: Search does not query the backend

- **WHEN** a user types or edits the query
- **THEN** matching is computed from the already-loaded graph payload and no per-entity detail request or backend search request is issued

#### Scenario: Search respects the type filter

- **WHEN** a type is toggled off in the filter and the query would match a node of that type
- **THEN** that node does not count as a match and the type-filter checkboxes are left unchanged by the search

#### Scenario: Clearing the query returns to the unsearched view

- **WHEN** the query becomes empty or blank
- **THEN** all nodes return to normal opacity and no node is dimmed by search

### Requirement: Hover lineage-highlight takes over during an active search

While a search is active, the hover (and selection) lineage-highlight SHALL take precedence over the search highlight. When the user hovers a node during an active search, the graph SHALL light that node's full upstream-and-downstream lineage and dim everything else — including other search matches — exactly as it does without a search; the search match set SHALL drive node opacity when no node is hovered and no selected node has an open panel. The current-match navigation cursor SHALL NOT trigger the lineage-highlight, so stepping through matches does not light up a match's ancestors and descendants.

#### Scenario: Hovering during search lights only the hovered node's lineage

- **WHEN** a search is active and the user hovers a node
- **THEN** only that node's upstream and downstream lineage is highlighted and everything else is dimmed, including other matches

#### Scenario: Matches drive opacity only when nothing is hovered

- **WHEN** a search is active and the pointer is not over any node
- **THEN** the matching nodes are highlighted and non-matching nodes are dimmed

#### Scenario: Stepping to a match does not light its lineage

- **WHEN** the user navigates to a match via the previous/next controls
- **THEN** the current match is indicated and centered but its ancestors and descendants are not lineage-highlighted

### Requirement: Match count and previous/next navigation centered on each match

The search controls SHALL display a match count and SHALL support stepping through matches. The controls SHALL show the current position and total number of matches (for example `3 / 12`), and SHALL provide previous and next actions that move a current-match cursor through the matches in their top-to-bottom reading order, wrapping around from the last match to the first and from the first to the last. Pressing Enter in the search input SHALL step to the next match and pressing Shift+Enter SHALL step to the previous match, using the same wrap-around cursor as the previous/next actions; this key handling SHALL be suppressed while an IME composition is in progress so confirming a candidate word does not advance the match. Activating a match as current SHALL bring it into view by centering the camera on that node; because the graph renders as a canvas on all viewports, camera centering is the single bring-into-view behavior. The current match SHALL receive a distinct visual indication separate from the plain-match highlight and from the selection indication. Recentering the camera in response to query edits SHALL be debounced so the view does not jump on every keystroke.

#### Scenario: Count shows current position and total

- **WHEN** a search has one or more matches
- **THEN** the controls show the current match position and the total match count, and a current match is indicated distinctly

#### Scenario: Next and previous step with wrap-around

- **WHEN** the user activates next on the last match, or previous on the first match
- **THEN** the cursor wraps to the first match (for next) or the last match (for previous), and the newly current match is brought into view and centered

#### Scenario: Enter and Shift+Enter step through matches

- **WHEN** the user presses Enter (or Shift+Enter) in the search input while not composing with an IME
- **THEN** the current-match cursor advances to the next match (or the previous match for Shift+Enter) with the same wrap-around and brings the new current match into view

#### Scenario: Enter during IME composition does not advance

- **WHEN** the user presses Enter to confirm an IME candidate word in the search input
- **THEN** the match cursor does not advance (the key handling is suppressed while composing)

#### Scenario: Current match is centered on the canvas

- **WHEN** a match becomes the current match
- **THEN** the canvas centers the camera on that node so it is brought into view

#### Scenario: Empty result shows a no-matches hint and disables stepping

- **WHEN** a query matches no nodes
- **THEN** the controls show a localized no-matches hint, the count shows zero, the previous/next actions are disabled, and all nodes remain at normal opacity (the tree is not dimmed)

### Requirement: Touch pinch, double-tap, and drag gestures on the canvas

The canvas mind-map SHALL be zoomable and pannable by touch on a touch device, reusing the same view transform (scale plus translation) and the same zoom clamp the mouse-wheel path uses. A two-finger pinch SHALL zoom the tree — spreading the fingers zooms in and pinching them together zooms out — anchored on the midpoint between the two touch points so the graph point under that midpoint stays under it during the gesture; while the two fingers move, the tree SHALL also pan to follow the midpoint, giving a map-like feel where the graph both scales and moves with the fingers. A double-tap SHALL zoom in centered on the tapped point, and a subsequent double-tap SHALL reset the zoom, so a double-tap toggles between a zoomed-in view and the fit view. A single-finger drag SHALL pan the tree as it does today. Pinch zoom SHALL follow the shared camera zoom bounds, including the transition when a layout change raises the minimum. These touch gestures SHALL NOT change the existing mouse behavior (wheel zoom, drag pan) on a pointer device.

#### Scenario: Two-finger pinch zooms around the midpoint

- **WHEN** a user places two fingers on the canvas and spreads them apart or pinches them together
- **THEN** the tree zooms in or out around the midpoint between the fingers, using the shared camera zoom bounds

#### Scenario: Pinch follows the two-finger midpoint

- **WHEN** a user moves two fingers across the canvas during a pinch
- **THEN** the tree pans to follow the midpoint of the two fingers while zooming, giving a map-like combined zoom-and-move

#### Scenario: Double-tap zooms in and toggles back

- **WHEN** a user double-taps a point on the canvas
- **THEN** the view zooms in centered on that point, and a further double-tap resets the view to the fit zoom

#### Scenario: Single-finger drag still pans

- **WHEN** a user drags with one finger on the canvas
- **THEN** the tree pans, unchanged from the existing single-pointer pan behavior

#### Scenario: Mouse behavior is unchanged

- **WHEN** a user uses a mouse wheel or a drag on a pointer device
- **THEN** zoom and pan behave exactly as they did before the touch gestures were added

### Requirement: Collapsible control panel on narrow viewports

The graph's control panel (the top-right card holding the node-search input, the entity-type filter, and the expand-all / collapse-all action) SHALL, on a narrow (mobile) viewport, collapse by default to a single compact control (an icon button) so it does not obscure the canvas, and SHALL expand to reveal the full panel only when the user activates that control. On a wide (desktop) viewport the panel SHALL remain shown as it is today. When expanded on a narrow viewport the panel SHALL offer all the same controls (search, type filter, expand / collapse-all) as the desktop panel, and the user SHALL be able to collapse it again. Collapsing or expanding the panel SHALL NOT change the search query, the type-filter selections, or the expand / collapse state of the tree.

#### Scenario: Panel is collapsed to an icon on a narrow viewport

- **WHEN** a user opens the graph view on a narrow (mobile) viewport
- **THEN** the control panel is collapsed to a single compact control that does not obscure the canvas

#### Scenario: Activating the control expands the full panel

- **WHEN** a user activates the collapsed control on a narrow viewport
- **THEN** the full panel opens with the search input, the type filter, and the expand / collapse-all action, and the user can collapse it again

#### Scenario: Desktop panel is unchanged

- **WHEN** a user opens the graph view on a wide (desktop) viewport
- **THEN** the control panel is shown expanded as before, not collapsed to an icon

#### Scenario: Toggling the panel preserves state

- **WHEN** a user collapses or expands the panel while a search query, a type-filter change, or a tree expansion is active
- **THEN** the query, the filter selections, and the tree expand / collapse state are all preserved

### Requirement: Clearing search preserves search-expanded nodes

When a search ends, the graph SHALL keep every currently expanded node expanded — including hubs that were auto-expanded to reveal matches — rather than collapsing back to the pre-search layout. Clearing the query (via the clear control, the Escape key, or the query becoming blank) SHALL clear only the pure-search visual state — the match highlight, the non-match dim, the match count, and the current-match navigation cursor — and SHALL NOT collapse any expanded hub. The graph SHALL NOT snapshot the pre-search expand state and SHALL NOT restore it on exit. Auto-expansion during a search SHALL continue to only add expanded hubs and SHALL never collapse a hub the user had expanded.

#### Scenario: Cleared search keeps the nodes it expanded

- **WHEN** a search auto-expanded hubs to reveal matches and the user then clears the query
- **THEN** those hubs stay expanded and the located branches remain visible, rather than collapsing back to the pre-search layout

#### Scenario: Clearing search removes only the search visual state

- **WHEN** the user clears the query
- **THEN** the match highlight, the non-match dim, the match count, and the current-match cursor are removed, while the expand / collapse state of every node is left unchanged

#### Scenario: Manual collapse still works after clearing

- **WHEN** the user clears a search and then collapses a hub that had been expanded to reveal a match
- **THEN** that hub collapses normally, because expansion is now ordinary user-controlled state with no search snapshot overriding it

### Requirement: Trackpad two-finger pan and pinch-zoom on the canvas

The canvas mind-map SHALL use a deterministic wheel model in which a wheel event over the canvas ALWAYS zooms the tree around the cursor, at any scroll speed and with no modifier key required, and SHALL NOT infer the pointing device or pan in response to a wheel. Because a browser reports a trackpad pinch as a wheel event, a trackpad pinch SHALL therefore also zoom. Zooming SHALL reuse the existing view transform and SHALL follow the shared camera zoom bounds. Panning SHALL be available through dragging (the existing single-pointer drag-to-pan), not through the wheel. While the pointer is over the canvas, the graph SHALL prevent the browser's default page scroll so the page does not move while zooming. These wheel changes SHALL NOT alter the existing touch gestures (two-finger pinch, double-tap, single-finger drag) or the single-pointer drag-to-pan behavior.

#### Scenario: Plain mouse wheel zooms the tree at any speed

- **WHEN** a user scrolls a plain mouse wheel (no modifier) over the canvas, whether slowly or quickly
- **THEN** the tree zooms around the cursor (scrolling up zooms in, down zooms out), the browser page does not scroll, and the tree does not pan

#### Scenario: Trackpad pinch zooms around the cursor

- **WHEN** a user performs a pinch gesture on a trackpad over the canvas (reported by the browser as a wheel event)
- **THEN** the tree zooms in or out around the cursor position, using the shared camera zoom bounds

#### Scenario: Panning is via drag, not the wheel

- **WHEN** a user wants to pan the tree
- **THEN** they drag with a single pointer (the wheel never pans), and the drag-to-pan behaves exactly as before

#### Scenario: Existing touch and drag behavior unchanged

- **WHEN** a user uses a two-finger touch pinch, a double-tap, a single-finger touch drag, or a single-pointer mouse drag on the canvas
- **THEN** those gestures behave exactly as they did before the wheel model changed

### Requirement: Follow a single resource chain

The Project Graph SHALL offer **Show only this chain** in a localized bottom
bar for the current selection or search match, whichever was chosen most
recently. The bar SHALL name the item and show the full draft counts for a
proposal with drafts. With a search match, Tab from the search field SHALL
focus the chain action. The next forward Tab SHALL continue through the search
controls. A proposal with no project-local source idea remains
available for chain selection through search, since its card opens its standalone
detail page on click.

A chain SHALL show the chosen item, everything it came from, and everything
derived from it. A proposal reaches all its source ideas when tracing upward.
A task follows every prerequisite and dependent that shares its proposal or
idea, or that also has no container when the task is loose. A wait between
different containers SHALL NOT pull the other task into the chain. A node
included only as an ancestor SHALL NOT bring its other branches into the chain.

Entering the chain SHALL open its ideas and proposals and fit its cards to the
space above the measured top edge of the bar. The type switches and individual
expand controls SHALL remain available. Search SHALL match within the chain.
The bar SHALL keep naming the original item as the user selects other cards,
and **Show all** SHALL restore the full graph scope and fit it again. Those
fits SHALL take precedence over pending search centering.

#### Scenario: A shared proposal appears under the idea whose chain is open

- **WHEN** the user follows the second source idea of a proposal from two ideas
- **THEN** the proposal appears under that idea, and the first source idea and its line are absent unless they independently belong to the selected chain

#### Scenario: Closing the side panel leaves the selection available

- **WHEN** a user selects a card and closes its detail panel
- **THEN** the bar remains available and the card keeps its ring and emphasized lines without selection dimming
- **WHEN** the user clicks or taps empty canvas
- **THEN** the card selection is cleared

#### Scenario: Live updates keep the chain current

- **WHEN** a live update changes what belongs to the chain
- **THEN** the graph updates its cards and lines while preserving the camera
- **WHEN** that update deletes the chain's original item, or the user switches projects
- **THEN** the graph returns to the full scope and fits it

### Requirement: On-screen zoom and fit controls on the graph canvas

The graph canvas SHALL present an on-screen control cluster offering zoom-in, zoom-out, and fit-to-view (reset) actions, so a user can change the zoom and re-frame the whole tree without relying on any trackpad gesture, mouse wheel, or modifier key. Zoom-in and zoom-out SHALL step the zoom by a fixed factor centered on the viewport, using the shared camera zoom bounds. Fit-to-view SHALL re-frame the entire tree centered in the viewport, using the same fit computation the first-load fit and the double-tap reset use. Each control SHALL carry an accessible label and a tooltip, and all of its user-facing text SHALL be internationalized in all supported locales. The control cluster SHALL be hidden when the graph is empty (there is nothing to zoom or fit).

#### Scenario: Zoom-in and zoom-out buttons change the zoom

- **WHEN** a user clicks the zoom-in or zoom-out control
- **THEN** the tree zooms in or out by a fixed step centered on the viewport, using the shared camera zoom bounds

#### Scenario: Fit control re-frames the whole tree

- **WHEN** a user clicks the fit-to-view control
- **THEN** the view re-frames the entire tree centered in the viewport, matching the first-load fit

#### Scenario: Controls are accessible and localized

- **WHEN** the control cluster is shown
- **THEN** each button exposes an accessible label and a tooltip whose text is internationalized in all supported locales

#### Scenario: Controls hidden when the graph is empty

- **WHEN** the project has no Ideas, Proposals, Tasks, or Documents to graph
- **THEN** the zoom/fit control cluster is not shown

### Requirement: Idea nodes SHALL display frontend-derived daemon session activity

An Idea node in the project resource graph SHALL render a distinct animated running treatment while the shared frontend session-activity state contains at least one active session for that Idea. The treatment SHALL remain visually distinct from the node's lifecycle badge and generic read/write agent-presence ring. Hovering or focusing it SHALL disclose each active session's Agent avatar, identity, and CWD. One session SHALL navigate directly to its exact conversation while preserving agent/CWD focus; several sessions SHALL display a count and chooser. Its hit region SHALL NOT replace the existing card-body Idea-panel action or expand/collapse affordance. Start and end events SHALL update the treatment without a resource-graph refetch.

#### Scenario: Active Idea node is visually distinct

- **WHEN** an Idea has one or more frontend-derived active daemon sessions
- **THEN** its node shows a running treatment in addition to lifecycle and generic presence visuals

#### Scenario: One active session opens its exact conversation

- **WHEN** an Idea node has exactly one active session and the user activates its running treatment
- **THEN** daemon chat opens that session's transcript with its agent/CWD focus and the Idea side panel does not also open

#### Scenario: Multiple graph sessions are selectable

- **WHEN** an Idea node has multiple active sessions
- **THEN** the treatment shows their count, hover or focus lists every Agent avatar and location, and the chooser opens the selected conversation

#### Scenario: Existing node interactions remain intact

- **WHEN** the user activates the Idea card body or expand affordance outside the running-treatment region
- **THEN** the graph performs its existing Idea-panel or expand/collapse behavior

#### Scenario: Session events update the node without graph refetch

- **WHEN** the frontend receives `session_started` or `session_ended` for an Idea
- **THEN** the graph adds, updates, or removes the running treatment from shared client state without fetching the resource graph again

#### Scenario: Non-running state does not animate the node

- **WHEN** an Idea has no running session activity tokens
- **THEN** its graph node shows no daemon-running treatment even if an agent is online or the session is idle, queued, ended, or interrupted
