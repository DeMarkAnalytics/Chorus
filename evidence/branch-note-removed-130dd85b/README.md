# The note "Agents don't follow this option yet" removed from four frames (Chorus task 130dd85b)

Not for merge. Pictures and numbers for the task report. Every number comes from the check files of the run.

**Done: the note "Agents don't follow this option yet. For now it only records the choice." is gone from all four frames, 30 times in all. Every gap closed by itself. Both documents are saved and named. One thing outside the four frames changed in the stored data of "Projects", see "Side effect" below; no older frame differs in any pixel.**

Not verified by me. No release export was made. `docs/design.pen` was not touched.

## Named versions

| Document | Before (revision, version) | Now (revision, version) | Named version |
|---|---|---|---|
| Projects `4a653762` | `8dcaa1c5`, 18 | `7afc6bf4`, 20 | `d1937c03-aba9-41b5-8f1b-b95bd77a9e31` |
| Ideas `2c5f6d1a` | `3911ebb1`, 24 | `6a6cbe59`, 27 | `d9f3a0ee-f1a4-47df-b526-22438a3ff3dc` |

Both are named "Note that agents don't follow the option removed (task 130dd85b), 2027-01-02". The start revisions are the ones Bob named at 06:02Z. No other document of the workspace changed its revision during the run (document list read at 07:31Z and 07:57Z).

## Side effect outside the four frames

In "Projects", the save added the editor's stored entry `textDirection = AUTO` to 107 text layers. 6 are the reworded captions. **101 are in seven other top-level layers: every text of the Swarm block that task d0b88ff8 copied in** (its NOTE 1, then 12, 11, 12, 12, 10 and 43). The file before had no such entry on these 101 texts. (Of the 2057 texts of the document, 1451 had the entry before and 1558 have it now. None lost it.)

- This is the "text-direction entry" kind of Bob's list of 04:20Z on 863f4a2a. Its condition holds: all 54 other top-level layers of "Projects" are equal in every pixel, and no field of the 7403 layers outside the two frames differs.
- **The rehearsals did not show it.** On the copies (uploads of the same file) only the 6 captions got the entry. I did not look for the cause.
- "Ideas" has no such difference.

## The four frames, before and after

| Document | Frame | ID | Notes removed | Captions reworded | Size before | Size after | Pictures |
|---|---|---|---|---|---|---|---|
| Projects | Project settings — Branches section — Light | `109859348:9` | 6 | 3 | 1886 × 2231 | 1886 × 2103 | [before](projects-light-before.png) · [after](projects-light-after.png) · [side by side](projects-light-pair.png) |
| Projects | Project settings — Branches section — Dark | `109859348:365` | 6 | 3 | 1886 × 2231 | 1886 × 2103 | [before](projects-dark-before.png) · [after](projects-dark-after.png) · [side by side](projects-dark-pair.png) |
| Ideas | Idea panel — Feature branch — Light | `623432062:7` | 9 | 0 | 1440 × 2073 | 1440 × 1951 | [before](ideas-light-before.png) · [after](ideas-light-after.png) · [side by side](ideas-light-pair.png) |
| Ideas | Idea panel — Feature branch — Dark | `623432062:496` | 9 | 0 | 1440 × 2073 | 1440 × 1951 | [before](ideas-dark-before.png) · [after](ideas-dark-after.png) · [side by side](ideas-dark-pair.png) |

**What changed in the frames**

- **Projects, both frames:** 6 note boxes removed (one per state: desktop, phone, private project, and the three states of the section alone). The frame is 128 shorter.
- **Ideas, both frames:** 9 note lines removed (one per state of the card). The frame is 122 shorter.
- Every parent of a note has auto layout, so the layers below moved up by themselves. No layer was moved by hand, and no frame changed its place, width or name.
- **Caption A** (`109859348:15`, `:371`): "… Shown: off, as every project starts" is now "… Shown: off. New projects start with it on". The drawn switch stays off.
- **Caption B** (`109859348:315`, `:671`): "Off (default) — the ideas of the project …" is now "Off — the ideas of the project …". The state frames `109859348:314` and `:670` are renamed the same way.
- **Line under the title, Projects** (`109859348:12`, `:368`): " Note removed with Chorus#376" added at the end. It stays on one line (996 of 1200 wide).
- **Line under the title, Ideas** (`623432062:10`, `:499`): **left as it is.** It is 1102 wide in a box of 1200, and the added words are 164 wide, so it would wrap. This is computed from the stored line widths, not drawn. The line still reads "As built on demark/main 9ad65d8a9 (Chorus#236; …)".
- No color was renamed, linked or unlinked: the settings of both documents are unchanged (checked in the editor before the save).

