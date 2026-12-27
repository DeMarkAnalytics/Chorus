# Zoom and pan for the Pixel View: run evidence

Not for merge. Scripts, raw results and pictures for the pull request of branch `marvin/pixel-zoom-pan-a9bdd335`. All agent names are invented.

The scripts drive a local production build with Playwright (Chromium 156 headless with SwiftShader, and Firefox). They log in with the local default user, whose name and password they read from the worktree's `.env` when they run.

## Frame rates (PRD NFR-3)

`scripts/fps.mjs`, results in `results/fps-final-a.json` and `.log`. Full size at 1920 × 1080, 20 agents, three runs of 10 s per case, medians. A case begins only when the 1-minute host load is under 5.5.

| DPR | Walking, whole scene | Zooming in and out | Dragging at the zoom limit |
| --- | --- | --- | --- |
| 1 | 60.0 FPS | 57.8 FPS (96%) | 60.0 FPS (100%) |
| 2 | 31.6 FPS | 29.7 FPS (94%) | 55.3 FPS (175%) |

Build: commit `1b7bbf56`. The commits after it change tests, a comment, the key cap in a tooltip and documents.

## Memory

- `scripts/mem.mjs`: the kept bitmaps in a few states (`results/mem-dpr1-full.json`, `mem-dpr2-full.json`).
- `scripts/memdrag.mjs`: the highest values while the scene is dragged across the whole room at the zoom limit (`results/memdrag-dpr1-20.json`, `memdrag-dpr2-20.json`, `memdrag-dpr2-60.json`). At DPR 2 the pieces reach 75 MiB (limit 77) with 20 and with 60 agents.

## Is the picture right?

`scripts/proof.mjs` and `scripts/walkproof.mjs` compare the scene drawn from its kept pictures with the same scene drawn directly, in two sessions of one build. The second session gives no 2D context to a canvas that is not in the page, so the scene draws directly.

Limit: at most 0.5% of the pixels differ, at most 0.01% by more than 8 of 255, none by more than 48. The whole scene must be identical.

| Run | Result file | Result |
| --- | --- | --- |
| 12 zoomed positions at rest and the whole scene, DPR 1 and 2 | `proof-full-head.json` | all 26 steps inside the limit; largest difference 34 (DPR 1) and 17 (DPR 2) |
| An agent walks out of the desks and back, clips playing, DPR 1 and 2 | `walkproof-clips.log` | 120 looks inside the limit; largest 11 |
| Two agents side by side at a whiteboard, one walks away and back, 2D sprites, DPR 1 and 2 | `walkproof-flat.log` | 120 looks inside the limit; largest 11 |
| The same with reduced motion (the agent is moved at once), DPR 1 and 2 | `walkproof-jump.log` | 20 looks inside the limit; largest 14 |
| The same with clips playing, DPR 1 | `walkproof-clips-whiteboard-dpr1.log` | 60 looks inside the limit; largest 11. The DPR 2 part of this run ended when the page crashed, while the host was out of memory |

`walkproof-clips-whiteboard-unaligned.log` is an earlier run of the last row. In it the two sessions showed moments a few frames apart once the walker stood still, so the agents' clips differed (`pictures/walk/clips-at-rest-two-moments.png`). The script now makes both sessions draw at the moment of each look.

### The check fails when the picture is wrong

`scripts/mutant.patch` puts three faults into a copy of the build. A fault is switched on in the session that keeps pictures only. Each run must end outside the limit, and does.

| Fault | Result file | Result |
| --- | --- | --- |
| One plant is left out of the kept pictures | `proof-mutant-plant.log`, `-plant1.log`, `-plant2.log` | every step that shows the plant or its shadow is outside the limit; 13,918 pixels by more than 8, largest 173, where the plant is in view (`pictures/proof/mutant-plant2-crop.png`) |
| One agent is drawn after its desk | `proof-mutant-swap.log` | all 24 zoomed steps outside the limit; largest 165 to 247 (`pictures/proof/mutant-mutant-swap-dpr1-2-desks.png`) |
| An area follows only its own agent | `walkproof-flat-mutant-own.log`, `walkproof-jump-mutant-own.log` | 33 of 60 looks and 3 of 10 looks outside the limit; a strip of the agent that left stays (`pictures/walk/fault-area-follows-own-agent-only.png`) |

`walkproof-clips-mutant-own.log` shows a run that does **not** find the third fault: at the desks, with clips playing, the sitting agents' areas are drawn again a few times a second anyway, and the walker's body never lies inside another agent's area. So the runs at the whiteboard are the ones that count for this fault.

## Pictures

- `pictures/compare/`: the built app next to the six approved frames, light and dark.
- `pictures/app/`: the screenshots those were made from, and a room with 65 agents.
- `pictures/proof/`, `pictures/walk/`: pictures from the runs above.

## Scripts

| Script | What it does |
| --- | --- |
| `lib.mjs` | Launch, login, opening the workspace, and the probe that reads what a frame drew |
| `checks.mjs`, `checks2.mjs` | The checks of the PRD's requirements in the built app |
| `fps.mjs`, `phase.mjs`, `big.mjs` | Frame rates; frame times by place in a zoom cycle; a room with 65 agents |
| `mem.mjs`, `memdrag.mjs` | Memory of the kept bitmaps |
| `proof.mjs`, `proof2.mjs`, `walkproof.mjs`, `diff.mjs`, `mutant.patch` | The picture comparisons and the faults |
| `sharp.mjs` | Time from the last wheel step until the room is sharp |
| `shots.mjs`, `compose.mjs`, `look.mjs` | Screenshots and the comparisons with the frames |
| `walkdbg.mjs`, `pickloop.mjs` | Whether a selection makes an agent walk; picks in a loop |
| `seed.sql`, `seed.mjs` | The 20 invented agents |
