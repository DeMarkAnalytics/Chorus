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

### Zooming and moving the scene

Since 2026-12-27 the scene can be zoomed and moved. The target (PRD NFR-3) is that steady zooming, and dragging at full zoom, keep at least 90% of the frame rate of walking agents with the whole scene showing. **These are software-rendering figures as well. The hardware check above is still pending.**

- **Build:** the frame rates are from a local production build at `0f1193ded`. The time until sharp and the memory are from a build at `adeb50ad5`. The commits between the two change which pointer events end a drag and one key in the list of agents, not how the scene is drawn. Merges of `demark/main` between and after them touch no file of the scene.
- **Why the numbers still hold after `0f1193ded`:** one later commit changes code, in one condition of the handler that ends a drag. It decides whether the click after a drag is ignored when two buttons were down. The handler runs once at the end of a drag, never during a frame, and nothing that is drawn depends on it. So the frame rates were not measured again.
- **Browser:** headless Chrome 156 with ANGLE on Vulkan 1.3.0 (SwiftShader Device, Subzero), 1920 × 1080, full size window.
- **Host:** 32 cores, shared with other jobs. **A case begins only when the 1-minute load average is 5.5 or lower.** The script waits until it is. A case during which the load rises above 8 is not counted and is run again. The load at the start of every run is in the second table.
- **Scene:** 20 agents. One browser session per DPR, with the four cases in turn, three times. Each case counts `requestAnimationFrame` intervals over 10 seconds.
- **Walking:** the whole scene shows, and agents change zones every 3.5 seconds.
- **Zooming:** one wheel step on every frame: 45 frames in, then 45 frames out, and so on. The steps reach the zoom limit and the whole scene, so each round also draws the room sharp once at the limit.
- **Dragging:** at the zoom limit, a pressed pointer that moves 16 to 24 px on every frame, round an ellipse 480 px wide and 320 px high. After its first round it stays within the squares that are kept around the view, so this case mostly copies.
- **Dragging across the room:** at the zoom limit, a pressed pointer that moves 24 px on every frame along a line, 1000 px to each side and back. Every 256 px a column of squares comes into view and is drawn. Squares left far behind are let go, and drawn again on the way back.

| DPR | Canvas (device px) | Walking FPS, three runs | Zooming FPS, three runs | Dragging FPS, three runs | Dragging across the room FPS, three runs |
| --- | --- | --- | --- | --- | --- |
| 1 | 1886 × 1002 | 59.1, 60.0, 60.0 | 57.5, 57.9, 57.9 | 60.0, 58.0, 59.6 | 60.0, 60.0, 60.0 |
| 2 | 3772 × 2004 | 29.7, 32.3, 31.4 | 29.4, 29.7, 29.5 | 55.8, 56.1, 56.0 | 56.5, 52.1, 57.4 |

Medians against the median of walking in the same session:

| DPR | Walking | Zooming | Dragging | Dragging across the room |
| --- | --- | --- | --- | --- |
| 1 | 60.0 | 57.9 (97%) | 59.6 (99%) | 60.0 (100%) |
| 2 | 31.4 | 29.5 (94%) | 56.0 (178%) | 56.5 (180%) |

Host load (1 minute) when each run began. Three runs at DPR 1 waited 20 to 80 seconds for the load to fall. No case was discarded:

| DPR | Run | Walking | Zooming | Dragging | Dragging across the room |
| --- | --- | --- | --- | --- | --- |
| 1 | 1 | 4.2 | 5.0 | 4.4 | 3.9 |
| 1 | 2 | 3.8 | 3.4 | 2.9 | 5.4 |
| 1 | 3 | 5.5 | 5.3 | 5.3 | 5.2 |
| 2 | 1 | 2.8 | 2.8 | 2.4 | 2.5 |
| 2 | 2 | 2.1 | 2.0 | 1.9 | 1.8 |
| 2 | 3 | 1.6 | 1.5 | 1.7 | 1.7 |

