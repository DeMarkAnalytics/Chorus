# 20 iso agents: verification results (task 75e0640a)

Not for merge. Evidence for the integration checkpoint of the iso agent characters.

- **Build:** production build (`next build` + `next start`) of `demark/main` at `12885ebd`, which includes the furniture (#100) and the character renderer.
- **Roster:** 20 seeded agents: working 6, waiting 4, researching 4, planning 3, idle 3. Scope "All projects".
- **Browser:** headless Chrome 156 on the devbox, viewport 1440 x 1000. The scene canvas is 860 x 484 CSS px (the dialog's default size).
- **Machine:** no GPU (Chrome reports SwiftShader, i.e. software rendering); 32 cores shared with other devboxes, load average 69 to 124 during the runs.

## Screens and name tags

| File | What it shows |
|---|---|
| `scene-light-2x.png`, `scene-light-1x.png` | 20 agents, all five states, light theme |
| `scene-dark-2x-dialog.png` | The whole dialog in the dark theme |
| `crop-desks.png`, `crop-library.png`, `crop-arcade.png`, `crop-closeups.png` | Zone close-ups from the 2x capture |
| `walk-sheet.png`, `walk-corridor.png` | Five agents walking between zones, four moments |
| `walk-12s.webm` | 12 s of all 20 agents walking |
| `fallback-abort.png` | Character atlas blocked: 2D sprites in the same scene |

Read from the live canvas draw calls (`scripts/probe.mjs`, summary in `data/probe-1x-summary.json`), 261 sampled frames over 24 s:

| Check | Result |
|---|---|
| Characters drawn from the atlas | 20 of 20 |
| Clip per state | type 6, idle-wait 4, read 4, write 3, play 3 |
| Agents whose clip frame advanced within 3 s | 20 of 20 |
| Walkers at once | 5, for 15.6 s |
| Walker facing vs direction of travel | 720 of 735 samples match; the other 15 are the frame of a corner turn; 0 wrong |
| Facings drawn while walking | se, e, ne, nw, w, sw (all three mirrored views included) |
| Name tags per frame | 20 in every frame |
| Frames where two tags overlap | 0 |
| Frames with a tag outside the canvas or under a zone label | 0 |
| Frames where furniture is drawn after the tags | 0 |
| Agents more than 25% covered by another agent's tag | 2 when still (55% and 52%), up to 4 while walking |

Sizes at the default zoom: a standing character is about 29 CSS px tall; a name tag is 15 CSS px tall.

## FPS (10 s windows, 20 agents)

"Idle" is every agent playing its activity loop. "Walking" is all 20 agents changing zone, re-triggered every 3.5 s.
FPS is counted from `requestAnimationFrame` timestamps. The floor is 50.

| DPR | Run | Load average | Idle FPS | Walking FPS |
|---|---|---|---|---|
| 1 | A | about 69 | 58.8 | 51.2 |
| 1 | B | about 69 | 54.8 | 47.1 |
| 1 | C | 110 to 124 | 49.4 | 28.4 |
| 2 | A | about 69 | 46.4 | 20.9 |
| 2 | B | about 69 | 40.5 | 27.1 |
| 2 | `--disable-gpu` | about 100 | 40.7 | 21.1 |
| 2 | `--disable-accelerated-2d-canvas` | about 100 | 38.5 | 22.3 |
| 2 | C | 110 to 124 | 28.7 | 15.6 |

- Control: the same page with the dialog closed held 60.0 FPS at DPR 1 and 2 at load 123.
- Script time inside the frame callback while walking: median 3.9 to 6.8 ms, 95th percentile 7.3 to 26 ms.
- When still, the scene redraws about 10 times a second; when anyone walks it redraws every frame.
- The JSON files in `data/` hold the last run of each configuration; runs A and B at the same DPR wrote the same file name.

## Bytes loaded by the scene (cache disabled)

| Set | Files | Bytes |
|---|---|---|
| Character atlas: `characters.png` | 1 | 912,677 |
| Character mask: `characters-mask.png` | 1 | 154,752 |
| `characters.json` | 1 | 15,703 (2,649 on the wire, gzip) |
| **Characters total** | 3 | **1,083,132** |
| Furniture frames at 1x | 92 | 2,660,536 |
| Furniture frames at 2x | 92 | 8,595,286 |
| `sprites.json` | 1 | 59,677 |
| **Furniture total** | 185 | **11,315,499** |
| **Everything under `/iso/`** | 188 | **12,398,631** |

The furniture loader fetches every frame at both scales, whatever the screen's DPR.

## Forced fallback

Blocking the two atlas PNGs (aborted, or answered 404), or `characters.json` (404), gives the same result:
agents draw as the 2D sprites inside the iso scene, the caption still says 20 agents, and no notice appears.
The app logs one warning: `Iso characters unavailable (/iso/characters/characters.json); drawing agents as 2D sprites`.
Chrome itself adds one `Failed to load resource` line per blocked file (two for the PNGs, one for the JSON). There are no page errors.

## Reproduce

`scripts/` holds the harness. It expects the build on `localhost:8738`, a Postgres container named `marvin-iso-layout-pg`
with a `verify20` database, and the default-login password in the worktree's `.env`.