## Checks on the saved files

| Check | Projects | Ideas |
|---|---|---|
| Layers in the file, before → after | 8115 → 8043 | 11601 → 11583 |
| Layers gone / of these planned (the note layers with everything inside) / layers new | 72 / 72 / 0 | 18 / 18 / 0 |
| Layers outside the two frames compared field by field / that differ | 7403 / 0 | 10623 / 0 |
| Inside the two frames: layers that differ, per frame | 39, 39 | 42, 42 |
| … of these with a field the plan does not allow | 0, 0 | 0, 0 |
| Note texts left / texts without outlines, per frame | 0 / 0, 0 / 0 | 0 / 0, 0 / 0 |
| Rows cut per state (gap + note), first frame | 16+38, 16+58, 16+38, 16+38, 16+38, 16+38 | 8+18, 8+36, 8+18, 8+18, 8+18, 8+18, 8+18, 8+18, 8+18 |
| Picture after against the picture expected from the file before, scale 1, whole frame: pixels that differ outside the caption boxes | projects-light: 0 small (largest 0), 0 larger, caption boxes 5097<br>projects-dark: 0 small (largest 0), 0 larger, caption boxes 5138 | ideas-light: 18 small (largest 1), 0 larger<br>ideas-dark: 0 small (largest 0), 0 larger |
| The same at scale 2 (Projects: each row of the frame by itself) | projects-light-row0: 0 small (largest 0), 0 larger, caption boxes 2514<br>projects-light-row1: 6 small (largest 3), 0 larger, caption boxes 2768, strip below 0<br>projects-light-row2: 0 small (largest 0), 0 larger, caption boxes 11478<br>projects-dark-row0: 0 small (largest 0), 0 larger, caption boxes 2524<br>projects-dark-row1: 6 small (largest 3), 0 larger, caption boxes 2770, strip below 0<br>projects-dark-row2: 0 small (largest 0), 0 larger, caption boxes 11507 | ideas-light: 138 small (largest 1), 0 larger<br>ideas-dark: 7 small (largest 1), 0 larger |
| Other top-level layers, all pages: in the file before / after | 56 / 56 | 69 / 69 |
| … without the two frames: same ID, name, page, place and size | 54: yes | 67: yes |
| … drawn from both files / equal in every pixel and channel / differ | 54 / 54 / 0 | 67 / 67 / 0 |
| … of these drawn at scale 1 (too large for scale 2) / without a picture | 2 (1:1861 1886x2797, 1:2296 1886x2797) / 0 | 0 (—) / 0 |
| Pages in the file | Projects: 42 · Icons: 8 · OpenPencil library definitions (hidden): 3 · Archive: 3 | Ideas: 64 · Icons: 4 · Internal Only Canvas (hidden): 0 · OpenPencil library definitions (hidden): 1 |
| Document root | 179 fields and 2 -> 2 stored entries compared; differences: 0 on the root, 0 pages new, gone or changed | 179 fields and 2 -> 2 stored entries compared; differences: 0 on the root, 0 pages new, gone or changed |
| SHA-256 of the file before | `0331abeaf30fb85a…` | `df92d4842618188a…` |
| SHA-256 of the file after | `1db4250f047e4c1f…` | `4e22ef438ad558aa…` |

**How to read the picture check.** The expected picture is made from the picture of the file before: in each state the rows of the gap and the note are cut out and the rest is moved up. The caption boxes that were reworded are left out and counted by themselves. A pixel that differs by 1 to 4 levels of 255 in one channel counts as "small"; more than 400 small ones or a single larger one fails the check. I set this limit in the rehearsal.

- **Projects:** 0 pixels differ at scale 1. At scale 2 the whole frame is too large for the renderer (over 4096 × 4096 it draws reduced), so each of its three rows was drawn by itself: 6 small pixels in row 1 of both frames, on the two upper corners of the desktop Delete button (largest 3 levels).
- **Ideas:** 18 small pixels at scale 1 in Light, in one column of 18 rows between the two panels, where the soft shadow of the panels fades out (the panels got shorter); 0 in Dark. At scale 2: 138 in Light and 7 in Dark. The largest difference is 1 level everywhere.
- The two "Design section" frames of "Projects" (`1:1861`, `1:2296`) are too large for scale 2 and were compared at scale 1.

