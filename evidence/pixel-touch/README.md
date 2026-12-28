# Pinch, drag and the three buttons on phones and tablets: run evidence

Not for merge. Scripts, raw results and pictures for the pull request of branch `marvin/pixel-touch-840c4a4e`. All agent names are invented.

The scripts drive a local production build with Playwright. They log in with the local default user, whose name and password they read from the worktree's `.env` when they run. Touch input is real multi-touch: Chromium's `Input.dispatchTouchEvent` with phone or tablet emulation, which goes through the browser's own gesture handling (`touch-action`, scrolling, page zoom, the click after a tap).

The checks in the built app were run on 2026-12-28 against a production build of `2d6376d8f`, the head after the second round of the review loop. (An earlier run of the same checks, on `464c1283c`, is in the history of this branch.) Frame rates, time until sharp and memory were measured the same day on `6be64fa61`, before the review's fixes; `docs/pixel-view-budget.md` on the branch says what those change in the measured path. `results/earlier/` is older still.

## Checks in the built app

| What | Result | Log |
| --- | --- | --- |
| Phone upright, 390 × 844, ratio 3, full size (Chromium, real touches) | 42 of 42 | `results/checks/checks-phone.log` |
| Phone sideways, 844 × 390, ratio 3 | 37 of 37 | `results/checks/checks-sideways.log` |
| Tablet, 820 × 1180, ratio 2, full size | 40 of 40 | `results/checks/checks-tabletFull.log` |
| Tablet, normal size | 33 of 33 | `results/checks/checks-tabletNormal.log` |
| A low window: the buttons hide when a bottom panel leaves less than 152 px | 7 of 7 | `results/checks/checks-low.log` |
| WebKit 27.2 (Playwright): layout, `touch-action`, a tap on a name tag, the panel, a tap on Zoom in, no tooltip | 23 of 23 | `results/checks/webkit.log` |
| The flat 2D view on a phone and a tablet | 8 of 8 | `results/checks/flat.log` |
| The mouse build's checks (wheel, drags, keys, buttons, slides) with three sections added here, Chromium, normal and full size | 131 of 131, 137 of 137 | `results/checks/mouse-chromium-*.log` |
| The same in Firefox. The first run at full size had 136 of 137: a click on a name tag also hit Indigo, one of the four agents that walk on their own, as it passed under the tag (`mouse-firefox-full-run1.log`). The second run is the log | 131 of 131, 137 of 137 | `results/checks/mouse-firefox-*.log` |
| Base build against this head: the cursor on a grid over the scene and the result of every pair of press place and release place (below) | see below | `results/compare/` |

- **`scripts/checks.mjs`** covers the pinch and its limits, the point between the fingers, drags, taps on agents and name tags whole and zoomed, a pinch that starts above or below the room, interrupted gestures (a drag and a pinch that the browser cancels, and the touch after them), the details panel along the bottom and on the right, turning the device, the buttons, and that the page itself never zooms or scrolls.
- **`scripts/mouse.mjs`** is the check script of the mouse build (`evidence/pixel-zoom-pan` on its own branch), with two changes. The cursor is read from the scene box, which now takes the pointer, not from the canvas. And three sections are new. `afterbutton`: a mouse click on two zoom buttons, then a click on an agent, which selects. `gapcursor`: the gaps between the zoom buttons show the arrow while the room next to them shows the grab hand. `press`: a mouse press on a zoom button that is released over an agent, and a press on the scene that is released over a button. In both the browser sends the click to the scene box, and nobody is selected.
- **New in `scripts/checks.mjs` after the local review:** after a tap on a button the keyboard's focus still opens a tooltip; during the slide back to the whole scene `touch-action` stays `none` (first `pan-y` 180 ms or more after the click); two fingers that rest on the whole scene and tremble by half a pixel zoom nothing, and a pinch from there still zooms.
- **Break checks:** `scripts/mutate-pixel-touch.py` breaks the code one way at a time and runs the five test files of this change. `results/break-checks.log` is its run at `2d6376d8f`: 110 breaks, 109 caught by a failing test. The one that is left (the flat view counting a covered scene) changes nothing: the flat view has no scene.
- **Base against head, for the mouse** (`scripts/mdiff.mjs`, `scripts/mdiff-compare.mjs`, results in `results/compare/`). The review loop twice found a mouse behaviour on a desktop that differed from the base without being named. So the script records one build at a time, the base `28de22446` and the head `2d6376d8f`, in Chromium: the cursor under the pointer at about 4,000 points over the scene box (every 32 px, and every 2 px around the buttons) in four states (whole scene, details open, zoomed in, zoomed in with details), and what a mouse press at one kind of place that is released at another does (agent, a second agent, floor, empty space above and below the room, button, gap between buttons, the count text, outside the scene, the details panel): who is selected, whether the scene moved, who got the click.
  - **Window 1920 × 1080** (the room fills the box): the same result for all 162 pairs, and the same cursor everywhere. The gaps between the buttons are `auto` in the base and `default` in the head, which is the same arrow.
  - **Window 1000 × 1000** (empty space above and below the room): 216 of 230 pairs the same. The 14 others are two of the differences the pull request names: with details open a drag can start on the empty space and moves the scene (10 pairs), and without room to move a press on the empty space that is released over an agent selects it (4 pairs; the count text lies on the empty space). The cursor differs only by the grab hand on the empty space while a drag can start there.
  - **Not compared:** a window of phone size, which differs as a whole (buttons, bringing into view, the panel), the right mouse button, and Firefox. A pair with an agent drawn behind a zoom button did not occur in these states; that difference has its own unit test.
