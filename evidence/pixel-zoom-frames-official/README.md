# Pixel View design: the approved zoom and pan frames, copied into the official document (not for merge)

Evidence for Chorus task 6a15f392. The change is in the Pixel View design document in OpenPencil
(document `0c13f332-4701-4cf2-86f1-7fc39218c0b5`), named version
"Zoom and pan frames copied from the approved draft, 2026-12-30"
(revision `ea6ef034-939e-4dfb-8885-1662d559ae88`).
The document before the copy is the named version
"Waiting agents note: text corrected after the task review, 2026-12-29"
(revision `2c0cce47-8b28-438a-b7c0-6b722e96edb8`).

No file in this repository changes.

## What changed in the document

| What | Where | Layers |
|---|---|---|
| 11 frames approved with proposal f32aa16e, copied from the draft "Draft: Pixel View zoom and pan" (revision `29171dc9`) | Page "Pixel View", a new block below the `pvfs*` frames, from x 2200, y 7136 | 956 new |
| New note "NOTE Pixel View zoom and pan (proposal f32aa16e)" | Above the new block, at x 2200, y 6920 | 2 new |
| Older note `pvfsnote01`: the first sentence of "Scene art" | Where it was; the note is one line taller (263 to 284 px) | 2 changed (the text, and the note frame's height) |

The whole new block: [new-block.jpg](new-block.jpg). The new note: [note-new.png](note-new.png).
The older note before and after: [old-note-before.png](old-note-before.png), [old-note-after.png](old-note-after.png).
The page as a fresh editor opens it: [page-as-it-opens.png](page-as-it-opens.png).

## The 11 frames against the approved images

Left: the image captured when the proposal was approved. Right: the frame in the official document.

| Frame in the official document | Node | Same pixels as the draft frame | Pixels that differ from the approved image | Picture |
|---|---|---|---|---|
| Pixel Workspace zoom and pan - Normal size · Whole scene · Light | `1972911860:11` | yes | 0.1% | [compare](compare/normal-light.jpg) |
| Pixel Workspace zoom and pan - Normal size · Whole scene · Dark | `1972911860:94` | yes | 0.1% | [compare](compare/normal-dark.jpg) |
| Pixel Workspace zoom and pan - Full size · Zoomed in · Details open · Light | `1972911860:177` | yes | 0.1% | [compare](compare/full-light.jpg) |
| Pixel Workspace zoom and pan - Full size · Zoomed in · Details open · Dark | `1972911860:233` | yes | 0.1% | [compare](compare/full-dark.jpg) |
| Pixel Workspace zoom and pan - Button states · Light | `1972911860:289` | yes | 0.6% | [compare](compare/states-light.jpg) |
| Pixel Workspace zoom and pan - Button states · Dark | `1972911860:514` | yes | 0.6% | [compare](compare/states-dark.jpg) |
| Pixel Workspace zoom and pan - Phone upright · Whole scene · Light | `1972911860:739` | yes | 0.3% | [compare](compare/phone-whole.jpg) |
| Pixel Workspace zoom and pan - Phone upright · Zoomed in · Light | `1972911860:775` | yes | 0.3% | [compare](compare/phone-zoom.jpg) |
| Pixel Workspace zoom and pan - Phone upright · Zoomed in · Details open · Light | `1972911860:811` | yes | 0.7% | [compare](compare/phone-details-light.jpg) |
| Pixel Workspace zoom and pan - Phone upright · Zoomed in · Details open · Dark | `1972911860:863` | yes | 0.7% | [compare](compare/phone-details-dark.jpg) |
| Pixel Workspace zoom and pan - Phone sideways · Zoomed in · Details open · Light | `1972911860:915` | yes | 0.7% | [compare](compare/phone-side.jpg) |

- **Same pixels as the draft frame:** the draft's saved revision and the official document's saved revision were both
  drawn by the same renderer at twice the size, and every pixel of every frame was compared in all four channels.
  The compare script reports a difference for a pair that must differ (a Light frame against its Dark frame: 68.3%).
- **Against the approved image:** the approved images were drawn by the snapshot service, which draws text slightly
  differently. The differing pixels are at letter edges and underlines. The largest difference is the underline of
  the task link in the details panel, which the snapshot service draws thicker.
- The only change to the design of the frames is the name of each top-level frame, which got the prefix
  "Pixel Workspace zoom and pan - ". The frames were drawn again from their exported description, not copied node by
  node. The task review compared the 956 layers one by one: size, position, fills, text, fonts and effects are the
  same. It found that 126 layers keep editor data in another stored form (78 text layers without a "text direction:
  automatic" entry, 48 icon frames with an added "layout direction: automatic" entry) and that 76 shadows store one
  default setting explicitly. Both forms read as the same values, so nothing that is read or drawn differs.
- The 23 scene pictures in the frames are the same files as in the draft (same SHA-1 for each).

## No other frame changed

Compared layer by layer with revision `2c0cce47`: 1,307 layers before, 2,265 after.

- 958 layers are new: the note (2) and the 11 frames (956).
- 3 earlier layers differ: the page's list of children, the text layer of `pvfsnote01` (its text, its height and
  one stored editor setting, `autoRename`, now off), and the `pvfsnote01` frame (height 263 to 284 px).
- No earlier layer is gone, no top-level frame moved, and the variables are the same.

Drawn before and after, 32 of the 33 earlier top-level layers on both pages give the same picture file. The one that
differs is `pvfsnote01`. No two top-level layers on the page overlap; the note's lower edge is 76 px above the frames
under it.

## The sentence in `pvfsnote01`

| | Text |
|---|---|
| Before | "Scene art: captures of the real canvas from a production build with 20 seeded agents, with the canvas's transparent background, so each serves both themes: images/pixel-workspace-iso-scene-20-agents.png for the desktop frames, and -phone.png and -phone-landscape.png for the phone frames (name tags keep their size on a small scene, so they crowd as shown)." |
| After | "Scene art: captures of the real canvas (SceneCanvas) drawn alone in a test page with 20 agents, with the canvas's transparent background, so each serves both themes: one picture for the desktop frames, and one each for the portrait and the landscape phone frames (name tags keep their size on a small scene, so they crowd as shown). The commit and the picture sizes are in the waiting agents note." |

The rest of the note's text is the same, character for character.

## The agents in the scene pictures

The new frames show 20 invented agents that were made for the draft. The `pvfs*` and `ppa*` frames show another 20.
Four names are in both sets (Atlas, Nova, Orion, Quill); they are not meant as the same agents and stand in other
places. The new note says "20 invented agents of their own, not the 20 agents of the pvfs* and ppa* frames" and does
not name the four shared names. The task review noted this.

## After the last check

Opening the document in a fresh editor wrote a revision with the same design data and an empty preview picture.
One more save from the design tab gave revision `ea6ef034`, whose file is byte for byte the file that the
comparisons above ran on (revision `381962ab`). The named version is that revision.