**In the editor** (after the save, on a fresh open): both documents open without an error, each frame drawn there equals the picture taken in the editor right before the save in every pixel, 14 kit copies in "Projects" and 4 in "Ideas" all have their component, the file export works, and the open did not change the saved file.

## Which fields differ inside the frames

- **Projects, Light** (layers 356 → 320): 10 × ancestor: derivedLayout,height; 3 × caption: derivedTextGlyphs,text; 9 × ancestor: height; 6 × ancestor: childIds,height; 3 × other: derivedLayout,y; 6 × other: y; 1 × ancestor: height,y; 1 × ancestor+renamed: height,name
- **Projects, Dark** (layers 356 → 320): 10 × ancestor: derivedLayout,height; 3 × caption: derivedTextGlyphs,text; 9 × ancestor: height; 6 × ancestor: childIds,height; 3 × other: derivedLayout,y; 6 × other: y; 1 × ancestor: height,y; 1 × ancestor+renamed: height,name
- **Ideas, Light** (layers 489 → 480): 10 × ancestor: derivedLayout,height; 14 × ancestor: height; 2 × stretched: height; 9 × ancestor: childIds,derivedLayout,height; 4 × other: y; 3 × ancestor: height,y
- **Ideas, Dark** (layers 489 → 480): 10 × ancestor: derivedLayout,height; 14 × ancestor: height; 2 × stretched: height; 9 × ancestor: childIds,derivedLayout,height; 4 × other: y; 3 × ancestor: height,y

"ancestor" is a frame around a removed note: it got shorter, and its list of children lost the note. "other" is a layer below a note: only its y changed. "stretched" is the 1 wide line beside the timeline. "derivedLayout" is the editor's stored result of the auto layout. No layer has a field the plan does not allow.

## The stored record of every layer that is in both files (the editor's raw record and its entries)

**Projects** — layers in both files: 8043 older, 0 with the new prefix

