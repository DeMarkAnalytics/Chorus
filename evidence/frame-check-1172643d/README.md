# Converted frames: the page for BillW

Task [1172643d](http://aluminum-falcon:8637/projects/e24293cd-260a-42f2-8bd4-5e35ad299bd0/tasks/1172643d-54ed-439f-b551-22f247b12e74). Every frame that moves to OpenPencil was converted, drawn from the converted documents and looked at.

- **Design file:** `docs/design.pen` at `demark/main` `5971ece8`, last changed by `ac0ade06` (Chorus#205; git blob `f75a8ac3`, SHA-256 `13ba809d…d9714c94`). This task does not change the file.
- **Frame list:** `scripts/design/frame-map.json` on `demark/main`, with Chorus#199 and Chorus#205 merged. **251 items move** and 25 are archived. The task text says 234 of 259; the file has grown to 276 items since.
- **Code:** the pictures were drawn with `23663c45` (Chorus#222, OpenPencil 0.19.0, with the repairs from this task). UI Kit version `84a4fbe5…`.
- **Head of the PR:** `8968e56d`, four commits later. In my runs it writes the same nine area files, byte for byte, and the same UI Kit version, so the pictures and the result stand for the head.
  - The task reviewer converted twice at the head and drew all 250 pictures again: every picture is identical to mine.
  - In one of the reviewer's two runs `projects.fig` came out one byte longer, with the same layers and the same pictures. So for the move, compare pictures or layers, not file hashes.
- **Result:** 232 ok, 19 flagged. The full list is in [frames.md](frames.md).
  - Until 13:19Z on 2026-12-25 this page said 242 ok and 9 flagged. Bob then ruled that a frame is flagged when a person would see it as broken, even if the cause is already in `design.pen`. Ten frames went from ok to flagged under that rule. No frame changed, and neither did the convert script.
- **Added by Chorus#205:** six frames and one note. I looked at them after it merged; all seven are ok. See "New from Chorus#205" below.

These pictures come from OpenPencil's own drawing code run without a browser. I did not compare them with Pencil: no Pencil pictures exist on this machine, and the task says not to open Pencil.
The only older pictures of these frames here are my own rough HTML drawings of four Designs panel frames from 22 December (commit `f390c215`, "Not rendered by the pen.dev app"). They say nothing about how Pencil draws a frame, and I did not use them.

**Correction.** The first version of this page said 55 frames had a hidden border, about 110 borders. That count was wrong. It also counted sides that have no border and borders drawn outside the frame. The right count is 72 borders in 37 frames. Bob then decided to repair them in the convert script, and 69 of the 72 are now shown.

## Still flagged (19 frames)

Groups 1 to 4 are the nine frames flagged before. Groups 5 to 8 are the ten added under Bob's rule; in all ten the cause is already in `design.pen`, and the conversion draws what the file says. Each heading says which it is.

### 1. A black border from design.pen now shows (1 frame, already in design.pen)

`dtZLz`, around the "New Idea" button. In `design.pen` the wrapper `titleActions` (`MWpP4`) has a grey fill and a black 1 px border, which look like leftover default styles. Before the border repair the button covered both. Now the border is drawn, as the data says. The convert script follows the data, so it can't tell this border from a wanted one.

**Decided by Bob:** it is cleaned up in OpenPencil during the move, as a step of the move task `4413a4b4`, right after the upload and before the final look. The step removes the black border and the "border takes room" setting from `MWpP4`, and the grey fill from both wrappers named `titleActions` (`MWpP4` and `1iywl` inside it). `design.pen` stays as it is. Until then the frame stays flagged.

![Black border](flagged-source-border.png)

### 2. Part of a border is still under a layer (3 frames, conversion)

`ZzMh5`, `alo10194`, `alo20194`. A small layer lies over a short piece of a border, in frames that place their layers by hand. Bob's rule for these: where only part of a side is covered, leave it.

- `ZzMh5`: the zoom buttons cover 32 px of the graph canvas border, at the bottom left.
- `alo10194` and `alo20194`: the "Stale" badge covers 22 px of the scrolled table's right border.

![Part of a border](flagged-border-part.png)

### 3. Layers that share a row get different widths (2 frames, conversion)

`0tGWE` and `qfhar`. Layers that all fill a row should get equal widths. OpenPencil gives a layer with padding or content more. The difference is 40 px in `0tGWE` and 28 px in `qfhar`. The convert script can't set this.

![Unequal widths](flagged-split.png)

### 4. The hourglass is not drawn (3 frames, conversion)

`9jqTL`, `dz0pd`, `i1Pnf`: the text "⏳ pending". My pictures are made without a browser, and there OpenPencil drew no emoji at all in my tests. In the editor the browser draws emoji. So this may be fine in the editor. **Please look at one of these frames after the upload.**

![Hourglass](flagged-hourglass.png)

### 5. Activity text over the Comments (3 frames, already in design.pen)

`1wqLo`, `SSZxp` and `x6xsNh`: the task panel. The two Activity rows are drawn over the Comments, text over text.

- **Cause:** in `design.pen` the panel is 900 px high and its content needs about 100 px more. The Activity section is set to take the room that is left, and none is left: it gets 1 px (6 px in `SSZxp`) where its two rows need 100, and they run on over the Comments.
- **Not known:** how Pencil drew these frames. The file asks for more than fits, so something overlaps or is cut in any drawing.
- **Decided by Bob:** during the move, together with `dtZLz`, the three frames are made taller in OpenPencil until both Activity rows fit above the Comments. Nothing else in them changes.

![Activity rows over the Comments in 1wqLo](overfull-1wqLo.png)

### 6. Text runs out of its box (4 frames and a second reason for `qfhar`, already in design.pen)

In each case the text has no width of its own in `design.pen`, so it stays on one line however long it is. The box around it is narrower.

- `bH79n`: the three notification descriptions run out of the panel on the right, the longest by about 180 px.
- `gKGZ6`: two lines of the install guide are 67 and 38 px wider than their box, and both run past the card's right edge.
- `SEU2G`: the line under "Permissions" is 66 px wider than its box and runs about 40 px out of the modal. The modal is also taller than its screen, as in group 7.
- `zMQTC`: "· offline 14m" runs under the "Queue" button and reads "· offli".
- `qfhar` (flagged in group 3 already): in the dark tooltip, "Session: frontend-worker" is cut at the tooltip's edge and reads "Sess".

**Decided by Bob:**
- During the move, the six texts in `bH79n`, `gKGZ6` and `SEU2G` get the width of their box in OpenPencil, so that they wrap. Nothing else changes. If a frame then no longer fits, it stays as it was and stays flagged.
- `zMQTC` and `qfhar` get no fix and stay flagged. More room or a shorter text is a design choice for you.

![Descriptions run out of the panel in bH79n](flagged-text-out-bH79n.png)

![Two lines run past the card in gKGZ6](flagged-text-out-gKGZ6.png)

![A line runs out of the modal in SEU2G](flagged-text-out-SEU2G.png)

![Text under the Queue button in zMQTC](flagged-text-covered-zMQTC.png)

![Tooltip text cut in qfhar](flagged-tooltip-qfhar.png)

### 7. A modal taller than its screen (2 frames, and `SEU2G` from group 6, already in design.pen)

`GzE00` and `g9xEOQ`. The modal is 1041 px high and its screen is 820 px (`GzE00`) or 900 px (`g9xEOQ`). The modal is centred, so its title and its buttons lie outside the screen, above and below. All text can be read. I flagged these because the modal sticks out at the top as well, which a scrolled page does not do. **Decided by Bob:** the flags stand and nothing is fixed. `SEU2G` keeps this flag after its text is fixed.

![The Create Agent modal sticks out of its screen in GzE00](flagged-modal-GzE00.png)

### 8. Background cards collapsed to a line (1 frame, already in design.pen)

`DIpir`, the global search. Behind the search box, the two project cards of the dimmed page are drawn as a thin line with their text beside it. In `design.pen` the layer that holds them, `Background Content`, has the size 0 by 0 (`fill_container(0)`), and its cards take their width from it. The search box itself is right. **Decided by Bob:** the flag stands and nothing is fixed.

![Collapsed cards behind the search box in DIpir](flagged-collapsed-DIpir.png)

### Looked at again and still ok

These also have a layer larger than its parent, and stay ok:

- `Dl2RB`, `wQEqV`, `CMb57`: the content continues below the visible screen, as on a scrolled page.
- `Moiwv`: the third question card continues under the bar at the bottom. No text is covered.
- `iuiL000`, `iuiD000`: the last tab reaches 11 px past the tab bar. The word "Activity" is complete.
- `l5X47`, `WbKBY`: the text is cut on purpose ("Show more", and a frame that shows how long paths are shortened).
- `intgL232`, `intgD232`, `intgKL215`, `intgKD215`: one help line is 5 px wider than its field and stays inside its card.
- `DRY0i`: 1.7 px, nothing to see.

## Fixed in the convert script (49 frames, looked at again)

After all repairs, 49 pictures changed. The other 195 are the same as before the repairs, pixel for pixel. These counts are for the 244 items of the first look; the seven items from Chorus#205 were looked at once, with the repairs in place.

The review of Chorus#222 added fixes for cases today's file does not have (commits after `64bb241e`). They change no picture: all 243 pictures of the earlier items are the same file as before, byte for byte.

| Cause | Frames |
|---|---|
| A border was under the frame's own layers (35 frames, 69 borders) | `2ROTz`, `3UHVK`, `BX3LB`, `GzE00`, `SEU2G`, `Vz82G`, `ZzMh5`, `bH79n`, `dsgnD000`, `dsgnL000`, `dtZLz`, `g9xEOQ`, `iVp8a`, `intgD232`, `intgKD215`, `intgKL215`, `intgL232`, `isowsDF00`, `isowsDN00`, `isowsLF00`, `isowsLN00`, `jziY2`, `pdwD000`, `pdwL000`, `pmc5L`, `qpD0031`, `qpL0031`, `qrD0067`, `qrL0067`, `rHUWU`, `slhl0001`, `slhl0100`, `tOQ05`, `vJtrO`, `zMQTC` |
| A `line` layer was read as an empty frame, so the graph edges were gone | `3UHVK`, `ZzMh5` |
| Underline was left out. OpenPencil's reader says Pencil did not draw it either; the data asks for it | `pvfsLND0`, `pvfsLFD0`, `pvfsLP00`, `pvfsLPW0`, `pvfsDND0`, `pvfsDFD0`, `pvfsDP00`, `pvfsDPW0` |
| `▸ ▾ ◉` came out as empty boxes: no loaded font has them | `gKGZ6`, `teamsUi71`, `teamsUi142`, `projectTeamLight`, `projectTeamDark` |
| A panel that fills a frame with no height got 100 px | `vJtrO` |
| A row lost its gap | `Vz82G` |
| A bar stretched along a row kept a stale height and pushed the second turn out of view | `iVp8a`, `OYbTA` |

Five frames are in two rows: `3UHVK`, `Vz82G`, `ZzMh5`, `iVp8a`, `vJtrO`. `ZzMh5` and `dtZLz` are still flagged, for the reasons above.

### The border repair

OpenPencil draws a frame's border first and its layers on top. A filled layer that reaches the frame's edge then hides the border. In `dsgnL000` the whole preview box disappeared.

The repair uses a setting OpenPencil already has: the frame counts its border in its padding, so its layers start inside the border, as with a CSS border. The setting is kept when the document is saved and opened again.

![Borders shown again](fixed-border.png)

What else it changes, checked on every layer of the converted documents:

- 1,092 of 31,228 layers changed place or size, none by more than 5 px. Most are 2 px narrower, because they now sit inside a 1 px border on each side.
- No text wraps differently: no text changed height.
- A frame that fits its content grows by the border. Nine top-level frames are 2 to 5 px taller: `vJtrO`, `intgL232`, `intgD232`, `intgKL215`, `intgKD215`, `isowsLF00`, `isowsLN00`, `isowsDF00`, `isowsDN00`.
- No layer newly sticks out of its parent. Eleven that already did stick out 1 or 2 px more.
- The script would add a separate border layer where a whole side stays covered after this. Today's file needs none.

One crop per frame, before and after:

![Borders, 1](fixed-border-all-1.png)
![Borders, 2](fixed-border-all-2.png)
![Borders, 3](fixed-border-all-3.png)

### The other repairs

![Lines](fixed-lines.png)
![Underline](fixed-underline.png)
![Symbols](fixed-symbols.png)
![Panel](fixed-panel.png)
![Gap](fixed-gap.png)
![Transcript](fixed-transcript.png)

## New from Chorus#205 (6 frames and a note, all ok)

`hndL000`, `hndD000` (the hand-off dialog, six states), `hnaL000`, `hnaD000` (activity rows in the task panel), `hnnL000`, `hnnD000` (notification rows), and the note `hndnote01`. Borders, icons and text are all drawn, no layer sticks out of its parent, no icon is without a name, and the note keeps its text. None of them needed a border repair.

![Hand-off dialog, top part](new-205-dialog.png)
![Activity rows](new-205-activity.png)
![Notification rows, Dark](new-205-notifications.png)

## Ten others, one per area

**ui-kit: `A47dCK`** Schedule builder

![A47dCK](others/ui-kit-A47dCK.png)

**projects: `vD6et`** Chorus - Project Graph View

![vD6et](others/projects-vD6et.png)

**ideas: `iuiD000`** Idea panel — Includes UI (Not set / Yes / No, read-only) — Dark

![iuiD000](others/ideas-iuiD000.png)

**proposals-documents: `vij2t`** Chorus - Proposal Kanban

![vij2t](others/proposals-documents-vij2t.png)

**tasks: `atiL0000`** Dialog — Assign Task, working directory of the task's idea (states) — Light

![atiL0000](others/tasks-atiL0000.png)

**agents: `agg0427`** Chorus - Agents Dashboard (List View) — Dark

![agg0427](others/agents-agg0427.png)

**schedules: `sfbal0033`** Schedule form - Advanced cron — Light

![sfbal0033](others/schedules-sfbal0033.png)

**settings-admin: `WU9KX`** Chorus - Settings

![WU9KX](others/settings-admin-WU9KX.png)

**pixel-view: `pvfsDF00`** Dialog - Pixel Workspace full size (1440 × 900 browser) — Dark

![pvfsDF00](others/pixel-view-pvfsDF00.png)

**notifications-questions: `qkL0036`** Chorus - Questions Proposal & Document Cards (Questions pending) — Light

![qkL0036](others/notifications-questions-qkL0036.png)

## Already in design.pen (not caused by the conversion)

- **Icons with no name: 59**, in 10 frames. They draw nothing. `x6xsNh` (10), `dz0pd` (10), `1wqLo` (10), `SSZxp` (10), `i1Pnf` (10), `vJtrO` (5), `511Kf` (1), `qfhar` (1), `Ex1If` (1), `UFoMk` (1).
- **The missing image** `images/generated-1772508501625.png` is only in `bboBS`, and **the SF Pro text** only in `pShOQ`. Both frames are archived, so neither moves. The conversion reports no missing image and no missing font.
- **Strokes with a color and no width: 7 layers.** The conversion draws none of them. OpenPencil's reader says Pencil drew a stroke only when it had a width. Four could not be seen anyway. Three look like row dividers that were meant to show (`#F2EEE7`): in `a3aZRC`, `O1m13A`, `Gy5au`.
- **Layers larger than their parent: 44**, in 24 frames. Eleven of those frames are flagged for it, and thirteen stay ok; see groups 5 to 8 and "Looked at again and still ok" above.
  - **Correction.** This page said 57 layers in 28 frames. That count came from the conversion before the repairs. In four of those frames (`vJtrO`, `iVp8a`, `OYbTA`, `tOQ05`) the conversion itself had made the layers too large, and the repairs in Chorus#222 fixed them. They have none now, and `frames.md` no longer lists it for them.
- **A literal `&quot;`** in the text of `TeeML` and `wQEqV`.
- **One hidden note**, `hmFUH` (`enabled: false`). It stays hidden.
- **A black border and a grey fill on a wrapper**, `titleActions` (`MWpP4`) in `dtZLz`. See "Still flagged" above.

## Left without a frame by the archive (not drawn here)

The archive removes the only drawing of three things the app still shows. Bob decided on task `f971814a` that they are listed here as known gaps and drawn later, in the task [Grow the UI Kit](http://aluminum-falcon:8637/projects/e24293cd-260a-42f2-8bd4-5e35ad299bd0/tasks/a4ea67c9-f8e7-45a6-bac4-b03bf1645767).

- The Enabled and Deployment switches of the schedule form. Only the four archived schedule frames draw them.
- The Create version of the schedule dialog (its title, Project as a select, the Create button). Only `sch00272` and `sch00863` draw it.
- The note `isowsnote01` moves, and its text still calls the archived `isowsLI00` and `isowsDI00` the reference for the dialog.
