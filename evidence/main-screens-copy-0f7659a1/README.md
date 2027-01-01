# Main screens in the new look: copied into the official design (task 0f7659a1)

Not for merge. This branch only holds the evidence for the Chorus task `0f7659a1` "Copy the approved main screens into the official design".

**Result: 24 of the 26 approved frames are in the official documents: all 16 screen frames and the 8 logo and public picture frames. The 2 color frames are not copied, by the assigner's decision (exception 1 below). Colors typed in: 0.**

- 2371 paints in the copied frames and notes, each linked to a role of the published kit. Paints without a role: 0.
- 7 older frames of the same screen and state were replaced in place and keep their address. 17 frames are new. No older frame of a copied screen and state is left.
- The five documents have 263 other top-level layers. 262 are drawn and give the same picture from the file before and from the file after. 1 is marked hidden and is not drawn (`1:1087` in "Agents"); the layer-by-layer check finds no difference in it.
- **Found by the task review (round 1), not by my checks: the editor stored the design server's address in four of the documents.** See "Corrections after the task review" below. The address itself is nowhere on this page.
- The published kit library is unchanged, so the other documents have nothing to take over.

## The five documents

| Document | Revision before | Revision now | Named version | Frames copied | Replaced in place | New | File now (SHA-256) |
|---|---|---|---|---|---|---|---|
| Settings and Admin (`21b5deca`) | `316044b7` | `0dd3a27f` | "Main screens in the new look copied from the approved draft (task 0f7659a1), 2027-01-01" (`8a3a2efd`) | 6 | 2 | 4 | `f335f863e8d75c37…` |
| Ideas (`2c5f6d1a`) | `643025a4` | `6ce328a6` | "Main screens in the new look copied from the approved draft (task 0f7659a1), 2027-01-01" (`9b907335`) | 4 | 1 | 3 | `08ae0bc7bbf2e0a4…` |
| Tasks (`928f6e13`) | `2db32c17` | `24ecad89` | "Main screens in the new look copied from the approved draft (task 0f7659a1), 2027-01-01" (`e92c9e80`) | 4 | 2 | 2 | `4e9eace05ebaed90…` |
| Agents (`c0fa545a`) | `39b76113` | `e0f86b40` | "Main screens in the new look copied from the approved draft (task 0f7659a1), 2027-01-01" (`744f8656`) | 2 | 2 | 0 | `a1178013144650ca…` |
| UI Kit (`613374fe`) | `202d5645` | `309d0e0a` | "Logo frames of the approved brand draft copied in (task 0f7659a1), 2027-01-01" (`51a7cf53`) | 8 | 0 | 8 | `c094551a9aa30d28…` |

Source of every copy: the draft "Draft: LineShaft brand" at revision `5ebe4f22`, the revision all design links were pinned to at the approval of 2026-12-29.

## How the copies were compared

1. **Picture.** Each copied frame is drawn from the saved file of the official document, and the approved frame is drawn from the draft file at revision `5ebe4f22`, both by the same headless renderer at 2x. The two pictures are compared pixel by pixel. The result is in the column "Picture against the approved frame" of the tables below.
2. **Content.** For each frame, a script reads both files and compares every paint, the role it is linked to, every text and every logo (`_mc_same`). All frames pass.
3. **Rest of the document.** Every layer outside the copied frames is compared between the file before and the file after (`_mc_rest`), and every top-level layer that is not hidden is drawn from both files. Tables: [Settings and Admin](others-sa.md), [Ideas](others-ideas.md), [Tasks](others-tasks.md), [Agents](others-agents.md), [UI Kit](others-kit.md).
4. **Reopen.** Each document was opened again in a fresh editor after the save: every page loads, no kit copy lacks its component, the document exports, the roles and the links to them are there, and the saved file is unchanged by the reopen. The editor's picture of each copied frame after the reopen is compared with its picture at save time: 14 of 24 frames equal, 10 differ in 3 to 25 pixels (single icon strokes; Ideas 3–4, Tasks 16 to 25, Agents 5). The check accepts at most 24 such pixels in any 32-pixel cell and 200 in a frame. The pictures drawn from the saved files (point 1) do not have these differences.
5. **Document root** (added after the task review). The root of each document and the pages themselves are compared field by field between the file before and the file after (`_mc_root`). Result below.

