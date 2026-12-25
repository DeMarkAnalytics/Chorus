# Pixel View: waiting agents sit and wander

Evidence for Chorus task `535f8b70`. The pictures and the recording are from a local production build of `11c5a396`; the later commits of the PR change nothing that they show. Not for merge.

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
| `fps-wander.json` | Frame rates with wandering agents, from a build of `746756e3` (software rendering). The table is in `docs/pixel-view-budget.md`. |

## What the scene pictures show

- Tycho, Vega, Bender, Mario and Kepler sit on stools and poufs.
- Nova and Rhea wait in library armchairs, in the seated pose. Echo, Lyra, Orion and Pixel are the readers.
- Juno and Ceres are on a round and stand at a spot.

## Things to judge

- **The stool is drawn over a standing agent behind it, and an agent on a stool is drawn over the stool.** This is the order from Chorus#207. Bob ruled on the task to keep it. It is Bob's ruling, not BillW's.
- **The three shorter clips.** The atlas is full, so `idle-wait` went from 5 to 4 frames, `type` from 6 to 5 and `read` from 4 to 3.
- **How many waiting agents leave the waiting area.** With 9 waiting, over an hour, an agent is on a stool 38% of the time, in a library seat 38%, and walking or standing 24%. The spec allows any free seat.

## How it was made

`scripts/` has what produced the files. `seed.sql` is the roster of the scene pictures. The scripts expect the app on port 8741 and read the local login from the worktree's `.env`.
