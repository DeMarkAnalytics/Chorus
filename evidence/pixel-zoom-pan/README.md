# Zoom and pan for the Pixel View: run evidence

Not for merge. Scripts, raw results and pictures for the pull request of branch `marvin/pixel-zoom-pan-a9bdd335`. All agent names are invented.

The scripts drive a local production build with Playwright (Chromium 156 headless with SwiftShader, and Firefox). They log in with the local default user, whose name and password they read from the worktree's `.env` when they run.

## Runs on `73d5628e9`, the head

A second round of the fresh review found the mirror of the earlier case: during a right drag the left button goes down, the right button comes up first, and the left button's release then selected an agent. Commit `cf0085bb3` fixes it: if a drag moved the scene while the left button was down, releasing that button selects nobody, whichever button comes up first. `73d5628e9` is that commit with `demark/main` at `c6d2adc45` merged in. The fix changes one condition in the handler that ends a drag and nothing that is drawn, so the frame rates below, from `0f1193ded`, were not measured again. The browser checks were repeated on a build of `73d5628e9`, in `results/final-73d5628e9/`.

### Checks in the built app

| Engine and size | Requirement checks | Touch, furniture sets, same as before |
| --- | --- | --- |
| Chromium, normal | 114 of 114 (`checks-chromium-normal.log`) | 39 of 39 (`checks2-chromium.log`) |
| Chromium, full | 120 of 120 (`checks-chromium-full.log`) | |
| Firefox, normal | 113 of 114 (`checks-firefox-normal.log`); the one check repeated: 3 of 3 | 30 of 30 (`checks2-firefox.log`) |
| Firefox, full | 120 of 120 (`checks-firefox-full.log`) | |

- **The one miss in Firefox, normal size,** is "over the details the wheel still scrolls the window". The check reads the scroll position 0.4 s after the wheel turn, and the host load was about 50 from other jobs during that run: the position had not changed yet (84 → 84 → 84). The section was repeated three times at a load of 11 to 15 and passes each time, 16 of 16, with the position going 84 → 24 → 84 (`wheel-firefox-normal-repeat1.log` to `3`). The fix does not touch the wheel.
- **The four new checks per run** are in the section `chord`: a right drag where the left button goes down during it, the right button comes up first, and the left button comes up over an agent. Nobody is selected, the drag ends with the right button, and the browser's menu stays closed. `chord-*.log` are the first runs of that section alone, on the same build.
- **`scripts/chorddbg2.mjs` prints the events of that sequence** (`chorddbg2-chromium.log`, `chorddbg2-firefox.log`). The right button's release arrives as `pointermove` with `buttons` 1 in both engines. For the left release Firefox sends `pointerup`, `mouseup` and `click`. Chromium sends `pointerup` and `mouseup` and no `click`, so only Firefox selected an agent before the fix.

## Runs on `0f1193ded`

The fresh review of the pull request found that a drag could select an agent when a second mouse button was involved. Two commits after `adeb50ad5` fix that (`79e59742a`, `0f1193ded`). They change which pointer events end a drag and one key in the list of agents, not how the scene is drawn. Frame rates and browser checks were repeated on a build of `0f1193ded`, in `results/final-0f1193ded/`.

### Frame rates (PRD NFR-3)

`fps-final-c-dpr1.log`, `fps-final-c-dpr2.log` and `fps-final-c-dpr2.json`. Same method as below.

| DPR | Walking, whole scene | Zooming in and out | Dragging round an ellipse at the zoom limit | Dragging across the room at the zoom limit | Host load at the start of the runs |
| --- | --- | --- | --- | --- | --- |
| 1 | 60.0 FPS | 57.9 FPS (97%) | 59.6 FPS (99%) | 60.0 FPS (100%) | 2.9 to 5.5 |
| 2 | 31.4 FPS | 29.5 FPS (94%) | 56.0 FPS (178%) | 56.5 FPS (180%) | 1.5 to 2.8 |

- **One session per DPR.** `fps-final-c-dpr1.log` holds the DPR 1 session and, after it, three cases of a DPR 2 session that is not counted: other jobs raised the host load to 17 and then to 42, and I stopped it. So DPR 1 has a log and no result file. The counted DPR 2 session ran later, on a quiet host.

### Checks in the built app