One browser session per DPR, both on 2026-12-27: DPR 1 between 20:05Z and 20:16Z, DPR 2 from 20:47Z to 20:49Z. Between them the host was busy.

- **A session that is not counted.** A first DPR 2 session, right after the DPR 1 one, was stopped after three cases: other jobs raised the load to 17 and then to 42, and its walking run gave 22.9 FPS.
- **The same four cases on `adeb50ad5`,** an earlier commit of this branch, gave 94% and 93% for zooming at DPR 1 and 2, 100% and 163% for dragging, and 100% and 177% for dragging across the room.

What it shows:

- **The target is met at both DPRs** in this renderer, for zooming and for both ways of dragging, under the host load noted above.
- **Dragging at DPR 2 is faster than walking** because a drag copies kept pictures and draws only name tags and the squares that come into view. A walking frame of the whole scene draws all furniture and agents.
- **The first round of a drag can be slower:** in the run on `adeb50ad5` the first dragging run at DPR 2 gave 36.4 FPS, and the next two 52.0 and 55.5. All are above walking.
- **Host load decides these figures.** An earlier run in which another job raised the load to 13 gave 51% for zooming. Compare figures only within one session on a quiet host.

**Time until the room is sharp.** While a zoom moves, the kept pictures are copied stretched, so the room is soft. The time below runs from the last wheel step to the first frame that copies every square unscaled, and it includes the 150 ms rest. Build at `adeb50ad5`, same browser and load rule (host load 1.9 to 3.1), three runs each:

| Zoom | DPR 1, three runs | DPR 1 median | DPR 2, three runs | DPR 2 median |
| --- | --- | --- | --- | --- |
| From the whole scene to 3 times (6 wheel steps), 40 squares | 270, 265, 233 ms | 265 ms | 1050, 682, 674 ms | 682 ms |
| One wheel step out from the zoom limit, 40 squares | 244, 290, 220 ms | 244 ms | 817, 827, 816 ms | 817 ms |
| Six wheel steps out from the zoom limit, to 1.24 times the whole scene, 45 squares | 207, 207, 227 ms | 207 ms | 532, 577, 524 ms | 532 ms |

- **At DPR 2 the room is sharp 0.5 to 0.8 seconds after the zoom stops,** and once in these runs after 1.05 seconds. At DPR 1 it takes 0.2 to 0.3 seconds.
- **The frame that turns the room sharp** also draws the area of every agent in view at the new scale, in that one frame.
- **A drag never makes the room soft.** Squares at the kept scale are drawn in the frame that shows them.

How the rate is reached: drawing a zoomed room directly paints 21.6 million pixels per frame at the zoom limit at DPR 1, onto a canvas of 1.9 million. One run of that, under a host load of 50 to 70, gave 21% to 35% of the walking rate. So a zoomed or moved scene is copied from pictures it keeps:

- **The room in pieces:** floor, walls and furniture as squares of 256 CSS px at the scale the zoom rests at. A drag draws only the squares that come into view.
- **The area around each agent:** the scene with its agents, kept as a bitmap. It is drawn again when that agent's look changes, and when any agent moves in the area, comes into it or leaves it. Areas that overlap are copied oldest first, so the newest shows.
- **The whole scene at its fitted scale:** stretched under everything while a zoom moves, so no part of the view is empty. The pieces are stretched over it, and drawn sharp once the zoom has been still for 150 ms, for about 4 ms per frame.

With the whole scene showing, a frame is drawn as before.

Memory of the kept bitmaps at 4 bytes per pixel, full size window at 1920 × 1080. Canvases made by the page and still alive after a garbage collection were counted. The scene was zoomed to its limit and dragged across the whole room in rows, until it no longer moved (36 drags with 20 agents, 50 with 60). The highest values after any of these drags, on the build at `adeb50ad5`:

