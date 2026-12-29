# Pixel View design: waiting agents note and new scene pictures (not for merge)

Evidence for Chorus task 54c49abc. The change is in the Pixel View design document in OpenPencil
(document `0c13f332-4701-4cf2-86f1-7fc39218c0b5`). It has two named versions:

1. "Waiting agents note and new scene pictures, 2026-12-29" (revision `c97ed7db-86e6-40e9-9b90-00fd5704566f`):
   the note and the pictures. The task review read this version.
2. "Waiting agents note: text corrected after the task review, 2026-12-29"
   (revision `2c0cce47-8b28-438a-b7c0-6b722e96edb8`): the same, with the note's text corrected. This is the current one.

No file in this repository changes, and `docs/design.pen` is as it was.

## What changed in the document

| What | Where | Layers |
|---|---|---|
| New note "NOTE Pixel View waiting agents sit and wander (task 535f8b70)" | Page "Pixel View", below the scope picker frames | 2 new (frame and text) |
| Scene picture replaced | The 14 shipped frames `pvfs*` and `ppa*`, Light and Dark | 14 picture fills |
| Selection ring moved under Juno's new seat | The 4 desktop frames with details: `pvfsLND0`, `pvfsDND0`, `pvfsLFD0`, `pvfsDFD0` | 4 positions |

Compared layer by layer with the revision before (`f02210ec`): 1,305 layers before, 1,307 after. The 2 new layers,
the 14 fills, the 4 ring positions and the page's list of children are the only differences. The other 14 top-level
frames of the page render to the same pixels before and after.

## Text correction after the task review

The task review passed the first version with notes on four sentences of the note. The second version corrects them.
Compared layer by layer with the first version, 1 of 1,307 layers changed: the note's text. The other 28 top-level
frames render to the same pixels, and the note frame has the same size and place.

| Sentence | First version | Current version |
|---|---|---|
| Rest | "once every waiting agent sits nobody gets up for 10 s" | "once nobody is on a round, nobody gets up for 10 s" |
| Walks | "A walk goes around an agent that sits or stands in its way" | "A walk is planned around an agent that sits or stands in its way" |
| Phone portrait | "the characters are 13 px tall, so every waiting agent stays on the seat it first took" | "the characters are under 20 px tall (13 px as drawn), so no waiting agent starts a round" |
| Phone landscape | "they are just over 20 px tall and wander" | "they are 20 px tall as drawn and wander" |
| Pictures | (no sentence) | "These are the boxes of the pictures they replace. The scene area has no padding at this commit, so in the app the scene reaches the area's border and is a little larger than in these frames." |

`after/note-waiting-agents.jpg` and `page-as-it-opens.jpg` show the current version. The note of the first version is
in this folder at commit `05a713240b5377ecd0061ec6ebf90d24665230f8`.

## Where the pictures come from

- **Code:** `main` at `6426a1a7`, which has Chorus#227 (`c2db76ce`) and the later scene changes #249, #285 and #315.
- **How:** the real `SceneCanvas` component drawn alone in a test page (`harness/`), not the whole app. The 20 agents
  are placed with `assignHomeSlots` and `placeAgents`, as `pixel-canvas-widget.tsx` places them. The picture is the
  canvas's own pixels with its transparent background, so one picture serves Light and Dark.
- **Roster:** the 20 agents of the old pictures, with the same activities (6 working, 4 waiting, 4 researching,
  3 planning, 3 idle).
- **Random places:** waiting agents pick seats and spots at random, so each picture is one moment of a recorded series.

| Picture | Size | Used by | Moment |
|---|---|---|---|
| `pictures/desktop.png` | 1392 × 774 | 10 desktop frames | 343 s after the scene opened. Juno sits in a library armchair, Nova on a stool, Vega on a pouf, Kepler stands at a spot. |
| `pictures/phone.png` | 668 × 396 (pixel ratio 2) | 2 phone portrait frames | About 14 s after the scene opened, Juno selected. Characters are 13 px tall, so nobody wanders. |
| `pictures/phone-landscape.png` | 1036 × 576 (pixel ratio 2) | 2 phone landscape frames | 138 s after the scene opened, Juno selected. Characters are 20 px tall, so they wander. |

The landscape picture is the middle 1036 px of a canvas 1620 px wide: the canvas now covers the width of its box, and
the scene sits in its middle. Nothing is drawn outside that middle part. The old landscape picture was 1036 × 577.

The picture sizes are the boxes of the pictures they replace. The scene area has no padding at this commit, so the app
draws the scene a little larger than these frames show it: by the review's reckoning from the code, about 14 px tall
characters in phone portrait and about 22 px in phone landscape. The behaviour is the same at both sizes (under 20 px
nobody starts a round, from 20 px they wander).

## Files

- `after/`: every changed frame and the note, drawn from the saved revision with OpenPencil's headless renderer at 2x.
  The frames are from the first version and the note is from the current one.
- `compare/`: the same frames, before on the left and after on the right, at half that size.
- `ring-close-up.jpg`: the ring layer in the four frames with details (full size Light and Dark, normal size Light
  and Dark), and last the ring as the canvas draws it for a selected Juno at the same moment. On the canvas Juno's
  legs cover part of the ring; the layer is drawn on top, as it was before.
- `page-as-it-opens.jpg`: the page in a newly opened editor, with the note at the lower right.
- `pictures/`: the three pictures as they are stored in the document.
- `harness/`: the test page (`entry.tsx`, `index.html`), the roster (`agents.json`), the script that records a series
  (`series.mjs`) and the one that makes contact sheets (`sheet.py`). Paths in them are those of the machine they ran on.

## Checks

- Each picture layer's hash in the saved document equals the SHA-1 of its file in `pictures/`.
- The ring layers sit within half a pixel of the ring the canvas draws (measured in the full size frames; the normal
  size frames use the same position scaled by 1190 / 1392).
- Every changed frame and the note were looked at one by one, in the editor before saving.
- First version: the newly opened editor wrote a revision of its own. That revision's file is byte for byte the saved one.
- Current version: the newly opened editor showed the whole page and wrote no revision.