| Engine and size | Requirement checks | Touch, furniture sets, same as before |
| --- | --- | --- |
| Chromium, normal | 110 of 110 (`checks-chromium-normal.log`) | 39 of 39 (`checks2-chromium.log`) |
| Chromium, full | 116 of 116 (`checks-chromium-full.log`) | |
| Firefox, normal | 110 of 110 (`checks-firefox-normal.log`) | 30 of 30 (`checks2-firefox.log`) |
| Firefox, full | 116 of 116 (`checks-firefox-full.log`) | |

The ten new checks per run are the section `chord`: a left drag with the right button pressed before the left one comes up, and a right drag with a left click in the middle. Neither selects an agent. `chord-*.log` are the first runs of that section alone, on the same build.

`scripts/chorddbg.mjs` prints the events a browser sends for such a sequence. In Chromium the release of the first button arrives as `pointermove`, then `mouseup` and `click`, and the capture is lost at the next event. Firefox keeps the capture.

## Runs on `adeb50ad5`

Everything in `results/final-adeb50ad5/` was run against a production build of `adeb50ad5` on 2026-12-27. The time until sharp, the memory and the picture comparisons were not repeated after it, because the later commits do not change how the scene is drawn. The other files in `results/` are earlier runs, on the commits named below.

### Frame rates (PRD NFR-3)

`scripts/fps.mjs`, results in `fps-final-b-dpr1.log`, `fps-final-b-dpr2.log` and `fps-final-b-dpr2.json`. Full size at 1920 × 1080, 20 agents, three runs of 10 s per case, medians. A case begins only when the 1-minute host load is under 5.5.

| DPR | Walking, whole scene | Zooming in and out | Dragging round an ellipse at the zoom limit | Dragging across the room at the zoom limit | Host load at the start of the runs |
| --- | --- | --- | --- | --- | --- |
| 1 | 60.0 FPS | 56.5 FPS (94%) | 59.7 FPS (100%) | 60.0 FPS (100%) | 3.3 to 5.3 |
| 2 | 32.0 FPS | 29.8 FPS (93%) | 52.0 FPS (163%) | 56.5 FPS (177%) | 2.6 to 3.6 |

- **One session per DPR.** The DPR 1 session ran from 17:01Z to 17:09Z. Then other jobs raised the host load from 4.9 to 28 during the first DPR 2 case (walking: 13.5 FPS, the last result line of `fps-final-b-dpr1.log`, before the error from the stop), and I stopped that session. So DPR 1 has a log and no result file. The DPR 2 session ran from 17:29Z to 17:32Z.
- **After that stop** the script got a rule: a case during which the load rises above 8 is printed, not counted, and run again. No case of the DPR 2 session was discarded.
- **Dragging across the room** is a case added on 2026-12-27. The ellipse stays within the kept squares after its first round, so it mostly copies. This one draws new squares all the way.

### Time until the room is sharp

`scripts/sharp.mjs`, results in `sharp.log` and `sharp.json`: from the last wheel step to the first frame that copies every square unscaled. Medians of three runs, host load 1.9 to 3.1:

| Zoom | DPR 1 | DPR 2 |
| --- | --- | --- |
| From the whole scene to 3 times (6 wheel steps) | 265 ms | 682 ms |
| One wheel step out from the zoom limit | 244 ms | 817 ms |
| Six wheel steps out from the zoom limit, to 1.24 times the whole scene | 207 ms | 532 ms |

- **Two labels in `sharp.log` need a note.** "the limit back to 3 times" is the third row: six steps out from the limit end at 1.24 times the whole scene, not at 3 times. The script now names it correctly.
- **"3 times to the zoom limit (12 notches)" reads 0 ms and measures nothing.** In full size the limit is 3.72 times the whole scene, so the zoom reaches it on the second step. The other ten steps change nothing, and the room is sharp before the last of them.

### Memory

`scripts/memdrag.mjs`, results in `memdrag-dpr1-20.json`, `memdrag-dpr2-20.json` and `memdrag-dpr2-60.json`: the highest values while the scene is dragged across the whole room at the zoom limit. At DPR 2 the pieces reach 75 MiB (limit 77) with 20 and with 60 agents. The highest total without the floor bitmap is 133.9 MiB with 20 agents and 152.1 MiB with 60. With 60 agents, 15 agents were in view at once in this run (13 in the earlier one), so the areas take 58.2 MiB instead of 52.4.

### Is the picture right?