| Kept bitmaps | 20 agents, DPR 1 | 20 agents, DPR 2 | 60 agents, DPR 2 |
| --- | --- | --- | --- |
| The floor bitmap, as before this change | 7.2 MiB | 28.8 MiB | 21.4 MiB |
| Added from the first zoom on, and kept: the whole scene's picture | 7.2 MiB | 28.8 MiB | 21.4 MiB |
| Added while zoomed: the pieces (75 at most in these runs; the limit is 77) | 18.8 MiB | 75.0 MiB | 75.0 MiB |
| Added while zoomed: the areas around the agents in view, two bitmaps each | 7.8 MiB | 31.1 MiB | 58.2 MiB |
| **Highest total at one moment, without the floor bitmap** | **33.5 MiB** | **133.9 MiB** | **152.1 MiB** |

- **The pieces have a fixed limit.** The view keeps its own pieces and one more on every side: 77 pieces at this window size, which is 77 MiB at DPR 2. Older pieces are let go as the drag moves on, so a larger room does not add to it.
- **The areas follow the agents in view,** not the size of the room. They are largest at the zoom limit, where an agent is drawn at the art's own size. With 60 agents the view at the limit held up to 15 agents.
- **At rest at the zoom limit,** with 20 agents at DPR 2, the pieces take 40 MiB.
- **Back at the whole scene,** only the whole scene's picture stays: 28.8 MiB more than before at DPR 2.
- **While the pieces for a new scale are made,** the old ones are still held: up to 45 MiB more at DPR 2. The new ones have the same limit of 77 while they are made, also during a drag that is faster than they are drawn.
- **A bitmap that is dropped gives its memory back at once:** its canvas is set to 0 × 0 px instead of waiting for the garbage collector.
- **Not counted:** the canvas itself and the tinted character strips, which this change does not touch.

