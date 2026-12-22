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

The prop loader currently preloads both scales. A cold load requests 12,323,251 B of PNGs, exceeding the single-scale cap at either DPR. Loading only the selected scale would save 8,595,286 B at DPR 1 and 2,660,536 B at DPR 2. The loader needs to select frames by DPR and load the new scale if DPR changes.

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

The qa3 FPS check is pending. The Chorus staging build on port 8638 serves both manifests from `18d46d64`. Chrome 156.0.8078.47 on this devbox reported ANGLE SwiftShader and software-only Canvas 2D through DevTools SystemInfo. The check requires an authenticated workspace with 20 test agents. Record the browser renderer and FPS at both DPRs.

Marvin's 20-agent software-rendering run used a local production build at `12885ebd`, headless Chrome 156 with SwiftShader, and an 860 × 484 CSS px canvas. Host load averaged 69–124 on 32 cores. The harness counted browser `requestAnimationFrame` intervals over 10 seconds per phase. Agents played their activity loops during idle and changed zones every 3.5 seconds during walking. See the [run evidence](https://github.com/DeMarkAnalytics/Chorus/tree/238d7a5966793272ca35da093c80e71a7d666879/evidence/iso-verify-20).

| DPR | Idle FPS (target ≥ 60) | Walking FPS (target ≥ 30) |
| --- | --- | --- |
| 1 | 49.4–58.8, all runs fail | 28.4–51.2, two pass and one fails |
| 2 | 28.7–46.4, all runs fail | 15.6–27.1, all runs fail |

The ranges include run A, whose values are recorded in `RESULTS.md`. Its raw files were overwritten by run B. The table describes performance on this software renderer under the measured host load. GPU-backed qa3 results are still needed.