The method and the limit are described below. On `adeb50ad5`:

| Run | Result file | Result |
| --- | --- | --- |
| 12 zoomed positions at rest and the whole scene, DPR 1 and 2 | `proof-full.log` | all 26 steps inside the limit; 0.11% to 0.20% of the pixels differ at DPR 1 (largest 34) and 0.06% to 0.09% at DPR 2 (largest 17); the whole scene is identical |
| An agent walks out of the desks and back, clips playing, DPR 1 and 2 | `walk-clips-desks.log` | 120 looks inside the limit; largest 11 |
| Two agents side by side at a whiteboard, one walks away and back, 2D sprites, DPR 1 and 2 | `walk-flat-whiteboard.log` | 120 looks inside the limit; largest 11 |
| The same with reduced motion (the agent is moved at once), DPR 1 and 2 | `walk-jump-whiteboard.log` | 20 looks inside the limit; largest 14 |
| The same with clips playing, DPR 1 and 2 | `walk-clips-whiteboard.log` | 120 looks inside the limit; largest 14 |

Two earlier runs were not valid, and both scripts were changed for it. Their logs are in `results/final-adeb50ad5/earlier/`:

- **`walkproof-clips-whiteboard-dpr2-room-expired.log`:** 27 of 60 looks were outside the limit. The run took over 15 minutes on a loaded host. A reported activity counts for 15 minutes, so the agents' reports ran out and several agents walked off in one session only: the two sessions showed different rooms. `walkproof.mjs` and `proof.mjs` now renew the reports before every look, and a look that comes more than 12 minutes after a renewal does not count.
- **`proof-fixed-wait-f9d9aa1a7.log`:** 3 of 26 steps were outside the limit, all at DPR 2 right after a zoom. The script took its picture 1.2 s after each step, and on a host with a load of 35 the sharp squares were not finished by then (27 pictures made at the shot, 52 more by the next step). `proof.mjs` now waits until no new picture has been made for 0.8 s, 20 s at most, and prints the wait. With that, the same steps pass, after waits of up to 5.1 s under that load.

### Checks in the built app

`scripts/checks.mjs` and `scripts/checks2.mjs`, one log per engine and size:

| Engine and size | Requirement checks | Touch, furniture sets, same as before |
| --- | --- | --- |
| Chromium, normal | 100 of 100 (`checks-chromium-normal.log`) | 39 of 39 (`checks2-chromium.log`) |
| Chromium, full | 106 of 106 (`checks-chromium-full.log`) | |
| Firefox, normal | 99 of 100 (`checks-firefox-normal.log`) | 30 of 30 (`checks2-firefox.log`) |
| Firefox, full | 106 of 106 (`checks-firefox-full.log`) | |

The one miss was a fault of the check: it clicked where a waiting agent had stood, and the agent had walked on. The check now takes an agent that does not walk. `checks-firefox-normal-pick-again.log` is the repeat of that section: 12 of 12.

## Earlier runs

### Frame rates on `1b7bbf56`

`results/fps-final-a.json` and `.log`, with three cases:

| DPR | Walking, whole scene | Zooming in and out | Dragging at the zoom limit |
| --- | --- | --- | --- |
| 1 | 60.0 FPS | 57.8 FPS (96%) | 60.0 FPS (100%) |
| 2 | 31.6 FPS | 29.7 FPS (94%) | 55.3 FPS (175%) |

### Memory

- `scripts/mem.mjs`: the kept bitmaps in a few states (`results/mem-dpr1-full.json`, `mem-dpr2-full.json`).
- `scripts/memdrag.mjs`: the highest values while the scene is dragged across the whole room at the zoom limit (`results/memdrag-dpr1-20.json`, `memdrag-dpr2-20.json`, `memdrag-dpr2-60.json`). At DPR 2 the pieces reach 75 MiB (limit 77) with 20 and with 60 agents.

## Is the picture right? The method, and the earlier runs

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
| `walkchain.sh` | The four walk proofs in turn |
| `shots.mjs`, `compose.mjs`, `look.mjs` | Screenshots and the comparisons with the frames |
| `walkdbg.mjs`, `pickloop.mjs` | Whether a selection makes an agent walk; picks in a loop |
| `chorddbg.mjs`, `chorddbg2.mjs` | The events a browser sends for a drag with two buttons down |
| `seed.sql`, `seed.mjs` | The 20 invented agents |
