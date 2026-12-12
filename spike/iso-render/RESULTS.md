# Isometric render spike: pre-rendered sprites vs live Three.js

Asset: `assets/desk.glb` (2,995 triangles, one 2k texture, ~0.96 x 0.69 x 0.46 m with a monitor on top).
**20 desks stand in for "about 20 agents"**; characters are out of scope for this spike.

## Camera (same for both options)

Orthographic, **30° elevation, 45° yaw**, 180 px per metre, DPR 1, 1280 x 800 canvas. Layout: 5 x 4 grid, 1.2 m spacing, facing = `index % 4` (0/90/180/270° about y). Sprites are drawn back to front by distance along the view direction. Idle bob: +/-0.03 m sine on y, per-desk phase.

## Results (median of 3 cold runs)

| | (a) Pre-rendered sprites + canvas 2D | (b) Live Three.js (0.187.0) |
|---|---|---|
| Added JS, gzip (min + gz, esbuild) | **0.7 KB** (746 B) | **153.4 KiB = 157.1 KB** (157,137 B) |
| Baseline for the above | the Chorus app ships no three.js (not in `package.json`, `pnpm-lock.yaml` or `src/`), so the full bundle counts | same |
| Asset bytes | **122,874 B** (4 PNGs, 120.0 KiB) | **2,599,776 B** (GLB, 2.48 MiB) |
| First paint, all 20 desks drawn | **293 ms** (runs: 281 / 293 / 348) | **604 ms** (runs: 601 / 604 / 657) |
| FPS over 10 s of idle bob | **248** (runs: 263 / 248 / 246) | **14.5** (runs: 14.5 / 14.5 / 14.7) |
| Mean per-frame draw time | 2.4 ms | 68.7 ms |

Supplementary row, not part of the budget: live with MSAA off (`demo-live.html?aa=0`): first paint 576 ms, **36.2 FPS** (runs: 36.2 / 36.4 / 28.2), 27.4 ms per frame.

### Budget check (from elaboration: <= ~150 KB gzip added, first paint no slower than sprites)

- **Added JS:** (b) is 157,137 B gzipped (153.4 KiB, 157.1 KB), about 7 KB over the ~150 KB line (decimal), and the app has no three.js to share. (a) is under 1 KB.
- **First paint:** (b) is about 2.0x slower than (a) (604 vs 293 ms), so it fails this condition.
- On these numbers the live option meets neither condition. The first-paint gap is mostly loading and decoding the 2.6 MB GLB with its 2k texture, plus three.js parse/compile; a smaller texture would narrow it (not measured here).

## Caveats: read before trusting the FPS

- **No GPU on this machine.** Chrome used ANGLE over SwiftShader (software Vulkan), so WebGL was CPU-rasterised; the canvas 2D path is software-rasterised in headless Chrome too. The live FPS is a worst case and says little about real hardware; first-paint and byte numbers are less affected. A run on a GPU laptop would be needed before leaning on the FPS gap.
- FPS was measured with `--disable-frame-rate-limit --disable-gpu-vsync` so it shows render cost instead of the 60 Hz ceiling; (a) at ~250 FPS is therefore not a real-world number either.
- Each frame forces a 1-pixel readback (`getImageData` / `readPixels`) so the draw has finished before the timestamp. That adds the same kind of sync cost to both options.
- Sprites are baked at 180 px/m for DPR 1. At DPR 2 they would need re-rendering at 2x (roughly 4x the PNG bytes); the live scene scales for free.
- three.js 0.187.0 (the current release), `WebGLRenderer` + `GLTFLoader` imported by name, esbuild `--minify` tree-shaking only. Earlier notes cite ~153 KB for the full r148 build; I did not try trimming further (custom renderer builds, dropping GLTF extensions).
- Not done: the optional downscaled-texture GLB row.

## Method

- Each run: fresh Chrome 156 process, new context, server sends `Cache-Control: no-store` (cold cache), viewport 1280 x 800, DPR 1.
- **First paint:** `performance.now()` (ms since navigation start) right after the first full draw of all 20 desks, after the sync readback.
- **FPS:** `requestAnimationFrame` frames counted over 10 s while every desk bobs, redrawing each frame.
- **Added JS:** `node scripts/build.mjs` (esbuild, bundle + minify, ESM), then gzip level 9. The sprite demo imports nothing from three.js.
- Raw data: `runs/measurements.json`; bundle sizes: regenerate with `npm run build` (`dist/bundle-sizes.json`).

## Sprites

Rendered by `scripts/render-sprites.mjs` (headless Chrome + three.js, orthographic, transparent, 256 x 256, 4 antialiased facings). Anchor (desk base centre) is pixel row 190 of 256; see `sprites/manifest.json`.

| Path | Bytes |
|---|---|
| `sprites/desk-0.png` (0°) | 31,111 |
| `sprites/desk-1.png` (90°) | 32,326 |
| `sprites/desk-2.png` (180°) | 29,889 |
| `sprites/desk-3.png` (270°) | 29,548 |
| **Total** | **122,874** |

## Side by side

Left: sprites on canvas 2D. Right: live Three.js. Same angle, layout and lights.

![side by side](side-by-side.png)

## Reproduce

```sh
cd spike/iso-render
npm install
npm run build      # bundles the demos
npm run sprites    # re-renders sprites/desk-{0..3}.png from assets/desk.glb
npm run measure    # 3 cold runs per demo, writes runs/measurements.json, then side-by-side.png
node scripts/serve.mjs 8080   # then open demo-sprites.html / demo-live.html
```

Needs Google Chrome at `/usr/bin/google-chrome` (edit the path in `scripts/*.mjs` otherwise). Nothing here is imported by the app; the spike has its own `package.json`.
