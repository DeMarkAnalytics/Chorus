# Pixel View performance budget

## Transfer size

The JavaScript ceiling applies to the additional gzip cost of the isometric scene. The sprite caps count PNG bytes for the prop frames at the selected DPR plus the character atlas and mask, which both scales share. They allow roughly 12% headroom over the measured assets. Manifest sizes are tracked separately. See the [renderer spike](https://github.com/DeMarkAnalytics/Chorus/tree/ead84dc6/spike/iso-render).

| Metric | Measured | Ceiling |
| --- | ---: | ---: |
| JavaScript added by the isometric scene, gzip | 13,279 B | 150,000 B |
| Sprite PNGs at DPR 1 | 3,727,965 B | 4,200,000 B |
| Sprite PNGs at DPR 2 | 9,662,715 B | 10,800,000 B |

The production builds at `18d46d64` emitted 1,073,964 B gzip for the project dashboard with the isometric scene and 1,060,685 B for the flat-only control. The difference is within the 150,000 B ceiling.

The prop PNGs account for 2,660,536 B at DPR 1 and 8,595,286 B at DPR 2. The character PNGs total 1,067,429 B. The two manifests total 75,380 B uncompressed.

The current loader preloads both scales. A cold load requests 12,323,251 B of PNGs at either DPR and 12,398,631 B including both manifests before compression. The PNG total exceeds both caps. The table above gives the size of each packaged scale with the shared character PNGs. The loader change that selects one scale based on the rendered scene is pending merge. See [Chorus PR #133](https://github.com/DeMarkAnalytics/Chorus/pull/133).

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
