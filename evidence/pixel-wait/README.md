# Pixel View: waiting agents sit and wander

Evidence for Chorus task `535f8b70`. Not for merge.

**The recording and the four scene pictures are new: they are from a local production build of `b57c864e`.** BillW answered "Looks right" on 2026-12-25 to the recording of `11c5a396`. In that version a walker passed through whoever sat or stood on a tile of its path. From `b57c864e` on, a walker goes around other agents, and waiting agents leave free the two stools whose tiles are the only ways into the waiting area. The commits after it change rare cases only (which of two taken ways a walk crosses, a way that opens during a walk, and a walk that is planned again); the recording was not made again for them. The other files are unchanged; nothing they show has changed.

The earlier recording and pictures: [wander.webp](https://raw.githubusercontent.com/DeMarkAnalytics/Chorus/3a137b7fcd62750faa213341661125f905ca27d2/evidence/pixel-wait/wander.webp), [the page as it was](https://github.com/DeMarkAnalytics/Chorus/blob/fb8e9caa55c34525011f87fb7aa431b0120ecc0e/evidence/pixel-wait/README.md).

## What to look at

| File | What it shows |
| --- | --- |
| `wander.webp` | The waiting area and the library, 38 seconds at twice the speed. Plays in the browser. |
| `wander.webm` | The same recording, whole window, 75 seconds in real time. |
| `places.png` | Every place an agent can settle at, one agent per place (22 places). The library seats appear twice: with a reader, and with a waiting agent in the new seated pose. |
| `scene-normal-light.png`, `scene-normal-dark.png` | The scene at normal size with 20 agents, 9 of them waiting. |
| `scene-full-light.png`, `scene-full-dark.png` | The same at full size. |
| `clip-sit-wait.gif` | The new seated clip, 3 frames, in the five views that are drawn. |
| `clip-idle-wait-*.gif`, `clip-type-*.gif`, `clip-read-*.gif` | The three clips that gave up one frame each, before (left) and after (right). |
| `fps-wander.json` | Frame rates with wandering agents, from a build of `746756e3` (software rendering), so from before walkers went around other agents. The table is in `docs/pixel-view-budget.md`. |
| `walk-through-before.txt`, `walk-through-after.txt` | How often a walker passes through a settled agent in an hour, at `adb22bbd` and at `5200c68a`. The counts at `b57c864e`, `95e6c354` and `7a47a858` were the same. |
| `walk-through-72-hours.txt` | Every pass that is left over seeds 7 to 42 in both scenes: 19 in 72 simulated hours at 20 frames a second (6 with 15 waiting, 13 with 9). In 9 the walker had begun its tile step before the other agent was given that tile. In 10 the room had no way around when the walker began the step. A pass is counted at the nearest point of the stretch the walker covers in a frame, as the tests in `waiting.test.ts` do. The code is that of `5200c68a`; the commits after it changed tests and the page only. Made with `scripts/walk-through-left.test.ts` and `SEEDS=7,...,42`. |
| `walk-through-72-hours-60fps.txt` | The same count with `FRAME_MS=16.666666666666668 FRAMES=216000`: 17 passes (12 with 15 waiting, 5 with 9), 7 of the first kind and 10 of the second. |
| `walk-through-left.txt` | The lines of the 72-hour file for seeds 7 to 12, which is twelve simulated hours: two passes. |
| `plan-cost.txt` | The time one path plan takes, before and after. |
| `js-size.json`, `js-size-second-build.json` | The output of `scripts/measure-pixel-view-budget.mjs` for the two builds of `b57c864e`: mine (19,825 B added), and a reviewer's own builds in another checkout (19,916 B). |
| `where.txt` | Where waiting agents spend their time: on a stool, in a library seat, or out of their seats. |

## Walking through other agents, before and after

Counted with the script of the independent reviewer of the PR (`scripts/walk-through.test.ts`): the behaviour module run for an hour at 20 frames a second, 20 agents in the room. A pass is a walker within 0.25 m of where another agent sits or stands.

| Scene | Before (`adb22bbd`), seeds 7, 8, 9 | After (`5200c68a`) |
| --- | --- | --- |
| 15 waiting, 5 researching | 662, 623, 641 | 0, 0, 1 |
| 9 waiting, 11 working | 272, 234, 214 | 0, 0, 1 |

Seeds 10, 11 and 12 gave no pass in either scene after the change. Over seeds 7 to 42 (72 simulated hours) 19 passes are left, about one in four hours. At 60 frames a second the same seeds give 17. A reviewer counted 19 in 48 hours with frames of 16 ms over seeds 7 to 30, about one in two and a half hours. With `METHOD=frames` the script looks at the positions of each frame only, as `scripts/walk-through.test.ts` does for the table above, and finds 17 and 15: earlier copies of these files had those counts, and before that a split of 8 and 9 from a script that judged the way around from the wrong tile. The two passes in the table:

- **15 waiting, seed 9:** an agent took a library seat while the walker was already stepping onto that tile. A walker finishes the tile step it is on.
- **9 waiting, seed 9:** two waiting agents had taken the two ways out of the waiting area, so the room had no way around. One stood in the first. The other was on its way to the second and arrived just before the walker did. Open spots in those ways are not held back; only the two stools are.

## What the scene pictures show

- The roster has 20 agents. Nine wait: Nova, Juno, Kepler, Vega, Mario, Bender, Rhea, Ceres and Tycho. Orion, Lyra, Pixel and Echo are the readers.
- The pictures are taken about a minute after the scene opens, when some waiting agents are on a round. Each picture is its own run, so the agents are not in the same places in all four.
- In `scene-full-light.png`, Mario, Bender, Nova, Rhea, Ceres and Tycho are in the waiting area, and Juno and Vega are in the library.

## Things to judge

- **The stool is drawn over a standing agent behind it, and an agent on a stool is drawn over the stool.** This is the order from Chorus#207. Bob ruled on the task to keep it. It is Bob's ruling, not BillW's.
- **The three shorter clips.** The atlas is full, so `idle-wait` went from 5 to 4 frames, `type` from 6 to 5 and `read` from 4 to 3.
- **How many waiting agents leave the waiting area.** With 9 waiting, over five simulated hours at `95e6c354`, before the last commit, which does not change where agents sit, an agent is on a stool 36% of the time, in a library seat 40%, and walking or standing 24% (`where.txt`). The spec allows any free seat.

## How it was made

`scripts/` has what produced the files. `seed.sql` is the roster of the scene pictures. The scripts expect the app on port 8741 and read the local login from the worktree's `.env`.

The four `*.test.ts` scripts for the walk-through counts, the plan time and `where.txt` run against a checkout of the repo; the first line of `scripts/walk-through.vitest.config.mjs` has the command.
