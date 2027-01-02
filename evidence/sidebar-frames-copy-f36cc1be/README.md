# New sidebar in the official "Projects" design document (Chorus task f36cc1be)

Evidence for the copy of the approved sidebar frames into the official OpenPencil document "Projects". Not for merge.

- Source: frames 03 and 04, Light and Dark, of "Draft: Sidebar with the main four always visible" at revision `3e5a9f17` (proposal 4129444b, built in Chorus#373 and #382).
- Document "Projects" (`4a653762`): before revision `7afc6bf4` (version 20, named version `d1937c03`), after revision `531a37c4` (version 22, named version `34cdb845`).
- Every number on this page comes from a check of the two saved files (before and after). No editor was open for these checks.

## The four new frames

They stand as one block at the end of the page "Projects", below a NOTE. In each picture the approved frame is on the left and the copy in the official document on the right, both drawn from the saved files by the same renderer.

| Frame | Layer | Place (x, y) | Size | Layers | Linked colors | Typed colors, equal to the draft | Picture against the approved frame | Approved and copy |
|---|---|---|---|---|---|---|---|---|
| 03 Project Overview, project options under Projects, desktop, Light | `231720750:65` | 954, 16152 | 1440 × 968 | 320 | 198 | 12 | equal in every pixel | [picture](real/pair-overview-light.png) |
| 03 Project Overview, project options under Projects, desktop, Dark | `231720750:385` | 2494, 16152 | 1440 × 968 | 320 | 198 | 12 | equal in every pixel | [picture](real/pair-overview-dark.png) |
| 04 Phone menu while a project is open, project options under Projects, Light | `231720750:705` | 4034, 16152 | 390 × 960 | 361 | 219 | 13 | equal in every pixel | [picture](real/pair-menu-phone-light.png) |
| 04 Phone menu while a project is open, project options under Projects, Dark | `231720750:1066` | 4524, 16152 | 390 × 960 | 361 | 219 | 13 | equal in every pixel | [picture](real/pair-menu-phone-dark.png) |

![03 Light, approved and copy](real/pair-overview-light.png)
![03 Dark, approved and copy](real/pair-overview-dark.png)
![04 Light, approved and copy](real/pair-menu-phone-light.png)
![04 Dark, approved and copy](real/pair-menu-phone-dark.png)

Besides the pictures, every layer of the four frames was compared with the approved one: the same paints, roles and texts (837 linked paints and 374 texts, counted with the block note and the note above `1:66`), the same stored look and layout (only the place of each frame on the page differs), and for all 370 texts the same stored line height, font size, height and baseline.

The typed colors are the ones the draft has: the fill and the letters of the six project icons in the list (12 per frame) and the black layer at 50 % over the page behind the phone menu (1 in each phone frame).

The NOTE of the block (`231720750:63`, at 954, 15710, 1440 × 242):

![NOTE of the block](real/note.png)

## Before and after

The older frame is on the left, the new Light and Dark frames are next to it. The older frames had no Dark version.

Project Overview: `1:66` (before), then the new 03 Light and 03 Dark.

![Overview: old, new Light, new Dark](real/old-new-overview.png)

Phone menu of a project: `1:758` (before), then the new 04 Light and 04 Dark.

![Phone menu: old, new Light, new Dark](real/old-new-phone-menu.png)

The page "Projects" before and after (the block is at the lower left, the note above `1:66` at the top):

| Before | After |
|---|---|
| ![page before](real/page-before.png) | ![page after](real/page-after.png) |

## The two older frames of a project page with the first sidebar

- **`1:66` "Chorus - Project Overview" stays where it is**, unchanged, with a note above it (`231720750:1431`, at 4034, −308, 1440 × 208). Reason: no other frame shows the four number cards, the task pipeline and the recent activity of the Overview page. The built page shows them on its Stats tab, and no frame shows that tab.

![note above 1:66](real/keepnote.png)

- **`1:758` "Mobile - Drawer Open" is on the page "Archive" now**, with the same ID, name, size (390 × 844) and place (7904, 2600). Its 67 layers differ in nothing but the page they are on. A dated note stands above it (`231720750:1435`, at 7904, 2212, 1200 × 288). Behind its menu it shows only a dark layer and no page, so it shows nothing that no other frame has.

![note on the Archive page](real/archnote.png)

The page "Archive" before and after:

| Before | After |
|---|---|
| ![Archive before](real/archive-before.png) | ![Archive after](real/archive-after.png) |

## Every older frame compared

The file before has 53 top-level layers on the pages a person sees (Projects 42, Icons 8, Archive 3). Each was drawn from the file before and from the file after: 53 of 53 are equal in every pixel (all four channels), and 53 of 53 have the same stored description. The table is in [older-layers.md](older-layers.md).

Layer by layer, with the hidden page of library definitions: 56 top-level layers with 8038 layers, none with a difference in what the file reader gives. The settings: 79 before, 83 after; none of the 79 changed. Gained with the kit's Logo part, which was placed for a moment to bring the two roles the frames lacked (`--logo`, `--logo-dot`) and removed before the save: `--logo`, `--logo-dot`, `--logo-tile`, `--logo-on-tile`. Component copies: 14 before, 14 after.

Layers in the file: 8043 before, 9419 after; 1376 added (block note 2, the four frames 320 + 320 + 361 + 361, note above `1:66` 4, Archive note 8), none removed.

### Stored editor records of older layers that differ

Nothing in these changes the look. Every older frame is equal in every pixel.

| Kind | Layers | Where |
|---|---|---|
| Sort key of a definition on the hidden page "OpenPencil library definitions"; the order of the three is the same | 3 | Graph Node `F` → `!`, lucide/lightbulb/15x15 `FO` → `#`, lucide/chevron-right/12x12 `GO` → `$O` |
| The layout field `stackReverseZIndex`, stored as `false` before, is not stored after. None of these layers has auto-layout, and the file reader gives `false` before and after | 16 | the two icon definitions on the hidden page, the two icon copies inside the Graph Node definition, 6 inner copies in `1:1638` (page Projects) and 6 in `1:1511` (page Archive) |
| Sort key of the moved frame (planned) | 1 | `1:758` `-` → `l` |

The three rehearsals on throwaway copies of the file did not show the first two kinds. The assigner accepted both on the task before the submit.

The document root and the four pages: no field differs, the page order is the same (Projects, Icons, Archive), and no repair of the page order was needed.

## Reopen check

A fresh editor opened the saved document: every page loads, no copy lacks its component, the document exports. Pictures taken in the editor at the save against pictures after the reopen:

| Frame | Pixels that differ | Where |
|---|---|---|
| 03 Light | 7 | inside 2 icon boxes, at most 4 in one icon |
| 03 Dark | 8 | inside 2 icon boxes, at most 4 in one icon |
| 04 Light | 5 | inside 1 icon box |
| 04 Dark | 5 | inside 2 icon boxes, at most 4 in one icon |
| block note, note above `1:66`, `1:66`, Archive note, `1:758` | 0 | |

The highest level difference is 21 of 255. The icon boxes were measured from the saved file in this job (31 icons per desktop frame, 38 per phone frame, 2 px margin). The saved file was the same after the reopen.

## Frames that still show an older sidebar

The list per document is in [old-sidebar-frames.md](old-sidebar-frames.md). It was read from the saved files (menu words in a column at the left edge of each top-level frame) and each frame was looked at.

## Differences between the approved frames and the built sidebar

The frames were copied as approved. Against the built sidebar (Chorus#373 and #382):

- The frames show the LineShaft name, logo and colors. The app has the Chorus look.
- The frames use Geist. The app shows the system font, so the project name in the name row is cut one letter earlier in the app.
- The builder measured the phone menu at 1057.5 px; the frame's caption says 1057 px.
- Order, line at the left side, indent, row heights and distances are the same.
