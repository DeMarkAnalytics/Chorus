# DPR-aware furniture loader: browser results (task 0f594d1e)

Not for merge. Evidence for `marvin/iso-furniture-dpr-loader` at `9d3eea30`.

- **Build:** production build (`next build` + `next start`) of the branch head.
- **Roster:** 20 seeded agents (working 6, waiting 4, researching 4, planning 3, idle 3), scope "All projects".
- **Browser:** headless Chrome on the devbox, viewport 1440 x 1000, HTTP cache disabled. The scene canvas is 860 x 484 CSS px, the widest the dialog allows.
- **Machine:** no GPU (software rendering), load average 40 to 70 during the runs.
- Requests and bytes are read over the DevTools protocol for every response under `/iso/`.

## Requests and bytes on a cold load

Caps are the sprite PNG ceilings in `docs/pixel-view-budget.md` (draft PR #130). They count the prop frames plus the two character PNGs.

| DPR | 1x frames requested | 2x frames requested | Prop frame bytes | Character PNGs | Sprite PNG total | Cap | Under by |
|---|---|---|---|---|---|---|---|
| 1 | 92 | 0 | 2,660,536 | 1,067,429 | **3,727,965** | 4,200,000 | 472,035 |
| 2 | 0 | 92 | 8,595,286 | 1,067,429 | **9,662,715** | 10,800,000 | 1,137,285 |

- Before this change the same load fetched all 184 frames at either DPR: 12,323,251 B of PNGs (`evidence/iso-verify-20/RESULTS.md` at `238d7a59`).
- Every response was 200. The scene drew in isometric with no notice and no console warning or error.
- The canvas drew from the frames that were loaded: only `@1x` files at DPR 1, only `@2x` files at DPR 2 (`blitsIn1500ms` in the data).
- The two manifests add 75,380 B (13,724 B on the wire); the budget tracks them separately.
- Files: `data/net-1x.json`, `data/net-2x.json` (each lists every file with its status and size), `scene-1x.png`, `scene-2x.png`.

## DPR change in an open workspace

The device scale factor was changed with the dialog open, as when a window moves to another monitor.

| Change | Requests before | Requests after the change | View |
|---|---|---|---|
| 1 to 2 | 92 at 1x | 92 at 2x, nothing else | isometric, no notice |
| 2 to 1 | 92 at 2x | 92 at 1x, nothing else | isometric, no notice |

The manifest and the character files are not fetched again. Files: `data/switch-1to2.json`, `data/switch-2to1.json`.

## A frame that fails

One frame, `props/desk-b/90@<scale>x.png`, was blocked.

| Case | Result |
|---|---|
| DPR 1, frame answers 404 | Flat view with the notice |
| DPR 2, request aborted | Flat view with the notice |
| DPR 1 loads cleanly, then DPR 2 with a 2x frame answering 404 | Isometric at first; flat view with the notice after the change |

The notice reads "Showing the flat view: some workspace art failed to load. Your Pixel View setting is unchanged." Files: `data/fail-*.json`, `fail-1x-404.png`.

## Finding: the dialog never draws a 1x frame at more than 31% of its size

The scene only renders in the workspace dialog, which is at most 896 CSS px wide, so the canvas is at most 860 CSS px. At that width the scene is drawn at 15% of the art's 1x size with up to 5 agents, 11% with 20 and 8% with 40. At DPR 2 a 1x frame is therefore still drawn at 31% of its size or less. The renderer needs the 2x frames only when scene scale x DPR is above 1, which no display reaches in this dialog.

Consequences at DPR 2:

- Before this change both scales were downloaded and the 1x frames were drawn. The 2x frames were never drawn.
- With this change only the 2x frames are downloaded, and they are drawn at 11% of their size (20 agents; measured 0.108 device px per source px).
- The picture is the same to the eye: `compare-dpr2-before-top-after-bottom.png` (before is from the 20-agent evidence at `238d7a59`; agents sit in different places because seating differs by run).
- Drawing the 2x frames costs more on this software renderer. Time inside the frame callback, 95th percentile over 10 s idle with 20 agents, three alternating runs each:

| Frames drawn at DPR 2 | Run a | Run b | Run c | Idle FPS |
|---|---|---|---|---|
| 2x (this change) | 26.8 ms | 42.8 ms | 62.0 ms | 51.5, 38.0, 32.2 |
| 1x (as before this change) | 7.6 ms | 7.5 ms | 5.6 ms | 37.2, 40.9, 44.9 |

The 1x rows come from opening at DPR 1 and then switching to DPR 2: both scales are then held and the renderer picks 1x, which is what it drew at DPR 2 before this change. FPS on this machine moves with the host load (40 to 68 across the six runs) and does not separate the two; the callback time does. I have no GPU measurement. Files: `data/cost-*.json`.

A loader that picked the scale from what the scene draws (scene scale x DPR) would fetch the 1x frames at every DPR in this dialog: 3,727,965 B at DPR 2 instead of 9,662,715 B, with the same drawing as before this change. That is not what this branch does; the task asks for 2x frames at DPR 2.

## Scripts

`scripts/` holds the harness: `net.mjs <dpr>`, `switch.mjs <from> <to>`, `fail.mjs <dpr> <404|abort> [switchTo]`, `cost.mjs <cold2|switch2> <tag>`, `scale.mjs <dpr>`, and `seed.mjs` with `seed.sql`. `lib.mjs` points at a local server on port 8739 and a throwaway database.
