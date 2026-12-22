# Furniture loader, one scale per scene: browser results (task 0f594d1e)

Not for merge. Evidence for `marvin/iso-furniture-dpr-loader`, measured on a build of `7486f137`: the branch merged with `demark/main` at `b6a2d64e`, which brought in the L-shaped office layout (#109). The head `b18a1262` adds only comments and test changes on top. The same runs on the earlier layout (`743c24b9`) are in this branch's history at `011c7c7e`.

- **Build:** production build (`next build` + `next start`) of the branch head.
- **Roster:** seeded agents, scope "All projects"; 20 shown for the crowded scene and 3 for the sparse one.
- **Browser:** headless Chrome on the devbox, viewport 1440 x 1000, HTTP cache disabled. The scene canvas is 860 CSS px wide, the widest the workspace dialog allows.
- **Machine:** no GPU (software rendering).
- Requests and bytes are read over the DevTools protocol for every response under `/iso/`. Scene scale is read from the canvas draw calls.

## Requests and bytes on a cold load

The loader requests the smallest baked scale that covers scene scale x DPR. Caps are the sprite PNG ceilings in `docs/pixel-view-budget.md` (draft PR #130); they count the prop frames plus the two character PNGs (1,067,429 B).

| Scene | DPR | Scene scale | Scale x DPR | 1x frames | 2x frames | Prop frame bytes | Sprite PNG total | Cap | Under by |
|---|---|---|---|---|---|---|---|---|---|
| 20 agents | 1 | 0.129 | 0.129 | 92 | 0 | 2,660,536 | **3,727,965** | 4,200,000 | 472,035 |
| 20 agents | 2 | 0.129 | 0.258 | 92 | 0 | 2,660,536 | **3,727,965** | 10,800,000 | 7,072,035 |
| 3 agents | 1 | 0.164 | 0.164 | 92 | 0 | 2,660,536 | **3,727,965** | 4,200,000 | 472,035 |
| 3 agents | 2 | 0.164 | 0.328 | 92 | 0 | 2,660,536 | **3,727,965** | 10,800,000 | 7,072,035 |

- Before this change every one of these loads fetched all 184 frames: 12,323,251 B of PNGs (`evidence/iso-verify-20/RESULTS.md` at `238d7a59`).
- Every response was 200. Each scene drew in isometric with no notice and no console warning or error, from `@1x` files only (`blitsIn1500ms` in the data).
- The sparse scene on a DPR 2 screen does not need the 2x frames: the dialog draws it at 16% of the art's 1x size, so scale x DPR is 0.33. In this dialog scale x DPR passes 1 only above DPR 6, so no current display fetches the 2x frames.
- The two manifests add 75,380 B (13,724 B on the wire); the budget tracks them separately.
- Files: `data/net-<dpr>x-<n>agents.json` (each lists every file with its status and size), `scene-<dpr>x-<n>agents.png`.

## A higher scale, only when the scene first needs it

No real display reaches the 2x frames in this dialog, so these runs use a device scale factor of 7 to push scale x DPR past 1.

| Run | Scale x DPR | Requests |
|---|---|---|
| 3 agents, opened at DPR 7 | 1.15 | 92 at 2x, none at 1x |
| 3 agents, opened at DPR 2, then set to DPR 7 | 0.33, then 1.15 | 92 at 1x on opening; 92 at 2x after the change, nothing else; stays isometric |
| 20 agents, opened at DPR 1, then set to DPR 2 | 0.129, then 0.258 | 92 at 1x on opening; no request after the change |
| 20 agents, opened at DPR 7 | 0.90 | 92 at 2x, none at 1x (see below) |

The last row fetches 2x although the crowded scene only needs 1x. The dialog mounts the scene before the roster arrives, so its first frame is the empty office, drawn at scale 0.164; at DPR 7 that asks for 2x, and the 2x frames then cover the crowded scene. It is still one scale, and it needs a DPR above 6 to happen.

Files: `data/net-7x-*.json`, `data/switch-*.json`.

## A frame that fails

One frame, `props/desk-b/90@<scale>x.png`, was blocked.

| Case | Result |
|---|---|
| 20 agents, DPR 1, a 1x frame answers 404 | Flat view with the notice |
| 3 agents, DPR 2, a 1x frame's request is aborted | Flat view with the notice |
| 3 agents, DPR 2 loads cleanly, then DPR 7 with a 2x frame answering 404 | Isometric at first; flat view with the notice after the change |

The notice reads "Showing the flat view: some workspace art failed to load. Your Pixel View setting is unchanged." Files: `data/fail-*.json`, `fail-1x-20agents-404.png`.

## Why not by DPR alone

The first version of this branch (`9d3eea30`) loaded 1x at DPR 1 and 2x at DPR 2. Its results are in this branch's history at `b70fdf45`; they were measured on the earlier office layout and were not repeated on the new one. At DPR 2 it fetched 9,662,715 B of sprite PNGs and drew the 2x frames at 11% of their size.

- The picture was the same to the eye: `compare-dpr2-before-top-after-bottom.png` (top: the loader before this branch, which drew 1x frames at DPR 2; bottom: 2x frames. Agents sit in different places because seating differs by run).
- Drawing the 2x frames cost more on this software renderer. Time inside the frame callback, 95th percentile over 10 s idle with 20 agents at DPR 2, three alternating runs each, host load 41 to 68:

| Frames drawn at DPR 2 | Run a | Run b | Run c | Idle FPS |
|---|---|---|---|---|
| 2x | 26.8 ms | 42.8 ms | 62.0 ms | 51.5, 38.0, 32.2 |
| 1x | 7.6 ms | 7.5 ms | 5.6 ms | 37.2, 40.9, 44.9 |

FPS moved with the host load and does not separate the two; the callback time does. There is no GPU measurement. Files: `data/earlier-dpr-only/cost-*.json` (`cold2` drew 2x, `switch2` drew 1x).

## Scripts

`scripts/` holds the harness: `net.mjs <dpr> <agents>`, `switch.mjs <from> <to> <agents>`, `fail.mjs <dpr> <agents> <404|abort> <blockedScale> [switchTo]`, and `seed.mjs` with `seed.sql`. `lib.mjs` points at a local server on port 8739 and a throwaway database.