- 107 layers: `pluginData open-pencil/textDirection` — e.g. undefined -> "AUTO" at 109859348:12 TEXT "State caption" — in: 43 × 1491748012:277 "Project settings, Team, role Helper, Light"; 12 × 1491748012:86 "Project settings, General, switch Swarm, Light"; 12 × 1491748012:162 "Project settings, General, switch Swarm,
- 54 layers: `source.fig.rawSize.y` — e.g. 2231 -> 2103 at 109859348:9 FRAME "Project settings — Branches se" — in: 27 × 109859348:9 "Project settings — Branches section (One feature branch per "; 27 × 109859348:365 "Project settings — Branches section (One feature branch per "
- 20 layers: `source.fig.rawTransform.m12` — e.g. 1186 -> 1132 at 109859348:103 FRAME "Button — Save changes (existin" — in: 10 × 109859348:9 "Project settings — Branches section (One feature branch per "; 10 × 109859348:365 "Project settings — Branches section (One feature branch per "
- 6 layers: `source.fig.rawNodeFields.textData.characters` — e.g. "As built on demark/main 9ad65d8a9 (Chorus#236). The switch  -> "As built on demark/main 9ad65d8a9 (Chorus#236). The switch  at 109859348:12 TEXT "Sta — in: 3 × 109859348:9 "Project settings — Branches section (One feature branch per "; 3 × 109859348:365 "Project settings — Branches section (One feature branch per "
- 6 layers: `source.fig.rawNodeFields.derivedTextData.baselines[].width` — e.g. 832.80029296875 -> 996.4068603515625 at 109859348:12 TEXT "State caption" — in: 3 × 109859348:9 "Project settings — Branches section (One feature branch per "; 3 × 109859348:365 "Project settings — Branches section (One feature branch per "
- 6 layers: `source.fig.rawNodeFields.derivedTextData.baselines[].endCharacter` — e.g. 165 -> 194 at 109859348:12 TEXT "State caption" — in: 3 × 109859348:9 "Project settings — Branches section (One feature branch per "; 3 × 109859348:365 "Project settings — Branches section (One feature branch per "
- 6 layers: `source.fig.rawNodeFields.derivedTextData.glyphs.length` — e.g. 165 -> 194 at 109859348:12 TEXT "State caption" — in: 3 × 109859348:9 "Project settings — Branches section (One feature branch per "; 3 × 109859348:365 "Project settings — Branches section (One feature branch per "
- 6 layers: `source.fig.rawNodeFields.derivedTextData.fontMetaData[].fontDigest` — e.g. bytes:20 -> bytes:20 at 109859348:12 TEXT "State caption" — in: 3 × 109859348:9 "Project settings — Branches section (One feature branch per "; 3 × 109859348:365 "Project settings — Branches section (One feature branch per "
- 6 layers: `source.fig.rawNodeFields.derivedTextData.logicalIndexToCharacterOffsetMap.length` — e.g. 165 -> 194 at 109859348:12 TEXT "State caption" — in: 3 × 109859348:9 "Project settings — Branches section (One feature branch per "; 3 × 109859348:365 "Project settings — Branches section (One feature branch per "

**Ideas** — layers in both files: 11583 older, 0 with the new prefix

- 76 layers: `source.fig.rawSize.y` — e.g. 2073 -> 1951 at 623432062:7 FRAME "Idea panel — Feature branch (D" — in: 38 × 623432062:7 "Idea panel — Feature branch (Default / On / Off, theme, work"; 38 × 623432062:496 "Idea panel — Feature branch (Default / On / Off, theme, work"
- 14 layers: `source.fig.rawTransform.m12` — e.g. 397 -> 371 at 623432062:95 FRAME "OverviewTimeline (existing, sh" — in: 7 × 623432062:7 "Idea panel — Feature branch (Default / On / Off, theme, work"; 7 × 623432062:496 "Idea panel — Feature branch (Default / On / Off, theme, work"

The lists above compare the file before with the file the document holds now. Besides the text-direction entries they show only the change itself (heights, places, the reworded texts with their line data and font digest).

**Page order, Ideas.** The save wrote the page "Icons" before "Ideas" in the file (sort key of "Ideas" `!` → `[`). One repair put it back (`[` → `!`), as in the rehearsal. "Projects" did not need a repair. In a fresh editor "Ideas" lists its tabs as Icons, Ideas; it did so before the change too.

## Compared with the screenshots on T5 (Chorus#376, pictures at `a93f8bb0`)

After the change the two places match the screen: in the Branches section the switch row is followed by "Save changes" with no note between them, and the Feature branch card ends with its explaining line. These differences are in the frames as they were before this task. I left them as they are:

1. **Projects, desktop state: the switch is drawn off.** T5's screenshot shows it on. The caption beside it now says "Shown: off. New projects start with it on" (Bob, 06:20Z).
2. **Colors.** The frames carry the UI Kit's present colors (dark green primary). T5's screenshots show the copper primary.
3. **Font.** The frames use IBM Plex Sans, the screenshots show the system font.
4. **Sample data.** T5: project "Demo project", a box "No design plugin is enabled…", no designer chosen; the idea panel shows "On, from the project" with a branch name. The frames show other sample values.
5. **Idea panel: T5's screenshot has a "References" section under Lineage.** The two "Ideas" frames do not have it.
6. **Ideas, state "Default, from the project"** shows Off ("Shown: the project's switch is off"). That is still a real state; a new project now starts with the switch on.

## Every revision of the run

| Document | Revision | Version | Made by |
|---|---|---|---|
| Projects | `09a0a172` | 19 | checkpoint of the editor while the notes were removed (07:35Z) |
| Projects | `7afc6bf4` | 20 | the save; named |
| Ideas | `acf906f9` | 25 | checkpoint of the editor while the notes were removed (07:45Z) |
| Ideas | `12c29a7c` | 26 | the save |
| Ideas | `6a6cbe59` | 27 | the page-order repair; named |

All file checks ran on the named revisions, and again on the files downloaded after the naming (same bytes as the last file the run checked). The two checkpoints were not downloaded.

## Rehearsals

Four rounds on six fresh copies, before anything was opened in the official documents.

- **Round 1:** "Ideas" passed. "Projects" stopped at my own check: it read the text outlines from the editor's memory, which has none right after a rewording. The check now reads the file the editor would write.
- **Round 2:** "Projects" passed (notes and captions A and B).
- **Round 3, whole driver:** "Ideas" passed. "Projects" went the way back: after the page-order repair the hidden library page was last in the root's list, and my layer check counted that as a difference. The restore worked, and the restored file equals the named version. The check now names this case and allows it. It did not occur in the official run.
- **Round 4:** "Projects" passed with the final driver and caption C.

The official run passed at the first try, so no restore was needed there. The six copies are in the Trash.

## Criteria

1. **Note gone, caption right, frames match T5:** 0 note texts left in the four frames; captions as above; the comparison with T5 and the six differences left as they are: section above.
2. **Saved, and snapshots on this task:** named versions above; the pictures before and after are in the first table. Chorus has design links only on proposals and documents, so the snapshots are these pictures.