**The pictures captured at the approval are not used for the pixel comparison.** They come from another renderer process. Against a headless drawing of the same draft frame at `5ebe4f22` they differ in 1,866 to 23,669 pixels per copied frame, by up to 82 of 255 levels. The task review measured where these pixels are: every one lies inside the box of a text layer (with a 4-pixel margin); surfaces, badges, icons, borders and logos are equal. So the proof is: the copy equals the approved draft frame when both are drawn by one renderer, and the approval capture differs from that drawing in text edges only. **In the pair pictures, the side called "approved" is the draft frame drawn headless, not the approval capture.**

## Named exceptions

1. **The two color frames are not copied** (assigner, 2027-01-01 12:33Z; exception to criterion 1 for these two frames). "Kit foundations, Light" and "Kit foundations, Dark" in the UI Kit stay the one color sheet. The condition was checked role by role: all 70 approved roles are in the kit with the same Light and Dark value, and each is shown on the two sheets. List: [colors-compare.txt](colors-compare.txt). The kit has two roles more than the approved frames (`--white`, `--black`).
2. **In "Agents" the logo is the kit's Logo as plain layers, not a kit copy** (assigner, 2027-01-01 14:13Z; exception to criterion 2 for the two Agents frames). Each layer is linked to the kit's logo roles; no color is typed in. These logos do not follow a later change of the kit's Logo shape. Both have the same layer name. Addresses:
   - Agents, Light (`949310058:9`): layer `96543128:566` "Logo (Kind=Logo, Color=Full), plain layers of the kit's Logo", 133.45 × 28, inside the holder `949310058:13`; its layers and the role each is linked to: Mark → `--logo`, Dot → `--logo-dot`, Name → `--logo`
   - Agents, Dark (`949310058:430`): layer `96543128:1006` "Logo (Kind=Logo, Color=Full), plain layers of the kit's Logo", 133.45 × 28, inside the holder `949310058:434`; its layers and the role each is linked to: Mark → `--logo`, Dot → `--logo-dot`, Name → `--logo`
3. **Pixels that differ from the approved frame**, all at a logo edge, all invisible:
   - Agents, `agents-list-dark`: 1 pixel, at most 1 of 255 levels, in the box [314, 95, 314, 95] of the 2x picture
   - UI Kit, `logo-github`: 1 pixel, at most 2 of 255 levels, in the box [531, 1055, 531, 1055] of the 2x picture
   - UI Kit, `logo-set`: 15 pixels, at most 2 of 255 levels, in the box [518, 1326, 1120, 2022] of the 2x picture
   Cause measured for the kit frames: the last digit of the scaled dot's position differs (y 35.526398 against 35.526402). For the one Agents pixel, at the lower right corner of the logo, the cause was not measured; the logo there is plain layers. Every other copied frame equals its approved frame in every pixel.
4. **One wrapper layer "Logo holder" around each logo** in the four screen documents. The approved frames have the logo directly in the row; a kit copy placed by the editor needs its own place first. The holder has the size of the logo and no paint.
5. **A note above each block of new frames** in "Settings and Admin", "Ideas" and "Tasks" (where it says what the frames are and where they come from). Its paints are linked to roles as well.
6. **Side effects of the editor's save** on layers this task did not touch, none visible: default entries added to stored editor data, the same entries written in another order, and the order of the page list in the file (repaired after the save where it changed). These are listed by the layer check. **One more side effect was not listed by my check and was found by the task review: the stored server address on the document root** (next section). The first version of this page said every side effect was listed by the check; that was wrong.
7. **The picture check allows more than was seen.** `pixallow.json` allows up to 60 pixels by 4 levels in each kit logo frame and 4 pixels by 2 levels in the two Agents frames. Seen: 15 by 2, 1 by 2, 1 by 1, and 0 in "Agents, Light".

## Corrections after the task review (round 1, FAIL on one finding)

The task review confirmed the three criteria on its own checks and found one thing outside them. This section and the marked sentences above were added after it. No document was changed after the review.

**The finding: the editor stored the design server's address in four documents.**