See the [run evidence](https://github.com/DeMarkAnalytics/Chorus/tree/ee564f3dec4ae60cd68c189441dcea04785f00d1/evidence/pixel-zoom-pan), which has the scripts (`fps.mjs` for the frame rates, `sharp.mjs` for the time until the room is sharp, `mem.mjs` and `memdrag.mjs` for the memory, `proof.mjs` and `walkproof.mjs` for the comparison of the kept pictures with direct drawing) and the raw results.

### Pinching and dragging with fingers

Since 2026-12-28 the scene can be pinched and dragged with fingers on phones and tablets. The PRD asks that the frame rates of pinching and dragging are measured and recorded (NFR-2), and leaves the judgement of smoothness to a test on a real device (NFR-3). The 90% of the section above is used here as a mark to compare against, not as a target. **These are software-rendering figures as well. No real phone or tablet has been measured.**

- **Build:** a local production build at `6be64fa61`.
- **Later commits of this change were not measured again.** They change which mouse clicks around a zoom button select, which state a pinch counts from while a key's slide runs, `touch-action` during a slide, and when the details panel is measured: none of that is part of a measured case. Two of them touch the measured path. Two fingers now change the scene only after the distance between them, or the point between them, has changed by 3 px, and from then on at once; and fingers that move where the scene cannot follow are not drawn. The measured pinch keeps the point between the fingers in place and changes the distance by 1.6 to 15 px per frame, so one frame in 90 waits at the turn from together to apart. Neither adds work to a frame: a frame draws what it drew before, or nothing.
- **Browser:** headless Chrome 156 with ANGLE on Vulkan 1.3.0 (SwiftShader Device, Subzero), with the device emulation of a phone or tablet: touch input, a coarse pointer, and the window sizes and pixel ratios below. Full size view.
- **Devices:** a phone of 390 × 844 CSS px at pixel ratio 3, and a tablet of 820 × 1180 CSS px at pixel ratios 2 and 3, both upright. An iPad of this size has ratio 2, and no tablet of this size with ratio 3 is known to us. Ratio 3 on the tablet is measured as the upper end.
- **Host, load rule and scene:** as in the section above. 32 cores shared with other jobs, 20 agents, one browser session per device and ratio with the four cases in turn, three times, 10 seconds each. A case begins only at a 1-minute load of 5.5 or lower, and a case during which the load rises above 8 is not counted.
- **Fingers:** pointer events of type `touch` on the scene box, sent from inside the page before each frame. So every frame has a new place of the fingers to draw. The browser's own handling of a touch (hit test, `touch-action`) is not in these figures.
- **Walking:** the whole scene shows, and agents change zones every 3.5 seconds.
- **Pinching:** two fingers that move on every frame: 45 frames apart, from 30 px to 300 px between them, then 45 frames together again, and so on: 10 times the whole scene and back. On the tablet the zoom limit is 8.5 times the whole scene. The pinch reaches it after 42 frames and leaves it 4 frames later (about 67 ms), which is less than the 150 ms rest: no round draws the room sharp. On the phone the limit is 19.6 times the whole scene, and this pinch stops at about half of that scale. So the phone's pinching figure covers the lower half of the zoom, and no pinching figure contains a sharp drawing of the room. What that costs is in "Time until the room is sharp" below.
- **Dragging:** at the zoom limit, one finger that moves 16 to 24 px on every frame, round an ellipse 240 px wide and 160 px high. After its first round it stays within the pieces that are kept around the view.
- **Dragging across the room:** at the zoom limit, one finger that moves 24 px on every frame along a line, 1000 px to each side and back. Every 256 px a column of pieces comes into view and is drawn in that frame.

The canvas is as large as the scene box only while the scene is zoomed or moved. With the whole scene showing it is only as high as the scene itself, which is a small part of an upright screen:

| Device | Scene box (CSS px) | Canvas with the whole scene (device px) | Canvas when zoomed (device px) |
| --- | --- | --- | --- |
| Phone, ratio 3 | 356 × 738 | 1068 × 630, 0.7 million pixels | 1068 × 2214, 2.4 million pixels |
| Tablet, ratio 2 | 786 × 1102 | 1572 × 902, 1.4 million pixels | 1572 × 2204, 3.5 million pixels |
| Tablet, ratio 3 | 786 × 1102 | 2358 × 1353, 3.2 million pixels | 2358 × 3306, 7.8 million pixels |

| Device | Walking FPS, three runs | Pinching FPS, three runs | Dragging FPS, three runs | Dragging across the room FPS, three runs |
| --- | --- | --- | --- | --- |
| Phone, ratio 3 | 60.0, 60.0, 60.0 | 56.8, 59.9, 60.0 | 55.7, 56.0, 54.8 | 46.2, 51.9, 53.1 |
| Tablet, ratio 2 | 60.0, 60.0, 60.0 | 52.6, 53.4, 54.0 | 60.0, 60.0, 59.9 | 58.0, 56.4, 56.9 |
| Tablet, ratio 3 | 59.9, 60.0, 58.8 | 28.0, 28.8, 29.5 | 47.7, 44.1, 53.0 | 38.2, 34.9, 44.9 |

Medians against the median of walking in the same session:

| Device | Walking | Pinching | Dragging | Dragging across the room |
| --- | --- | --- | --- | --- |
| Phone, ratio 3 | 60.0 | 59.9 (100%) | 55.7 (93%) | **51.9 (87%)** |
| Tablet, ratio 2 | 60.0 | **53.4 (89%)** | 60.0 (100%) | 56.9 (95%) |
| Tablet, ratio 3 | 59.9 | **28.8 (48%)** | **47.7 (80%)** | **38.2 (64%)** |

Host load (1 minute) when each run began. Four runs waited 10 to 115 seconds for the load to fall. No case was discarded, and the highest load at the end of a counted case was 6.3:

| Device | Run | Walking | Pinching | Dragging | Dragging across the room |
| --- | --- | --- | --- | --- | --- |
| Phone, ratio 3 | 1 | 5.0 | 3.9 | 5.4 | 5.1 |
| Phone, ratio 3 | 2 | 4.3 | 3.8 | 3.7 | 3.4 |
| Phone, ratio 3 | 3 | 3.0 | 3.1 | 3.4 | 4.7 |
| Tablet, ratio 2 | 1 | 5.4 | 4.7 | 4.0 | 4.1 |
| Tablet, ratio 2 | 2 | 4.1 | 3.7 | 3.2 | 3.1 |
| Tablet, ratio 2 | 3 | 3.3 | 3.6 | 3.4 | 3.3 |
| Tablet, ratio 3 | 1 | 4.0 | 4.5 | 4.5 | 4.4 |
| Tablet, ratio 3 | 2 | 5.4 | 4.3 | 4.7 | 4.8 |
| Tablet, ratio 3 | 3 | 5.5 | 5.2 | 5.0 | 5.2 |

All three sessions on 2026-12-28: the tablet at ratio 2 from 05:06Z to 05:09Z, the tablet at ratio 3 from 05:30Z to 05:35Z, the phone from 05:35Z to 05:38Z.

- **An earlier session,** on a build of this branch before two fixes for turning the device (they change no drawing), gave 100%, 92% and 88% on the phone. On the tablet at ratio 2 it gave 85% and 84% for pinching in its two runs. Its third tablet run was discarded four times at host loads of 25 to 75, and the session was stopped.
- **A session that is not counted.** A first session of the tablet at ratio 3 was stopped after seven cases. At that time the script began a case after 10 minutes of waiting, whatever the load was. One walking run began at a load of 5.7, and one dragging run gave 14.2 FPS while other jobs raised the load to 35. The counted sessions at ratio 3 ran with a limit of almost two hours instead, and no run in them waited longer than 115 seconds.

What it shows:

- **Under the 90% mark:** dragging across the room on the phone (87%, and 88% in the earlier session), pinching on the tablet at ratio 2 (89%, and 84 to 85% in the earlier session), and all three cases on the tablet at ratio 3 (48%, 80% and 64%).
- **Software drawing is the likely cause.** Pinching follows the number of pixels. The zoomed canvas has 2.4 to 3.5 times the pixels of the canvas the walking case draws, and on the tablet at ratio 3 it has 7.8 million. Dragging does not: the phone at ratio 3 is slower than the tablet at ratio 2, which has more pixels. That fits the pixel ratio: a piece and an agent's area have 2.25 times the pixels at ratio 3.
- **Pinching on the tablet at ratio 2:** the scene's own work takes 0.6 ms per frame (95th percentile 1.0 ms), and still about one frame in eight takes two frame times. That time is the browser's, which draws the stretched pictures without a graphics card here.
- **Dragging across the room on the phone:** a frame that draws a new column of pieces takes 40 to 50 ms of the scene's own work (95th percentile). At ratio 3 a piece is 768 × 768 px, 2.25 times the pixels of a piece at ratio 2.
- **The tablet at ratio 3:** a walking frame takes 9 ms of the scene's own work, a frame that draws new pieces 60 to 75 ms (95th percentile), and a pinching frame takes two frame times (median 33.3 ms).
- **Real hardware has not been measured.** A phone or tablet draws a canvas with its graphics card. These figures say what the scene costs per pixel, not what a device shows. The device test before the merge judges smoothness: a long, fast drag across the room on a phone, and a pinch on a tablet.
- **In the mouse build both canvases had the same size** (1886 × 1002 px at ratio 1), so its walking case drew as many pixels as its zooming case. Here the walking case draws far fewer, and the percentages of the two sections do not compare one to one.

**Time until the room is sharp** after a pinch stops, measured as in the section above: from the last move of a finger to the first frame that copies every piece unscaled, with the 150 ms rest. Two fingers go from one distance to the other in 12 frames and come up. Same build, browser and load rule (the load was 1.6 to 4.9 after each case, once 6.5), three runs each:

| Pinch | Phone, ratio 3 | Median | Tablet, ratio 2 | Median | Tablet, ratio 3 | Median |
| --- | --- | --- | --- | --- | --- | --- |
| From the whole scene to 3 times | 272, 220, 223 ms | 223 ms | 373, 333, 351 ms | 351 ms | 876, 565, 573 ms | 573 ms |
| From 3 times to the zoom limit | 347, 186, 250 ms | 250 ms | 332, 194, 223 ms | 223 ms | 299, 217, 210 ms | 217 ms |
| A little out from the limit, to 0.83 of it | 319, 267, 260 ms | 267 ms | 345, 436, 380 ms | 380 ms | 831, 675, 696 ms | 696 ms |
| Out from the limit to a third of it | 321, 278, 291 ms | 291 ms | 278, 278, 489 ms | 278 ms | 519, 511, 507 ms | 511 ms |

- **Pieces drawn for the new scale:** 8 to 12 on the phone, 20 to 24 on the tablet.
- **On the phone and on the tablet at ratio 2 the room is sharp 0.2 to 0.5 seconds after the fingers stop.** On the tablet at ratio 3 it takes 0.2 to 0.9 seconds.

Memory of the kept bitmaps at 4 bytes per pixel, counted as in the section above: the scene was pinched to its limit and dragged with one finger across the whole room in rows, until it no longer moved (70 drags on the phone, 55 on the tablet). The highest values after any of these drags, 20 agents, same build:

| Kept bitmaps | Phone, ratio 3 | Tablet, ratio 2 | Tablet, ratio 3 |
| --- | --- | --- | --- |
| The floor bitmap, as before | 2.6 MiB | 5.4 MiB | 12.2 MiB |
| Added from the first zoom on, and kept: the whole scene's picture | 2.6 MiB | 5.4 MiB | 12.2 MiB |
| Added while zoomed: the pieces | 67.5 MiB (30 pieces, the limit there) | 54.0 MiB (54 pieces; the limit is 56) | 121.5 MiB (54 pieces; the limit is 56) |
| Added while zoomed: the areas around the agents in view, two bitmaps each | 41.7 MiB | 26.5 MiB | 59.5 MiB |
| **Highest total at one moment, without the floor bitmap** | **95.8 MiB** | **77.5 MiB** | **174.2 MiB** |
| The same with the floor bitmap | 98.4 MiB | 82.9 MiB | 186.4 MiB |

- **The limit of the pieces counts pieces, not bytes, so their memory grows with the square of the pixel ratio.** A piece is 1 MiB at ratio 2 and 2.25 MiB at ratio 3. So the same view keeps 2.25 times the memory at ratio 3.
- **Some phones have a ratio above 3.** At 3.5 a piece is 896 × 896 px, and the phone's 30 pieces would take about 92 MiB. This is calculated, not measured.
- **On a phone at ratio 3 the pieces stay under the 77 MiB of the mouse build** (1920 × 1080 at ratio 2), because a phone's view needs fewer pieces, and the total stays under its 133.9 MiB. **On a tablet at ratio 3 both go above it:** 121.5 MiB of pieces and 174.2 MiB in total.
- **A device short of memory cannot be simulated here.** The device test before the merge looks for it: zoomed in fully, the scene is dragged around the whole room for about half a minute, and the view is closed and opened again a few times. Empty patches in the room, or a page that reloads by itself, would show it.
- **At rest at the zoom limit** the pieces take 18.0 MiB on the phone, 20.0 MiB on the tablet at ratio 2 and 45.0 MiB at ratio 3.
- **An agent's area is as large on a phone as on a tablet at the same ratio,** because at the zoom limit an agent is drawn at the art's own size on both. The tablet's view held up to 8 agents in these runs, the phone's up to 5.

See the [run evidence](https://github.com/DeMarkAnalytics/Chorus/tree/cd67a6e953a72f738d9cb324120a749da8d223db/evidence/pixel-touch), which has the scripts (`fps.mjs`, `sharp.mjs`, `memdrag.mjs`, and `checks.mjs` and `webkit.mjs` for the checks of the gestures in the built app) and the raw results.
