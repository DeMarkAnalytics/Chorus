# ADR: Render the isometric Pixel View with pre-rendered sprites on canvas 2D

- **Status:** Accepted for the later children; "clearly looks better" is a visual call. If it is contested, BillW decides.
- **Date:** 2026-12-12
- **Evidence:** [`RESULTS.md`](RESULTS.md), `runs/measurements.json`, [`side-by-side.png`](side-by-side.png)

## Decision

Use **pre-rendered sprites drawn on a canvas 2D**. Do not add Three.js to the app.

## The rule applied to the measured numbers

The rule from elaboration: use sprites unless Three.js **clearly looks better** *and* stays within budget (no more than about 150 KB gzipped added, no slower first paint with 20 desks standing in for about 20 agents). Three.js has to win on all three conditions. It wins on none.

| Condition | Sprites (a) | Live Three.js 0.187.0 (b) | (b) passes? |
|---|---|---|---|
| Clearly looks better | reference | indistinguishable in the screenshot (see below) | No |
| Added JS, min + gzip | 746 B (0.7 KB) | **157,137 B = 153.4 KiB = 157.1 KB**; the app ships no three.js, so the full amount counts | No, about 7 KB over the ~150 KB line (decimal KB) |
| First paint, 20 desks (median of 3 cold runs) | 293 ms | 604 ms (about 2.1x slower) | No |

Any one failure is enough to fall back to sprites.

Units: the three.js figure is 157,137 bytes. In KiB (1024 B) that is 153.4, in KB (1000 B) it is 157.1. Against a ~150 KB budget the decimal figure applies, which puts it about 7 KB over. Earlier text in RESULTS.md said "153.4 KB, about 3 KB over"; that mixed the units and has been corrected.

**The decision rests on bytes and first paint only.** Live FPS (14.5 vs 248) is deliberately not a deciding factor: it was measured on software GL (ANGLE over SwiftShader, no GPU), with frame-rate limiting disabled. It is a worst case and says little about real hardware. A GPU run would be needed before leaning on it. The supplementary MSAA-off row (36.2 FPS, 576 ms first paint) did not change either budget result.

Not measured: a downscaled-texture GLB. Most of the 2.6 MB GLB is the 2k texture, so a 512-1k texture might narrow the first-paint gap. It cannot change the 157 KB JS result.

## Screenshot

![side by side](side-by-side.png)

Left: sprites on canvas 2D. Right: live Three.js. Same camera (orthographic, 30° elevation, 45° yaw), layout (5 x 4 desks) and lights. Reading it: desk shapes, wood colour, monitors and drawer detail match. I see no difference that would justify the extra cost, so the "clearly looks better" test fails. The verifier checks this against the image.

`side-by-side.png` is a composite of two screenshots of the two demos. **No script in this spike produces it**; it was assembled by hand. To reproduce, open `demo-sprites.html` and `demo-live.html` through `node scripts/serve.mjs 8080` at 1280 x 800 and put the captures side by side.

## Meshy access route and credit cost

- **Route:** the official Meshy MCP server (`https://mcp.meshy.ai/mcp`), registered as a user-scope Claude Code server and authenticated with OAuth, driven from a headless Chorus daemon wake. Plan: **Pro**.
- **API:** Meshy v2 text-to-3d, preview then refine (`assets/meshy.json` has prompts, task IDs and output hashes).
- **Cost of the test desk: 15 credits.** Preview 5 (meshy-t2.5, target 3,000 polygons), refine 10 (meshy-7 texturing, 2k). Balance went from 1,310 to 1,295. No retries.
- **Output:** `assets/desk.glb`, 2,995 triangles, 2,599,776 B, one 2k texture, about 0.96 x 0.69 x 0.46 m. The model added a monitor despite "no clutter on top"; kept as is.

## Consequences for the later children

**Art direction**
- The camera is fixed: orthographic, 30° elevation, 45° yaw, 180 px per metre. Every asset is baked from that view in 4 facings (0/90/180/270°).
- Sprites are baked at DPR 1. Supporting DPR 2 means re-baking at 2x, which is roughly 4x the PNG bytes (the 4 desk PNGs are 122,874 B today). Decide the target DPR before the art is produced.
- Lighting and shading are baked into the sprites, so they cannot change at runtime. This follows from how sprites work and was not tested here.

**Asset pipeline**
- Meshy (MCP) produces a GLB, then `scripts/render-sprites.mjs` (headless Chrome plus three.js, build-time only) bakes 256 x 256 transparent PNGs, 4 facings, with the base centre anchored at pixel row 190 (`sprites/manifest.json`).
- three.js stays a dev/build dependency of the pipeline and is never shipped to the browser. The spike scripts are the starting point; they need Chrome at `/usr/bin/google-chrome` and software GL is fine for baking.
- A texture downscale step is an optional optimisation for the pipeline only, since the GLB does not ship.

**Renderer**
- Canvas 2D, sprites drawn back to front by distance along the view direction, anchored on the base centre. Idle motion (a +/-0.03 m bob) is just a sprite offset. Measured: about 2.4 ms per frame for 20 desks on software rasterisation.
- No three.js in `package.json`, no WebGL context to manage.

**Characters (Marvin's task: generate, rig and animate the base character via Meshy)**
- Characters must also end up as sprites. A rigged, animated Meshy character therefore has to be baked into per-facing frame sheets. That multiplies bytes by frames x facings, and by 4 again at DPR 2. This is an inference from the desk numbers and was not measured; the character task should budget for it early.
- If the frame-sheet size turns out too large or the animation set too rich for sprites, that is the point to revisit this ADR, ideally with a measurement on real GPU hardware.
