# Pixel View: walks into a seat that faces the viewer (not for merge)

Frames of the last steps of a walk into a seat, drawn with the committed sprites and the scene's own layout, motion
and depth order at `de5c28c6`. The later commits of the branch do not change these three walks. In each picture the top row draws the walker as a plain point (the order before the
fix) and the bottom row draws it as the scene does now. A frame labelled "SEAT OVER AGENT" has the seat drawn after
the agent.

- `beanbag-walk-in.png`: library seat 5, walked into from the front.
- `desk-chair-walk-in.png`: desk 0, walked into from behind.
- `stool-walk-in.png`: stool 0, walked into from the side.

Made with `walk-strip.mjs`, run from a copy inside `scripts/iso-assets/` so that it finds `sharp`:
`node scripts/iso-assets/walk-strip.mjs <repo root> <out.png>`.

## Long run with changing rosters

`soak.scratch.test.ts.txt` runs one scene for four simulated hours per seed at 16 ms a frame, through the same
`settleScene` the canvas calls. Every 5 to 25 seconds the roster changes: one to three agents arrive, one leaves, or
one changes status. Six seeds start with 8, 12, 20, 20, 40 and 60 agents: 24 simulated hours, 208 times the room
grew and 170 times it shrank. Per frame it counts:

- `jumps`: an agent moved further than a walk moves in one frame (0.048 tiles);
- `pops`: its height changed by more than 0.0115 m, the bound the motion tests hold a walk to;
- `seatOver` of `seatFrames`: a walker on the seat it is reaching or leaving, where the seat does not hide the agent
  settled in it, with the seat drawn after it.

`soak-before.txt` is the output on `aa051342` (the base), `soak-after.txt` on `d1164d3e`. To repeat: copy the file
to `src/lib/iso/__tests__/soak.scratch.test.ts` and run
`SOAK_HOURS=4 npx vitest run src/lib/iso/__tests__/soak.scratch.test.ts`.

The jump when the room grows did not occur in these 24 hours on the base either (the code review saw one in about
104). The tests in `motion.test.ts` build that case directly.
