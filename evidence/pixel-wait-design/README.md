# Pixel View design: waiting agents note and new scene pictures (not for merge)

Evidence for Chorus task 54c49abc. The change is in the Pixel View design document in OpenPencil
(document `0c13f332-4701-4cf2-86f1-7fc39218c0b5`), saved as the named version
"Waiting agents note and new scene pictures, 2026-12-29" (revision `c97ed7db-86e6-40e9-9b90-00fd5704566f`).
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
| `pictures/phone-landscape.png` | 1036 × 576 (pixel ratio 2) | 2 phone landscape frames | 138 s after the scene opened, Juno selected. Characters are just over 20 px tall, so they wander. |

The landscape picture is the middle 1036 px of a canvas 1620 px wide: the canvas now covers the width of its box, and
the scene sits in its middle. Nothing is drawn outside that middle part. The old landscape picture was 1036 × 577.

## Files

- `after/`: every changed frame and the note, drawn from the saved revision with OpenPencil's headless renderer at 2x.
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
- The newly opened editor wrote a revision of its own. That revision's file is byte for byte the saved one.
