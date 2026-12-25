# Converted frames: the page for BillW

Task [1172643d](http://aluminum-falcon:8637/projects/e24293cd-260a-42f2-8bd4-5e35ad299bd0/tasks/1172643d-54ed-439f-b551-22f247b12e74). Every frame that moves to OpenPencil was converted, drawn from the converted documents and looked at.

- **Design file:** `docs/design.pen` at `demark/main` `75a09029` (git blob `85d8b8f6`, SHA-256 `9fb60675…9a1b86d36`). The file is unchanged.
- **Frame list:** Chorus#199 at `a203783a`. **244 items move** and 25 are archived. The task text says 234 of 259; the file has grown to 269 items since.
- **Code:** `0fa030c4` (OpenPencil 0.19.0, with the repairs from this task). UI Kit version `84a4fbe5…`.
- **Result:** 186 ok, 58 flagged. The full list is in [frames.md](frames.md).

These pictures come from OpenPencil's own drawing code run without a browser. I did not compare them with Pencil: no Pencil pictures exist on this machine, and the task says not to open Pencil.

## Still flagged (58 frames)

### 1. A border is hidden where a filled layer reaches the frame's edge (55 frames)

OpenPencil draws a frame's own border first and its layers on top. Where a layer with a fill reaches the edge, it covers the border. In `dsgnL000` the whole preview box disappears, because a white layer fills it:

![Hidden borders](flagged-border.png)

- I checked the drawing order with a small test document, and read it in OpenPencil's code (`canvas/scene.ts` draws the frame, then its children).
- **I don't know what Pencil drew here.** In the app these are CSS borders, which a layer inside can't cover.
- The convert script can't change the drawing order. It could add a separate border layer on top in each of these places (about 110 borders), but that puts extra layers into the documents. The clean fix is in OpenPencil: draw a frame's border after its layers.
- **This needs a decision:** accept it, add the extra layers in the convert script, or change OpenPencil.

How much border is hidden differs a lot:

- A whole side or more (34): `isowsLF00`, `isowsLN00`, `isowsDF00`, `isowsDN00`, `intgL232`, `intgD232`, `intgKL215`, `intgKD215`, `vJtrO`, `iVp8a`, `dsgnL000`, `dsgnD000`, `pdwL000`, `pdwD000`, `g9xEOQ`, `bH79n`, `slhl0001`, `slhl0100`, `qpL0031`, `qpD0031`, `QAR54`, `qrL0067`, `qrD0067`, `GzE00`, `SEU2G`, `dsgdL000`, `dsgdD000`, `tOQ05`, `x6xsNh`, `1wqLo`, `SSZxp`, `i1Pnf`, `dz0pd`, `Dl2RB`
- Part of a side (10): `dtZLz`, `zMQTC`, `rHUWU`, `jziY2`, `pmc5L`, `rmtL0000`, `rmtD0000`, `2ROTz`, `3UHVK`, `ZzMh5`
- A short piece, under 100 px (11): `DrPAJ`, `Vz82G`, `KeZHQ`, `kdCz2`, `hAjqM`, `aqOxn`, `a3aZRC`, `BX3LB`, `alo10194`, `alo20194`, `TeeML`

42 of these were confirmed on the picture itself. For the other 13 the picture is larger than the frame, so they come from the converted data: `GzE00`, `g9xEOQ`, `bH79n`, `isowsLF00`, `isowsLN00`, `isowsDF00`, `isowsDN00`, `dsgdL000`, `dsgdD000`, `SEU2G`, `QAR54`, `aqOxn`, `DrPAJ`.

One crop per frame, at the longest hidden piece (some crops show it better than others):

![Hidden borders, 1](flagged-border-all-1.png)
![Hidden borders, 2](flagged-border-all-2.png)
![Hidden borders, 3](flagged-border-all-3.png)

### 2. Layers that share a row get different widths (2 frames)

`0tGWE` and `qfhar`. Layers that all fill a row should get equal widths. OpenPencil gives a layer with padding or content more. The difference is 40 px in `0tGWE` and 28 px in `qfhar`. The convert script can't set this.

![Unequal widths](flagged-split.png)

### 3. The hourglass is not drawn (3 frames)

`9jqTL`, `dz0pd`, `i1Pnf`: the text "⏳ pending". My pictures are made without a browser, and there OpenPencil drew no emoji at all in my tests. In the editor the browser draws emoji. So this may be fine in the editor. **Please look at one of these frames after the upload.**

![Hourglass](flagged-hourglass.png)

## Fixed in the convert script (19 frames, looked at again)

After the repairs, only these 19 pictures changed. The other 225 are the same, pixel for pixel.

| Cause | Frames |
|---|---|
| A `line` layer was read as an empty frame, so the graph edges were gone | `3UHVK`, `ZzMh5` |
| Underline was left out. OpenPencil's reader says Pencil did not draw it either; the data asks for it | `pvfsLND0`, `pvfsLFD0`, `pvfsLP00`, `pvfsLPW0`, `pvfsDND0`, `pvfsDFD0`, `pvfsDP00`, `pvfsDPW0` |
| `▸ ▾ ◉` came out as empty boxes: no loaded font has them | `gKGZ6`, `teamsUi71`, `teamsUi142`, `projectTeamLight`, `projectTeamDark` |
| A panel that fills a frame with no height got 100 px | `vJtrO` |
| A row lost its gap | `Vz82G` |
| A bar stretched along a row kept a stale height and pushed the second turn out of view | `iVp8a`, `OYbTA` |

![Lines](fixed-lines.png)
![Underline](fixed-underline.png)
![Symbols](fixed-symbols.png)
![Panel](fixed-panel.png)
![Gap](fixed-gap.png)
![Transcript](fixed-transcript.png)

Five of these 19 are still flagged for a hidden border: `vJtrO`, `Vz82G`, `iVp8a`, `3UHVK`, `ZzMh5`.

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
- **Layers larger than their parent: 57**, in 28 frames. The clearest: activity text over the comments in `1wqLo`, `SSZxp`, `x6xsNh`; a modal taller than its overlay in `GzE00`, `g9xEOQ`, `SEU2G`; text past its card in `bH79n`, `tOQ05`, `gKGZ6`; content cut at the bottom in `Dl2RB`, `wQEqV`.
- **A literal `&quot;`** in the text of `TeeML` and `wQEqV`.
- **One hidden note**, `hmFUH` (`enabled: false`). It stays hidden.
