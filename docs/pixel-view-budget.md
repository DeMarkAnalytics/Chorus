# Pixel View performance budget

## Transfer size

The JavaScript ceiling applies to the additional gzip cost of the isometric scene. The sprite caps count PNG bytes for the prop frames at the selected DPR plus the character atlas and mask, which both scales share. They allow roughly 12% headroom over the measured assets. Manifest sizes are tracked separately. See the [renderer spike](https://github.com/DeMarkAnalytics/Chorus/tree/ead84dc6/spike/iso-render).

| Metric | Measured | Ceiling |
| --- | ---: | ---: |
| JavaScript added by the isometric scene, gzip | 19,825 B | 150,000 B |
| Sprite PNGs at DPR 1 | 3,707,477 B | 4,200,000 B |
| Sprite PNGs at DPR 2 | 9,655,272 B | 10,800,000 B |

The production builds at `b57c864e` emitted 1,096,500 B gzip for the project dashboard with the isometric scene and 1,076,675 B for the flat-only control. The difference is within the 150,000 B ceiling. The figure moves by about 100 B between builds of one commit: a second pair of builds of `b57c864e`, made by a reviewer in another checkout, gave 19,916 B. Both outputs are in the run evidence linked below. The builds at `18d46d64` measured 13,279 B, before the waiting agents and the other changes to the scene since then.

The prop PNGs account for 2,669,261 B at DPR 1 and 8,617,056 B at DPR 2. The character PNGs total 1,038,216 B. The two manifests total 76,111 B uncompressed.

The seated waiting clip added no atlas cell: `idle-wait`, `type` and `read` each gave up one frame, so the atlas stays 4032 × 3894 px and is 29,213 B smaller. The pouf `wait-b` is taller and its frames are 30,495 B larger over both scales.

The loader fetches only the prop scale the scene draws at, since [Chorus PR #133](https://github.com/DeMarkAnalytics/Chorus/pull/133). A cold load requests the PNGs of one row of the table, plus both manifests. A scene that grows past the scale it holds fetches the other one as well: both scales and the character PNGs total 12,324,533 B, and 12,400,644 B with both manifests, before compression.

## Reproduce the byte measurements

1. In two clean checkouts of the same revision, run `pnpm install --frozen-lockfile`. Leave the first checkout as-is.
2. In the second checkout, edit `src/components/pixel-canvas-widget.tsx`. Remove the `SceneCanvas` and `SceneErrorBoundary` imports and replace the `mode === "flat"` conditional JSX with its existing `PixelFlatScene` branch. Keep the rest of the widget and route unchanged. This is the flat-only control build.
3. Run `pnpm build:local` in both checkouts. Package the isometric build's `public` directory with its standalone output as the Dockerfile does.
4. From the isometric checkout, run:

   ```sh
   node scripts/measure-pixel-view-budget.mjs .next /path/to/flat-checkout/.next /path/to/package/public
   ```

The script sums the unique JavaScript chunks in the Next.js build manifest for the project dashboard page and its layouts. It gzips each chunk at level 9, then subtracts the flat-only total. It reads the packaged sprite manifests and measures the listed PNG files on disk.

## 20-agent frame rate

**Hardware FPS verification is pending BillW.** The rollout task called this a qa3 check. The target deployment is Chorus staging on port 8638. The hardware run needs an authenticated workspace with 20 test agents. Record the renderer, idle FPS, and walking FPS at each DPR against the 60 and 30 FPS targets.

Marvin's 20-agent software-rendering run used a local production build at `12885ebd`, headless Chrome 156 with ANGLE on Vulkan 1.3.0 (SwiftShader Device, Subzero), and an 860 × 484 CSS px canvas. Host load averaged 69–124 on 32 cores. The harness counted browser `requestAnimationFrame` intervals over 10 seconds per phase. Agents played their activity loops during idle and changed zones every 3.5 seconds during walking. See the [run evidence](https://github.com/DeMarkAnalytics/Chorus/tree/238d7a5966793272ca35da093c80e71a7d666879/evidence/iso-verify-20).

| DPR | Software idle FPS (target ≥ 60) | Software walking FPS (target ≥ 30) |
| --- | --- | --- |
| 1 | 49.4–58.8, all runs fail | 28.4–51.2, two pass and one fails |
| 2 | 28.7–46.4, all runs fail | 15.6–27.1, all runs fail |

The ranges include run A, whose values are recorded in `RESULTS.md`. Its raw files were overwritten by run B. The table describes performance on this software renderer under the measured host load.

### Normal size against full size

The full size window draws a much larger canvas, so on 2026-12-23 the same method was run at both sizes in one session. **This is a software-rendering comparison. It does not show that the hardware target is met.** The hardware check above is still pending.

- **Build:** a local production build of the full size change, based on `demark/main` at `05d4e58d`. The run was made before the change's review fixes, which do not change what a frame draws.
- **Browser:** headless Chrome 156 with ANGLE on Vulkan 1.3.0 (SwiftShader Device, Subzero).
- **Host:** 32 cores. The 1-minute load average stayed between 2.1 and 7.3 during the run.
- **Scene:** 20 agents, 10 seconds per phase. In the idle phase the agents play their activity loops, and the scene draws about 10.5 times a second. In the walking phase agents change zones every 3.5 seconds, and the scene draws on every frame.
- **Sizes:** the 862 px scene is the normal size window in a 1031 × 900 browser. It stands for the size every desktop had before this change, when the window was fixed and its canvas measured 860 × 484 (the run above). Full size is measured in a 1920 × 1080 browser.
- **Control:** the projects page, with no scene, held 60 FPS in all four control runs.

Each cell lists round 1, then round 2. The last column is the time spent in `requestAnimationFrame` callbacks per frame, which includes the scene's draw.

| DPR | Scene | Canvas (device px) | Idle FPS | Walking FPS | Callback time while walking, p50 / p95 (ms) |
| --- | --- | --- | --- | --- | --- |
| 1 | 862 px | 862 × 494 | 60.0, 60.0 | 59.9, 60.0 | 1.3 / 3.2, 1.4 / 2.8 |
| 1 | Full size | 1886 × 1002 | 59.3, 59.9 | 59.0, 59.9 | 1.0 / 2.7, 0.9 / 1.9 |
| 2 | 862 px | 1724 × 988 | 60.0, 60.0 | 59.5, 60.0 | 1.0 / 2.2, 1.0 / 2.1 |
| 2 | Full size | 3772 × 2004 | 50.6, 50.7 | 31.5, 29.9 | 20.4 / 29.0, 22.0 / 33.0 |

What the comparison shows:

- **DPR 1:** full size ran at the same rate as the 862 px scene, with 4.4 times the canvas pixels.
- **DPR 2:** full size fell to about 51 FPS idle and about 30 FPS walking. Its canvas has 7.6 million pixels, and one draw took longer than a 16.7 ms frame. The 862 px scene stayed at 60 FPS.
- **Against the earlier table:** these rates are much higher because the host load was 2–7 here and 69–124 there. Compare rows only within one table.

See the [run evidence](https://github.com/DeMarkAnalytics/Chorus/tree/33ce22b71604c5654f7f04ac62c7339bc569ce60/evidence/pixel-view-full-size), which has the harness scripts and the raw results.

### With waiting agents that wander

Since 2026-12-25 waiting agents get up, walk to a few spots and sit down again. The scene draws on every frame while anyone walks, so a scene with waiting agents is no longer at the idle rate most of the time. **These are software-rendering figures as well. The hardware check above is still pending.**

How often somebody walks, from the behaviour module run for an hour at 60 frames a second with five seeds. The room has 20 agents, and the ones that do not wait work at their desks:

| Waiting agents | Frames in which somebody walks | Worst two minutes |
| --- | --- | --- |
| 1 | 8–9% | 15–17% |
| 4 | 27–28% | 38–44% |
| 9 | 51–52% | 65–67% |
| 15 | 56–58% | 67–72% |
| 20 | 56–58% | 70–74% |

Two rules bound this:

- An agent starts a round only while fewer than three waiting agents are out of their seats. This holds back new rounds only. An agent that sits down after a status change, or that leaves a seat a researcher is given, walks at once, so for a moment more than three can be out of their seats.
- In every two minutes there are ten seconds in which nobody wanders.

### Walks go around other agents

Since the same day a walk goes around an agent that sits or stands in its way, wherever the room has a way around (PRD FR-12). Two cases are left out. A walker finishes the tile step it is on, also when another agent takes that tile in that moment. And a walk is not planned again when an agent arrives at its place: a walk planned across a place whose agent was still on its way goes through that agent if it gets there first. In the simulated hours below this happened only where every other way was taken as well; a pass that a new plan on arrival would have avoided did not occur. Waiting agents also leave free the two stools whose tiles are the only ways into the waiting area. The table above is from the code with this rule. The rule changed its figures by at most three points.

How often a walker still passes through a settled agent, from the behaviour module run for an hour at 20 frames a second. A pass is a walker within 0.25 m of where another agent sits or stands. The room has 20 agents:

| Scene | Passes in the hour before, seeds 7, 8, 9 | After |
| --- | --- | --- |
| 15 waiting, 5 researching | 662, 623, 641 | 0, 0, 1 |
| 9 waiting, 11 working | 272, 234, 214 | 0, 0, 1 |

Seeds 10, 11 and 12 gave no pass in either scene after the change. Over seeds 7 to 42, which is 72 simulated hours, 19 passes are left: 6 in the 36 hours with 15 waiting and 13 in the 36 hours with 9. That is about one in four hours. This count also looks at the stretch a walker covers between two frames, as the tests do; at the frames alone it is 17. In 9 of the 19 the walker had begun its tile step before the other agent was given that tile. In the other 10 the room had no way around when the walker began the step. The count varies with the frame time and the seeds. At 60 frames a second the same seeds give 17 passes: 7 of the first kind and 10 of the second. A reviewer counted 19 in 48 hours with frames of 16 ms over seeds 7 to 30, about one in two and a half hours. The two passes in the table have these causes:

- **15 waiting, seed 9:** an agent took a library seat while the walker was already stepping onto that tile. A walker finishes the tile step it is on.
- **9 waiting, seed 9:** two waiting agents had taken the two ways out of the waiting area, so the room had no way around. One stood in the first. The other was on its way to the second and arrived just before the walker did. Open spots in those ways are not held back; only the two stools are.

A path is planned when an agent sets off or its place changes, and when the room changes under a walk. Now it is also planned again for a walk whose remaining path crosses another agent's place, each time the places are given out: when a place changes, and when the roster is refreshed (every 30 seconds, and a second after an event). The walk takes the new plan only when it costs less than the rest of the old one, so a walk with no better way goes on undisturbed. A waiting agent that picks its next spot tries up to six paths as well, without the toll. None of this runs per frame. The time for one plan, measured in Node on the host described below, not in a browser:

| Room | Before | Now, with a way around | Now, with no way around |
| --- | --- | --- | --- |
| 20 agents, 534 floor tiles | 13 µs | 28 µs | 0.3 ms |
| 60 agents, 1,290 floor tiles | 14 µs | 33 µs | 0.9 ms |

With no way around, the search covers the whole floor before it crosses the other agent's tile.

### Frame rates with wandering agents

Frame rates were measured on 2026-12-25 with the method of the tables above, in one session and one round:

- **Build:** a local production build at `746756e3`. This is before walks went around other agents. The frame rates were not measured again after that change.
- **Browser:** headless Chrome 156 with ANGLE on Vulkan 1.3.0 (SwiftShader Device, Subzero).
- **Host:** 32 cores. Other jobs ran at the same time: the 1-minute load average was between 4 and 16 during the first three rows, and between 2 and 8 during the last.
- **Scene:** 20 agents, 9 of them waiting. "Seated" is 10 seconds before anyone has got up. "Wandering" is the two minutes that start 20 seconds after the window opens.

| DPR | Scene | Canvas (device px) | Seated FPS | Wandering FPS, mean of two minutes | Seconds with walking, of 120 | Callback time while wandering, p50 / p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 862 px | 862 × 494 | 60.0 | 60.0 | 72 | 1.4 / 3.1 |
| 1 | Full size | 1886 × 1002 | 59.7 | 55.2 | 70 | 1.0 / 2.9 |
| 2 | 862 px | 1724 × 988 | 60.0 | 58.0 | 64 | 0.7 / 2.7 |
| 2 | Full size | 3772 × 2004 | 55.5 | 42.3 | 57 | 0.1 / 14.0 |

What it shows:

- **At DPR 1, and at DPR 2 in the 862 px scene,** the two minutes average 55 to 60 FPS, under the host load noted above.
- **At DPR 2 and full size,** the two minutes average 42 FPS. The scene is at its walking rate of about 30 FPS for about half the time. Before, it stayed at the rate of a scene with nobody walking (55.5 FPS in this run) until a status changed.
- **Not measured:** the cost of building tinted character strips. Wandering agents use more of them: the walk in up to five views for each colour. By the strip sizes, a full size scene on a DPR 2 display with ten or more waiting agents can fill the 96 MiB strip cache, which then builds strips again as agents set off. This is an estimate from a simulation, not from a browser.

See the [run evidence](https://github.com/DeMarkAnalytics/Chorus/tree/9bcdcad981be9bf77b99a51c7ff2f3e9e90b1421/evidence/pixel-wait), which has the scripts (`scripts/fps-wander.mjs` for the frame rates, `scripts/walking-share.test.ts` for the table of frames, `scripts/walk-through.test.ts` for the passes in the table, `scripts/walk-through-left.test.ts` for the passes that are left and their causes, `scripts/plan-cost.test.ts` for the plan times) and the raw results (`fps-wander.json`, `walk-through-before.txt`, `walk-through-after.txt`, `walk-through-72-hours.txt`, `walk-through-72-hours-60fps.txt`, `plan-cost.txt`, `js-size.json`, `js-size-second-build.json`).