- **WebKit** here is Playwright's build on Linux, with a pointer of type `touch` from the script. It shows that the layout and `touch-action` are the same there. Real pinching on a device was tried after the merge, in the deployed app at `da488db7f`: it works (2026-12-28). The files of this change are the same there as at `2d6376d8f`; the checks above were not run again on a build of the merge commit.
- **Checks that looked at a walking agent.** The four agents that wait get up and walk on their own time, and the scene shows a selected agent once and does not follow it, as in the mouse build. In single runs a check that needs an agent or its name tag to stay where it is had picked one of them (after turning the device, and when comparing name tags before and after a touch). Those checks now leave the waiting agents out (`WALKERS` in `checks.mjs`) and pick an agent at rest (`resting`). `scripts/turnrep.mjs` repeats the turn alone and prints where the agent is at several times after it.

## Frame rates (PRD NFR-2)

`scripts/fps.mjs`, results in `results/fps-final.json` and `.log` (tablet at ratio 2) and `results/fps-final3.json` and `.log` (tablet at ratio 3, then the phone). Software rendering: headless Chrome 156, SwiftShader, full size view, 20 agents, three runs of 10 s per case, medians. A case begins only when the 1-minute host load is 5.5 or lower.

| Device | Walking, whole scene | Pinching in and out | Dragging round an ellipse at the zoom limit | Dragging across the room at the zoom limit | Host load at the start of the runs |
| --- | --- | --- | --- | --- | --- |
| Phone 390 × 844, ratio 3 | 60.0 FPS | 59.9 FPS (100%) | 55.7 FPS (93%) | 51.9 FPS (87%) | 3.0 to 5.4 |
| Tablet 820 × 1180, ratio 2 | 60.0 FPS | 53.4 FPS (89%) | 60.0 FPS (100%) | 56.9 FPS (95%) | 3.1 to 5.4 |
| Tablet 820 × 1180, ratio 3 | 59.9 FPS | 28.8 FPS (48%) | 47.7 FPS (80%) | 38.2 FPS (64%) | 4.0 to 5.5 |

- **The fingers** are pointer events of type `touch` sent from inside the page before each frame, so every frame has new places to draw. The browser's own handling of a touch is not in these figures.
- **`results/fps-final.log` also holds a session that is not counted:** after the tablet at ratio 2, a first session of the tablet at ratio 3 was stopped after seven cases. At that time the script began a case after 10 minutes of waiting, whatever the load was; one walking run began at a load of 5.7, and one dragging run gave 14.2 FPS while other jobs raised the load to 35. The counted sessions at ratio 3 ran with a wait limit of almost two hours (`scripts/chain.sh`).
- **`results/earlier/`** is the first session, on a build before two fixes for turning the device, which change no drawing: the phone complete (100%, 92%, 88%), the tablet at ratio 2 with two runs (85% and 84% for pinching) and a third run that was discarded four times at host loads of 25 to 75.

## Time until the room is sharp

`scripts/sharp.mjs`, results in `results/sharp-*.log`: from the last move of a finger to the first frame that copies every piece of the room unscaled. Medians of three runs:

| Pinch | Phone, ratio 3 | Tablet, ratio 2 | Tablet, ratio 3 |
| --- | --- | --- | --- |
| From the whole scene to 3 times | 223 ms | 351 ms | 573 ms |
| From 3 times to the zoom limit | 250 ms | 223 ms | 217 ms |
| A little out from the limit, to 0.83 of it | 267 ms | 380 ms | 696 ms |
| Out from the limit to a third of it | 291 ms | 278 ms | 511 ms |

## Memory of the kept pictures

`scripts/memdrag.mjs`, results in `results/memdrag-*.json`: the scene at its zoom limit, dragged with one finger across the whole room in rows. Highest values after any of the drags, at 4 bytes per pixel:

| Device | Room pieces | Areas around the agents in view | Highest total at one moment, without the floor bitmap |
| --- | --- | --- | --- |
| Phone, ratio 3 | 67.5 MiB (30 pieces) | 41.7 MiB | 95.8 MiB |
| Tablet, ratio 2 | 54.0 MiB (54 pieces) | 26.5 MiB | 77.5 MiB |
| Tablet, ratio 3 | 121.5 MiB (54 pieces) | 59.5 MiB | 174.2 MiB |

The `piecesAreasAndFullTogether` value of a result file counts the floor bitmap as well (2.6, 5.4 and 12.2 MiB).

## Pictures

`pictures/app/` are screenshots of the built app in both themes (`scripts/shots.mjs`; `notes.json` says what each shows and where the buttons and the panel are). `pictures/approved-frames/` are the approved design frames they were compared with.

## Running them

`scripts/seed.mjs` and `seed.sql` give a local database its 20 agents, `mkproject.mjs` and `mktask.mjs` a second project for the scope check. Then, with the build served on port 8764: `node checks.mjs phone` (or `sideways`, `tabletFull`, `tabletNormal`, `low`), `node webkit.mjs`, `node flat.mjs`, `node mouse.mjs chromium full`, `node fps.mjs <tag> 3 phone@3,tablet@2,tablet@3`, `node sharp.mjs phone@3`, `node memdrag.mjs phone 3`. Do not run the checks while `fps.mjs` runs: its walking case moves the agents.
