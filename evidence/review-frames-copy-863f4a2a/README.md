# Review badges and review warnings: the approved frames copied into the official design (task 863f4a2a)

Not for merge. This branch only holds the evidence for the Chorus task `863f4a2a` "Copy the approved review frames into the official design" (proposal `22b7d12f` "Give reviewers an identity of their own", built in Chorus#312).

**Result: all 13 approved frames are in the official document of their area, as one new block under a note at the end of the page. Each copy equals its approved frame in every pixel when the approved frame is drawn with the UI Kit's values of today for the two linked colors. No older frame was changed, moved or replaced.**

| Document | Revision before | Revision now | Named version | Frames | Layers added | File now (SHA-256) |
|---|---|---|---|---|---|---|
| Tasks (`928f6e13`) | `5d7962e7`, version "Swarm screens copied from the approved draft (task d0b88ff8), 2027-01-02" (`f0270ca8`) | `4c0f8e77`, document version 32 | "Review badges and warnings copied from the approved draft (task 863f4a2a), 2027-01-02" (`ef6ec738`) | 7 | 702 | `5243070bf864b0c2…` |
| Proposals and Documents (`67cc7f83`) | `471664e7`, version "Swarm screens copied from the approved draft (task d0b88ff8), 2027-01-02" (`1919f572`) | `ca6774eb`, document version 18 | "Review badges and warnings copied from the approved draft (task 863f4a2a), 2027-01-02" (`b4e8bd72`) | 4 | 376 | `3b1b5d88ebe52a76…` |
| Notifications and Questions (`33f80c75`) | `b04d1671`, version "Swarm screens copied from the approved draft (task d0b88ff8), 2027-01-02" (`c30eb0f6`) | `b37f7d7d`, document version 23 | "Review badges and warnings copied from the approved draft (task 863f4a2a), 2027-01-02" (`899c0f2c`) | 2 | 108 | `410e44bd4b4aeeba…` |

Source of every copy: "Draft: Give reviewers an identity of their own" (`a8abff1e`) at revision `321f104e`, the revision the design links were pinned to at the approval of 2026-12-26. The draft file was only read.

Everything on this page is drawn or read from the saved files of these revisions, by one headless renderer at 2x, without an editor.

## The 13 frames: approved frame and official frame

Each pair picture shows the approved draft frame on the left (with the colors it was approved with) and the copied frame on the right. Light, Dark and the phone width are there where the draft has them.

- **Layers**: layers of the copied frame. Every layer was compared with the draft's layer at the same place: no stored look or layout property differs, besides the place of the frame on the page.
- **Linked colors**: fills and strokes that the draft linked to a color setting. They are linked to the setting with the new name in the document and show the kit's value of today. This is the only allowed difference from the approved pictures (assigner's ruling on the task, 2027-01-02 03:05Z).
- **Typed colors equal to the draft**: colors that the draft typed in. Each has the approved value.
- **Picture against the control**: the copied frame against the approved frame drawn once more with the kit's values put in for the linked colors. Equal means that nothing but the linked colors differs from the approved frame.

### Tasks

| Frame | Layer | Place (x, y) | Size | Layers | Linked colors | Typed colors equal to the draft | Picture against the control | Approved and copy |
|---|---|---|---|---|---|---|---|---|
| Task panel — Comments with review badges — Light | `391873269:23` | 0, 24107 | 480 × 968 | 160 | 34 | 80 | equal in every pixel | [picture](tasks/pair-comments-light.png) |
| Task panel — Comments with review badges — Dark | `391873269:183` | 560, 24107 | 480 × 968 | 160 | 34 | 80 | equal in every pixel | [picture](tasks/pair-comments-dark.png) |
| Task panel — Comments with review badges — Mobile 390 | `391873269:343` | 1120, 24107 | 390 × 947 | 160 | 34 | 80 | equal in every pixel | [picture](tasks/pair-comments-mobile.png) |
| Verify dialog — only a self-review — Light | `391873269:503` | 0, 25507 | 656 × 468 | 34 | 7 | 16 | equal in every pixel | [picture](tasks/pair-verify-light.png) |
| Verify dialog — only a self-review — Dark | `391873269:537` | 736, 25507 | 656 × 468 | 34 | 7 | 16 | equal in every pixel | [picture](tasks/pair-verify-dark.png) |
| Verify dialog — only a self-review — Mobile 390 | `391873269:571` | 1472, 25507 | 390 × 599 | 34 | 7 | 16 | equal in every pixel | [picture](tasks/pair-verify-mobile.png) |
| Verify dialog — no current PASS, unknown author, status not loaded — Light | `391873269:605` | 0, 26307 | 1992 × 532 | 118 | 28 | 53 | equal in every pixel | [picture](tasks/pair-verify-states.png) |

