# Permission help texts copied into the official design (Chorus task 7087aa8e)

Not for merge. These pictures are drawn from the saved OpenPencil documents after the copy.

The 13 frames that BillW approved on 2026-12-26 (draft file, revision `cb2841ce`) are now in two official documents:

| Document | Frames added | Saved revision | Named version |
|---|---|---|---|
| Agents | 11 approved frames and 1 note about the replaced frames | `7aafb0e5` | Permission help texts copied in (task 7087aa8e), 2026-12-29 |
| Settings and Admin | 2 approved frames and 1 note about the replaced frame | `728fa130` | Permission help texts copied in (task 7087aa8e), 2026-12-29 |

## Agents

The old frames `GzE00` and `g9xEOQ` with the new note above them:

![Old Create Agent and Edit Agent frames with the note](agents-old-frames-with-note.png)

The 11 copied frames, at the bottom of the Agents page:

![The 11 copied frames](agents-new-frames.png)

The whole Agents page. The note and the two old frames are at the top, the copied frames at the bottom:

![Agents page](agents-page.png)

## Settings and Admin

The two copied onboarding frames, the old frame `SEU2G` to the right of them, and the new note above it:

![Onboarding frames, old frame and note](settings-onboarding-with-note.png)

The whole Settings and Admin page:

![Settings and Admin page](settings-page.png)

## Checks

All pictures in the checks are drawn from the saved files with the headless renderer at 2x.

- **Same pixels:** each of the 13 copied frames is identical to the same frame of the draft file at revision `cb2841ce` (13 of 13, 0 differing pixels).
- **Same texts:** the text layers of each copied frame equal the draft's, in the same order (13 of 13 frames, 2,727 words).
- **Approved texts:** the five new texts equal `messages/en.json` on `demark/main` (`8ffe642af`) and are whole text layers in the copied frames.
- **Other frames unchanged:** every top-level layer that was in the documents before draws the same picture and has the same name, page, position and size (Agents 54 of 54, Settings and Admin 25 of 25). No layer was removed.
- **Layer data:** in Settings and Admin no existing layer changed. In Agents the editor rewrote stored editor data on 176 layers of five frames on the Archive page (the order of entries on 148, and the default "direction: auto" entry added on 28). Their pictures are the same.
- **Colors:** both documents still have one variable collection, the UI Kit's, with unchanged values.

## Note texts corrected on 2026-12-30

Text only, in the two amber notes above the old frames. The pictures are drawn from the saved files.

**Agents**, revision `5144d9d8`, named version "Permission note corrected (task 7087aa8e), 2026-12-30":

![Agents: the corrected note with the two old frames](agents-old-frames-with-note-corrected.png)

**Settings and Admin**, revision `aa009f62`, named version "Permission note corrected (task 7087aa8e), 2026-12-30":

![Settings and Admin: the corrected note with the old frame](settings-old-frame-with-note-corrected.png)

Compared with the saved files of the revisions before (`7aafb0e5` and `728fa130`), layer by layer:

- **Agents:** three text layers of the note changed (title, first paragraph, the paragraph on the older parts). No layer was added, removed or moved: 10,641 layers. The note keeps its size and place.
- **Settings and Admin:** one text layer of the note changed. The note is 20 px taller and grew upward, so its lower edge is where it was. The two paragraphs under the changed one moved down 20 px inside the note. No layer was added or removed: 2,539 layers.
- **Stored editor data:** the editor rewrote it on other text layers when it saved (Agents: the default "direction: auto" entry added on 397; Settings and Admin: the same entry added on 51 and the order of entries changed on 468). Variable bindings and pictures are the same.
- **Page order:** the same as before in both files (checked in the saved file and on a fresh open).