- Where: on the document root of "Settings and Admin", "Ideas", "Tasks" and "Agents", in the stored library record (`open-pencil/enabledLibraries`, entry for `chorus-ui-kit`). The editor added a field `location` with three values: `kind` ("cloud"), `origin` (the server's address) and `workspaceId`. The files before this task had no `location`. The UI Kit and the draft have none.
- When: it appeared with the saves of this task, each of which placed a kit part in the document. Which step writes it was not examined. "Projects" and "Schedules", which this task did not touch, hold the same field from earlier tasks. "Pixel View", "Notifications and Questions" and "Proposals and Documents" do not.
- Why my check missed it: `_mc_rest` compares the layers of the pages, not the stored data of the document root. A text search of the file misses it too, because the inner file is compressed.
- **Nothing public holds the address.** The ten document files in `docs/design/` have no web address in their stored data (checked with `_mc_loc`), and this branch holds no document file.
- Taking the field out in the editor does not last: on a throwaway copy the saved file was clean after the removal, and the next open wrote the field back.
- **Decision of the assigner (2027-01-01 15:25Z): the release export removes the address; the four documents are not changed.** The code task is `c4ce9b92` "Release export: keep the design server's address out of the public copies". Nobody runs the release export before it is merged.

**The document root and the pages of all five documents, before and after, field by field** (`_mc_root`; the check is now part of the driver and of the final check for later copies):

| Document | Root fields compared | Stored entries on the root | What differs on the root | Pages: stored sort key and fields | Web addresses in stored data, before → after |
|---|---|---|---|---|---|
| Settings and Admin | 179 | 2 → 2 | field childIds (the page list): ["Settings and Admin","Icons","Internal Only Canvas"] -> ["Settings and Admin","Icons","Internal Only Canvas","OpenPencil library definitions"]; stored entry open-pencil/enabledLibraries[chorus-ui-kit].location: added {kind, origin, workspaceId} | "OpenPencil library definitions" (hidden): new, sort key "g" | 0 → 1 |
| Ideas | 179 | 2 → 2 | field childIds (the page list): ["Ideas","Icons","Internal Only Canvas"] -> ["Ideas","Icons","Internal Only Canvas","OpenPencil library definitions"]; stored entry open-pencil/enabledLibraries[chorus-ui-kit].location: added {kind, origin, workspaceId} | "OpenPencil library definitions" (hidden): new, sort key "g" | 0 → 1 |
| Tasks | 179 | 2 → 2 | field childIds (the page list): ["Tasks","Icons","Internal Only Canvas"] -> ["Tasks","Icons","Internal Only Canvas","OpenPencil library definitions"]; stored entry open-pencil/enabledLibraries[chorus-ui-kit].location: added {kind, origin, workspaceId} | "OpenPencil library definitions" (hidden): new, sort key "g" | 0 → 1 |
| Agents | 179 | 2 → 2 | stored entry open-pencil/enabledLibraries[chorus-ui-kit].location: added {kind, origin, workspaceId} | no page field and no sort key differs | 0 → 1 |
| UI Kit | 179 | 3 → 3 | nothing | no page field and no sort key differs | 0 → 0 |

## Settings and Admin

| Frame | Address | Place (x, y) | Size | Before | Paints, all linked to a kit role | Paints without a role | Logo copies | Picture against the approved frame | Pictures |
|---|---|---|---|---|---|---|---|---|---|
| Sign-in, desktop, Light | `1:181` | 3080, 0 | 1440 × 900 | older frame “Login - Email Input”, replaced in place | 13 | 0 | 1 | equal in every pixel | [older, approved, copy](sa/pair-signin-desktop-light.png) |
| Sign-in, phone, Light | `1:3` | 0, 3320 | 390 × 844 | older frame “Mobile - Login”, replaced in place | 13 | 0 | 1 | equal in every pixel | [older, approved, copy](sa/pair-signin-phone-light.png) |
| Sign-in, desktop, Dark | `1532696232:171` | 0, 12472 | 1440 × 900 | no older frame, new | 13 | 0 | 1 | equal in every pixel | [approved, copy](sa/pair-signin-desktop-dark.png) |
| Sign-in, failed, desktop, Light | `1532696232:189` | 1540, 12472 | 1440 × 900 | no older frame, new | 24 | 0 | 1 | equal in every pixel | [approved, copy](sa/pair-signin-failed-light.png) |
| Sign-in, failed, desktop, Dark | `1532696232:221` | 3080, 12472 | 1440 × 900 | no older frame, new | 24 | 0 | 1 | equal in every pixel | [approved, copy](sa/pair-signin-failed-dark.png) |
| Sign-in, phone, Dark | `1532696232:251` | 4620, 12472 | 390 × 844 | no older frame, new | 13 | 0 | 1 | equal in every pixel | [approved, copy](sa/pair-signin-phone-dark.png) |

Note above the new frames: `1532696232:93` at 0, 12156, 1440 × 116 ([picture](sa/note.png)).

Replaced in place, same address, place and size: `1:3` "Mobile - Login" → "Sign-in, phone, Light"; `1:181` "Login - Email Input" → "Sign-in, desktop, Light".

Other top-level layers: 26; same picture before and after: 26; same stored description: 26. Table: [others-sa.md](others-sa.md). Page [before](sa/page-before.png) and [after](sa/page-after.png).

## Ideas

| Frame | Address | Place (x, y) | Size | Before | Paints, all linked to a kit role | Paints without a role | Logo copies | Picture against the approved frame | Pictures |
|---|---|---|---|---|---|---|---|---|---|
| Idea tracker, Light | `1:336` | 1657, 2695 | 1440 × 900 | older frame “Idea Tracker - Main List”, replaced in place | 170 | 0 | 1 | equal in every pixel | [older, approved, copy](ideas/pair-ideas-list-light.png) |
| Idea tracker, Dark | `1396843611:394` | 0, 13367 | 1440 × 900 | no older frame, new | 170 | 0 | 1 | equal in every pixel | [approved, copy](ideas/pair-ideas-list-dark.png) |
| Idea tracker, empty, Light | `1396843611:643` | 1540, 13367 | 1440 × 900 | no older frame, new | 94 | 0 | 1 | equal in every pixel | [approved, copy](ideas/pair-ideas-empty-light.png) |
| Idea tracker, empty, Dark | `1396843611:801` | 3080, 13367 | 1440 × 900 | no older frame, new | 94 | 0 | 1 | equal in every pixel | [approved, copy](ideas/pair-ideas-empty-dark.png) |

Note above the new frames: `1396843611:103` at 0, 13072, 1440 × 95 ([picture](ideas/note.png)).

Replaced in place, same address, place and size: `1:336` "Idea Tracker - Main List" → "Idea tracker, Light".

Other top-level layers: 30; same picture before and after: 30; same stored description: 30. Table: [others-ideas.md](others-ideas.md). Page [before](ideas/page-before.png) and [after](ideas/page-after.png).

## Tasks

| Frame | Address | Place (x, y) | Size | Before | Paints, all linked to a kit role | Paints without a role | Logo copies | Picture against the approved frame | Pictures |
|---|---|---|---|---|---|---|---|---|---|
| Task board, Light | `1:3` | 0, 0 | 1440 × 900 | older frame “Chorus - Project Tasks (Kanban)”, replaced in place | 343 | 0 | 1 | equal in every pixel | [older, approved, copy](tasks/pair-board-desktop-light.png) |
| Task board, phone, Light | `1:532` | 4410, 3700 | 390 × 844 | older frame “Mobile - Tasks”, replaced in place | 147 | 0 | 1 | equal in every pixel | [older, approved, copy](tasks/pair-board-phone-light.png) |
| Task board, Dark | `1909183120:811` | 0, 21499 | 1440 × 900 | no older frame, new | 343 | 0 | 1 | equal in every pixel | [approved, copy](tasks/pair-board-desktop-dark.png) |
| Task board, phone, Dark | `1909183120:1296` | 1540, 21499 | 390 × 844 | no older frame, new | 147 | 0 | 1 | equal in every pixel | [approved, copy](tasks/pair-board-phone-dark.png) |

Note above the new frames: `1909183120:91` at 0, 21204, 1440 × 95 ([picture](tasks/note.png)).

Replaced in place, same address, place and size: `1:3` "Chorus - Project Tasks (Kanban)" → "Task board, Light"; `1:532` "Mobile - Tasks" → "Task board, phone, Light".

Other top-level layers: 78; same picture before and after: 78; same stored description: 78. Table: [others-tasks.md](others-tasks.md). Page [before](tasks/page-before.png) and [after](tasks/page-after.png).

## Agents

| Frame | Address | Place (x, y) | Size | Before | Paints, all linked to a kit role | Paints without a role | Logo copies | Picture against the approved frame | Pictures |
|---|---|---|---|---|---|---|---|---|---|
| Agents, Light | `949310058:9` | 0, 6235 | 1440 × 900 | older frame “Agents - List — Light”, replaced in place | 281 | 0 | 0 | equal in every pixel | [older, approved, copy](agents/pair-agents-list-light.png) |
| Agents, Dark | `949310058:430` | 1540, 6235 | 1440 × 900 | older frame “Agents - List — Dark”, replaced in place | 281 | 0 | 0 | 1 pixels differ by at most 1 of 255 levels | [older, approved, copy](agents/pair-agents-list-dark.png) |

Replaced in place, same address, place and size: `949310058:9` "Agents - List — Light" → "Agents, Light"; `949310058:430` "Agents - List — Dark" → "Agents, Dark".

Other top-level layers: 89 (1 of them hidden and not drawn: `1:1087`); same picture before and after: 88; same stored description: 88. Table: [others-agents.md](others-agents.md). Page [before](agents/page-before.png) and [after](agents/page-after.png).

Older frames of the agents list on the page "Archive" stay where they are: "Chorus - Agents Dashboard (List View)", Light `1:1135` and Dark `1:1425`. An earlier task moved them there; the assigner ruled on 2027-01-01 15:25Z that the Archive page is outside criterion 3.

### Why the logo is plain layers here: a kit copy cannot stay in "Agents"

What is known (the cause is **not proven**, and by the assigner's word it is not looked for in this task):

- **Error text**, at the next open of the document after a save that left a new kit copy in it: `Page 1005:8029 nests a component that was deleted after the file opened`. `1005:8029` is the hidden page "OpenPencil library definitions" of "Agents". After the error the new kit copies have no component, and the document does not export.
- **With a kit copy left in the document: 6 saves, 6 failed opens.** Two full rehearsals, one more full copy, and three small trials on fresh copies of the document (only the kit's Logo placed; only a kit Badge placed; both). My comment of 14:13Z said "5 of 5"; the logs hold 6.
- **With no kit copy left: no failed open.** At the time of the question 2 of 2 (a Badge placed and removed again before the save; the Logo turned into plain layers). Since then also rehearsal 4 and the real run, both with the logo as plain layers and a Badge placed and removed: save, page-order repair, reopen and export all clean.
- **A fresh upload of the same saved file opens clean.** So the file itself can be read; the failure belongs to the document that was saved by the editor.
- **"Agents" is the only one of the four screen documents whose hidden page held older kit parts before this task** ("Path Chip", which nests the icon "lucide/folder/11x11"). "Settings and Admin", "Ideas" and "Tasks" had no hidden library page before; they got one with the Logo set, and they reopen clean.

What follows for later work in "Agents": a new kit copy that stays in this document breaks the next open, until the cause is found. Roles can still arrive: a kit part that is placed and removed again brings its roles, and they stay.

One small failing copy is kept in the workspace for whoever looks for the cause: "X logo: agents copy (throwaway, task 0f7659a1)" (`69d4598b`), a copy of "Agents" with only the kit's Logo placed and saved. The other eleven throwaway copies of this task are in Trash.

## UI Kit

| Frame | Address | Place (x, y) | Size | Before | Paints, all linked to a kit role | Paints without a role | Logo copies | Picture against the approved frame | Pictures |
|---|---|---|---|---|---|---|---|---|---|
| Logo set | `809738748:25` | 4200, 7716 | 1440 × 1162 | no older frame, new | 30 | 0 | 30 | 15 pixels differ by at most 2 of 255 levels | [approved, copy](kit/pair-logo-set.png) |
| Logo rules | `809738748:123` | 5700, 7716 | 1440 × 868 | no older frame, new | 60 | 0 | 11 | equal in every pixel | [approved, copy](kit/pair-logo-rules.png) |
| Public picture: browser icon | `809738748:225` | 4200, 9078 | 1000 × 737 | no older frame, new | 28 | 0 | 7 | equal in every pixel | [approved, copy](kit/pair-logo-browser.png) |
| Public picture: home screen icon | `809738748:273` | 5300, 9078 | 1100 × 841 | no older frame, new | 24 | 0 | 6 | equal in every pixel | [approved, copy](kit/pair-logo-home.png) |
| Public picture: GitHub organization | `809738748:315` | 6500, 9078 | 1100 × 804 | no older frame, new | 17 | 0 | 5 | 1 pixels differ by at most 2 of 255 levels | [approved, copy](kit/pair-logo-github.png) |
| Public picture: Slack app | `809738748:350` | 7700, 9078 | 1100 × 816 | no older frame, new | 15 | 0 | 4 | equal in every pixel | [approved, copy](kit/pair-logo-slack.png) |
| Public picture: agent plugin | `809738748:378` | 8900, 9078 | 1100 × 560 | no older frame, new | 10 | 0 | 3 | equal in every pixel | [approved, copy](kit/pair-logo-plugin.png) |
| Public picture: link preview | `809738748:395` | 10100, 9078 | 1300 × 907 | no older frame, new | 8 | 0 | 1 | equal in every pixel | [approved, copy](kit/pair-logo-preview.png) |

Other top-level layers: 40; same picture before and after: 40; same stored description: 39 (the one that differs is the planned mode change, see below). Table: [others-kit.md](others-kit.md). Page [before](kit/page-before.png) and [after](kit/page-after.png).

### The mode of the group "Main color" (assigner, 2027-01-01 14:13Z)

The group "Main color" (`1046661126:163`) of "Kit foundations, Light" had the mode Dark stored on it, from before this task, while its stored colors were the Light values. The editor drew it Light, but a save could work the colors out again: in 1 of 2 rehearsals without the fix, 11 layers of the group turned Dark (the check caught it and the copy was restored).

- **Now the group stores the mode Light.** Only this was changed: the layer-by-layer check finds one difference on layers that were there before, the stored mode of this one layer, Dark → Light. Its colors and every other layer are as before.
- **"Kit foundations, Light" looks the same in every pixel**, in three pictures by the editor: before any change, after the change, and in a fresh editor after the save (the reopen). The same holds for "Kit foundations, Dark" and "Kit samples". Drawn from the file before and the file after, the sheet is equal in every pixel as well.
- A mode that is only cleared on a plain layer is not written by the editor's save (rehearsal 4: the file kept Dark). A mode that is set is written. This is why the group has Light stored, not "none".

**Other layers with a stored mode of their own**, read from the kit file before the change (whole file, every depth): three in all. Raw output: [kit-stored-modes.txt](kit-stored-modes.txt); its verdict counts only stored values of the other mode.

| Layer | Sheet | Stored mode | Stored colors under it | Fits? |
|---|---|---|---|---|
| `1046661126:163` "Group Main color" | Kit foundations, Light (no mode of its own, so Light) | Dark | 12 Light values, 2 the same in both modes, 0 Dark values | no: fixed in this task |
| `1046661126:1050` "Dark" | Kit samples (no mode of its own, so Light) | Dark | 498 Dark values, 16 the same in both modes, 0 Light values | yes: the group is the Dark half of the samples |
| `1480249724:902` "Kit foundations, Dark" | is the sheet itself | Dark | 613 Dark values, 14 the same in both modes, 0 Light values | yes |

Under the two Dark layers, 22 and 5 more paints are linked to settings whose value is a link to another role with an opacity (for example `app-input-fill`, `--ring-halo`). The reader used here cannot work those values out. Their stored colors are Dark values of the roles they point to (`#2e403d` is `--border` in Dark). So no other layer has a mode that does not fit its sheet.

### What the other documents have to take over

Nothing. The kit was saved, not published: the library `chorus-ui-kit` is still at revision `f847c552…`, published 2026-12-31 17:00Z, 38 parts (read before and after the kit save, same list). This task changed no set, no role and no value in the kit (118 settings before and after, same values), so a later publish brings nothing from this task either.

## Frame addresses

No address of a frame that was there before has changed. The replaced frames keep their address; only their name changed (see each document above). All other addresses in the tables above are new. Nothing was moved or removed apart from the inner layers of the replaced frames.

## Other points

- **How the roles arrived in the four screen documents.** These documents held the kit's roles only in part. One kit Badge was placed and removed again before the save; it brought all roles of its set (settings 38 → 76). After the save and a reopen the roles and the links to them are still there (assigner's condition of 12:33Z), checked in each reopen.
- **Inner layers of a replaced frame.** The editor gives some new inner layers the addresses that inner layers of the older frame had. An address of an inner layer of an older frame can now point to another layer. The frames themselves keep address, place and size.
- **`scripts/design/frame-map.json`** names `1:181` and `1:3` ("Settings and Admin"), `1:336` ("Ideas"), `1:3` and `1:532` ("Tasks") with the names of the old Pencil archive. The addresses still work; the file records where each archive frame went and was not changed (no code in this task).
- **The app has moved on since the draft was built** (build `56de27967`): the agents list (#350), tasks opening on Overview (#362) and others changed these screens after the approval. The copies show the approved frames, not the app of today.
- **Not part of this task:** the new sidebar with four main entries.