Note above the block: `391873269:21` "NOTE Review badges on comments and the review warning in the Verify dialog (proposal 22b7d12f, Chorus#312)", at 0, 23686, 1440 × 221 ([picture](tasks/note.png)). The page [before](tasks/page-before.png) and [after](tasks/page-after.png), at 12 % of the size.

### Proposals and Documents

| Frame | Layer | Place (x, y) | Size | Layers | Linked colors | Typed colors equal to the draft | Picture against the control | Approved and copy |
|---|---|---|---|---|---|---|---|---|
| Legend — review badges and the Reviewer avatar, in colour and without | `1821585770:23` | 0, 22906 | 1240 × 742 | 224 | 23 | 150 | equal in every pixel | [picture](propdocs/pair-legend.png) |
| Comment — verdict when the author of the work is unknown — Light | `1821585770:247` | 1340, 22906 | 480 × 257 | 30 | 7 | 13 | equal in every pixel | [picture](propdocs/pair-comment-unknown.png) |
| Approve dialog on the proposal page — only a self-review — Light | `1821585770:277` | 0, 23906 | 656 × 751 | 60 | 24 | 20 | equal in every pixel | [picture](propdocs/pair-approve-page-light.png) |
| Approve dialog on the proposal page — only a self-review — Dark | `1821585770:337` | 736, 23906 | 656 × 751 | 60 | 24 | 20 | equal in every pixel | [picture](propdocs/pair-approve-page-dark.png) |

Note above the block: `1821585770:21` "NOTE Review badges on comments and the review warning in the Approve dialog (proposal 22b7d12f, Chorus#312)", at 0, 22506, 1440 × 200 ([picture](propdocs/note.png)). The page [before](propdocs/page-before.png) and [after](propdocs/page-after.png), at 12 % of the size.

### Notifications and Questions

| Frame | Layer | Place (x, y) | Size | Layers | Linked colors | Typed colors equal to the draft | Picture against the control | Approved and copy |
|---|---|---|---|---|---|---|---|---|
| Approve dialog on the Pending page — no current PASS — Light | `938508378:23` | 0, 19587 | 720 × 693 | 53 | 20 | 18 | equal in every pixel | [picture](notif/pair-approve-pending-light.png) |
| Approve dialog on the Pending page — no current PASS — Mobile 390 | `938508378:76` | 800, 19587 | 390 × 821 | 53 | 20 | 18 | equal in every pixel | [picture](notif/pair-approve-pending-mobile.png) |

Note above the block: `938508378:21` "NOTE Review warning in the Approve dialog on the Pending page (proposal 22b7d12f, Chorus#312)", at 0, 19229, 1440 × 158 ([picture](notif/note.png)). The page [before](notif/page-before.png) and [after](notif/page-after.png), at 12 % of the size.

## The two linked colors

| Setting in the draft | Approved value, Light / Dark | Setting in the documents | Value now, Light / Dark | Linked paints in Light / Dark |
|---|---|---|---|---|
| `chorus-foreground` | `#2C2C2C` / `#F2EDE7` | `app-foreground` | `#14211F` / `#E8F0EC` | 37 / 13 |
| `chorus-muted-foreground` | `#6B6B6B` / `#B7ADA3` | `app-muted-foreground` | `#55625F` / `#A3B5B0` | 156 / 63 |

269 linked paints in all: 202 on texts (50 `app-foreground`, 152 `app-muted-foreground`) and 67 strokes on the parts of 31 icons. The mode is counted per layer: the legend is a Light frame with a Dark pane inside. Nothing was unlinked and nothing was newly linked. 580 typed colors have the approved values. Counted by the layer check of the saved files: 156 × `#6B6B6B -> app-muted-foreground (#55625F)`; 63 × `#B7ADA3 -> app-muted-foreground (#A3B5B0)`; 37 × `#2C2C2C -> app-foreground (#14211F)`; 13 × `#F2EDE7 -> app-foreground (#E8F0EC)`.

**Contrast of the linked colors on their typed surfaces** (text or icon against the nearest filled layer under it): the lowest is 4.82 to 1 (Light, `#55625F` on `#E0E0E0`, 2 texts, legend: "P"). With the approved values the lowest was 4.04 to 1 (`#6B6B6B` on `#E0E0E0`). Each of the 23 pairs of a linked color and its surface has a higher contrast than in the approved frames. Lists: [with the values of today](contrast-new.txt), [with the approved values](contrast-approved.txt).

## The icon of the "Independent" badge

The approved frames hold the icon `lucide:users-round` with three paths. Drawn by its name today, the editor's icon set gives another shape with two paths. Rehearsal 1 showed it: 828 pixels in each comment frame and 3802 in the legend differed from the control pictures.

So the 15 icons with this name (6 in the legend, 3 in each of the three comment frames) are drawn from the paths that the approved draft file stores: a frame named "users-round" of the icon's size with three path layers. Place, size, path, stroke color, weight, caps and joins are as stored in the draft; the pictures are equal in every pixel.

What differs in the stored data: these 15 frames have no icon record of the editor (icon name and drawing ID), and their 45 path layers have no tint record. The editor does not treat them as icons. All other icons of the 13 frames are drawn by name and have the approved shape. The notes in "Tasks" and "Proposals and Documents" say this in one sentence. The assigner was told before the official save (comment of 04:38Z).

## No older frame changed

Every top-level layer of the file before was drawn from the file before and from the file after, and the two pictures were compared in all four channels. Its stored description (the layer tree as text) was compared as text. A second check compared every layer outside the new block, on every page, property by property, and the color settings.

| Document | Top-level layers before, per page | Hidden, not drawn | Same picture | Same stored description | Layer by layer outside the block | Table |
|---|---|---|---|---|---|---|
| Tasks | 85: 81 on "Tasks", 4 on "Icons" | 0 | 85 | 85 | no unexpected difference | [others-tasks.md](others-tasks.md) |
| Proposals and Documents | 52: 45 on "Proposals and Documents", 4 on "Icons", 3 on "Archive" | 0 | 52 | 52 | no unexpected difference | [others-propdocs.md](others-propdocs.md) |
| Notifications and Questions | 61: 57 on "Notifications and Questions", 4 on "Icons" | 0 | 61 | 61 | no unexpected difference | [others-notif.md](others-notif.md) |

In all: 198 top-level layers before, 198 with the same picture, 198 with the same stored description.

## What the editor wrote besides the frames

**Stored records of the older layers.** The editor's own record and the plugin data of every layer that is in the file before and in the file after were compared entry by entry:

- Tasks: layers in both files: 11000 older, 0 with the new prefix. Entries that differ:
  - `38 layers | OLD pluginData order | e.g. "textDirection,layoutDirection,boundVariables" -> "layoutDirection,textDirection,boundVariables" at 1030168355:22 TEXT "Note text"`
  - `in: 37 × 1030168355:23 "Start a swarm, task panel, Light"; 1 × 1030168355:21 "NOTE Swarm: the entry in the task panel (proposal d3dccd49, "`
- Proposals and Documents: layers in both files: 10236 older, 0 with the new prefix; no entry differs.
- Notifications and Questions: layers in both files: 4739 older, 0 with the new prefix; no entry differs.

An "OLD pluginData order" line means: the save wrote the same stored entries of a layer with the same values in another order. No value differs and nothing that is drawn differs. The assigner accepts this kind when every older frame is equal in every pixel (comment of 2027-01-02 04:20Z), which the table above shows. The rehearsal copies did not show it.

**Stored records of the new layers against the draft's.** These are entries the layer check leaves out, because they are the editor's own data and draw nothing. Kinds and counts over the 13 frames (per document: [records-tasks.txt](records-tasks.txt), [records-propdocs.txt](records-propdocs.txt), [records-notif.txt](records-notif.txt)):

- the layer's own ID: `source.id` on 1180 layers
- layout-direction entry: `pluginData open-pencil/layoutDirection` on 835 layers
- font digest of a text: `source.fig.rawNodeFields.derivedTextData.fontMetaData[].fontDigest` on 328 layers
- text-direction entry: `pluginData open-pencil/textDirection` on 328 layers
- split of a text line into top and ascent (same baseline, same glyphs): `source.fig.rawNodeFields.derivedTextData.baselines[].lineY` on 313 layers, `source.fig.rawNodeFields.derivedTextData.baselines[].lineAscent` on 313 layers
- the linked colors: the setting they refer to and the value shown: `pluginData open-pencil/boundVariables` on 269 layers, `source.fig.rawNodeFields.fillPaints[].color.r` on 202 layers, `source.fig.rawNodeFields.fillPaints[].color.g` on 202 layers and 10 more entries of this kind
- tint record of an icon path (the paths drawn from the draft have none): `pluginData open-pencil/iconTint` on 45 layers
- icon record (the icons drawn from the draft's paths have none): `pluginData open-pencil/icon` on 15 layers
- sort key of the frame on its page: `source.orderKey` on 13 layers
- place of the frame on the page: `source.fig.rawTransform.m12` on 13 layers, `source.fig.rawTransform.m02` on 1 layers
- shadow entry "show behind the layer" written out (the dialogs have opaque fills, no pixel differs): `source.fig.rawNodeFields.effects[].showShadowBehindNode` on 11 layers
- the Dark mode, now of the document's collection: `source.fig.rawNodeFields.variableModeBySetMap.entries[].variableSetID.guid.sessionID` on 4 layers, `source.fig.rawNodeFields.variableModeBySetMap.entries[].variableSetID.guid.localID` on 4 layers, `source.fig.rawNodeFields.variableModeBySetMap.entries[].variableModeID.sessionID` on 4 layers and 1 more entries of this kind

**Per document:**

- **Tasks.** Page order in the file: the save wrote another page first; one page move put the order back, now Tasks, Icons. A fresh editor lists the page tabs as before the copy (Icons , Tasks) and opens on "Tasks". Preview picture of the file: 42484 bytes before, 38220 bytes now (it shows the page with the new block), after one preview repair. Document root: 179 fields and 2 -> 2 stored entries compared; differences: 0 on the root, 0 pages new, gone or changed. Web addresses in the stored data of all layers: 1 -> 1 (none new). Document version 27 before, 32 now. Revisions the run's logs name: `d730c7db` (version 29, save of the copy), `d730c7db` (version 29, page move, at open), `d9eb7deb` (version 30, page move, saved), `053a44cd` (version 31, preview repair, at open), `4c0f8e77` (version 32, preview repair, saved); the named one is `4c0f8e77`. Entries in the version list since the version named before: `beecf589` (checkpoint), `4c0f8e77` (named).
- **Proposals and Documents.** Page order in the file: the save wrote another page first; one page move put the order back, now Proposals and Documents, Icons, Archive. A fresh editor lists the page tabs as before the copy (Icons , Proposals and Documents , Archive) and opens on "Proposals and Documents". Preview picture of the file: 54806 bytes before, 50171 bytes now (it shows the page with the new block). Document root: 179 fields and 2 -> 2 stored entries compared; differences: 0 on the root, 0 pages new, gone or changed. Web addresses in the stored data of all layers: 1 -> 1 (none new). Document version 15 before, 18 now. Revisions the run's logs name: `dfb60072` (version 17, save of the copy), `dfb60072` (version 17, page move, at open), `ca6774eb` (version 18, page move, saved); the named one is `ca6774eb`. Entries in the version list since the version named before: `6d773b06` (checkpoint), `ca6774eb` (named).
- **Notifications and Questions.** Page order in the file: the save wrote another page first; one page move put the order back, now Notifications and Questions, Icons. A fresh editor lists the page tabs as before the copy (Icons , Notifications and Questions) and opens on "Notifications and Questions". Preview picture of the file: 34409 bytes before, 32666 bytes now (it shows the page with the new block). Document root: 179 fields and 2 -> 2 stored entries compared; differences: 0 on the root, 0 pages new, gone or changed. Web addresses in the stored data of all layers: 1 -> 1 (none new). Document version 20 before, 23 now. Revisions the run's logs name: `2f6920ba` (version 22, save of the copy), `2f6920ba` (version 22, page move, at open), `b37f7d7d` (version 23, page move, saved); the named one is `b37f7d7d`. Entries in the version list since the version named before: `85b0765c` (checkpoint), `b37f7d7d` (named).

Versions that no step of the run names were written by the editor by itself: in each document one checkpoint while the frames were drawn (it is in the version list), and in "Tasks" one revision during the reopen check. That revision had an empty preview picture (1399 bytes). The preview repair made the editor save once more with the page shown: the picture is back, and no layer differs between the two files.

## Reopen check

After the save each document was opened again in a fresh editor: every page loads, the document exports, and the saved file is unchanged by the reopen. The editor's picture of each copied frame after the reopen was compared with its picture at save time:

- Tasks: note 0, comments-light 53, comments-dark 49, comments-mobile 53, verify-light 0, verify-dark 0, verify-mobile 0, verify-states 0 pixels differ.
- Proposals and Documents: note 0, legend 129, comment-unknown 0, approve-page-light 0, approve-page-dark 0 pixels differ.
- Notifications and Questions: note 0, approve-pending-light 0, approve-pending-mobile 0 pixels differ.

Every pixel that differs lies inside the box of an icon layer (checked pixel by pixel, 1 px margin). Icons hit: 4 × "bot" drawn by name, 7 to 9 pixels each; 4 × "clipboard-check" drawn by name, 10 to 13 pixels each; 5 × "user-round" drawn by name, 13 to 14 pixels each; 11 × "users-round" drawn from paths, 12 to 13 pixels each. Icons drawn by name show it as the ones drawn from paths do. In rehearsal 2 a second reopen gave the same picture as the first in every pixel: the editor draws such a stroke a shade differently right after it is made than after a load. The pictures drawn from the saved files (the tables above) do not have these differences.

