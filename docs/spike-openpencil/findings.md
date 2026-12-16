# Spike findings: OpenPencil output in the Chorus UI

Branch `homer/spike-openpencil` (throwaway, not merged) on DeMarkAnalytics/Chorus, based on `origin/demark/main` 632b3635.
Library: `@open-pencil/core` 0.18.0 (CanvasKit/WASM). Read-only rendering only; no editing, no save round-trip.

## Summary

- **It works in Chorus's React/Next 15 stack** through a thin `<canvas>` wrapper (`SkiaRenderer`). No Vue, no iframe.
- **Fidelity is high once the host does three small things** (set the page colour, pick the page, pass an asset reader). Against Figma's own thumbnails, the six `.fig` files differ by 1.0–5.6 mean abs error (0–255) and 0.0–2.7% of 4x-downsampled blocks, and the 57 MB Material 3 kit by 8.1 and 1.9%.
- **The cost is load weight and integration work, not rendering quality:** +14.0 MB of `.next/static` (10.7 MB of it WASM, 3.8 MB gzip for `canvaskit.wasm`), a `next.config.ts` workaround set, a new `tsc` error, and parse time that scales with file size (2.1–2.8 s for the 6.7 MB `design.pen`, 20.8 s for a 57 MB `.fig`).
- **Recommendation:** use the embed for the read-only preview, and do not treat it as a replacement for the plugin-interface route. See the last section. The comparison is qualitative.

## 1. Measurements (task 1, carried over)

Method: baseline `pnpm build` of 632b3635, then `pnpm build` with the spike; size is the sum of `.next/static` file sizes; time is 5 cold headless-Chrome contexts against `next start` on localhost. **The timings are indicative only**: WebGL was software (SwiftShader) on a loaded box (about +-15%). **Treat the 3.8 MB gzip `canvaskit.wasm` transfer as the stable figure.** Task 1's numbers were re-measured by the reviewer and matched.

| What | Baseline | With spike | Delta |
|---|---|---|---|
| `.next/static` total | 20,360,801 B | 34,325,108 B | +13,964,307 B |
| JS | 20,057,650 B (625 files) | 23,357,884 B (650 files) | +3,300,234 B |
| WASM | 0 | 10,664,047 B | +10,664,047 B |
| First Load JS shared by all routes | 108 kB | 109 kB | +1 kB |

- The spike route is 3.5 kB of page code, 122 kB first load. Everything else is lazy: opening the page pulls 17 JS chunks (649,025 B encoded, 1,923,505 B decoded).
- WASM raw to gzip transfer: `canvaskit` 9,961,010 to 3,819,671 B; `harfbuzz` 444,394 to 181,449 B; `taffy` 258,643 to 95,506 B. `canvaskit.wasm` is emitted by webpack and also copied to `public/`; a real deploy carries one copy.
- Time to first render of `design.pen` (click to first frame; 5 runs): median 3,275 ms, range 3,042–3,726 ms. Fixed cost (import, CanvasKit init, fonts, first frame) is about 0.8 s; parsing dominates.

### Load cost by file (this task; one cold run each, box less loaded than task 1, still software WebGL, indicative)

| File | Size | Nodes | Parse | First render | Total click to frame |
|---|---|---|---|---|---|
| `variable-override-precedence.fig` | 41 KB | 44 | 182 ms | 114 ms | 0.8 s |
| `slots.fig` | 46 KB | 100 | 304 ms | 340 ms | 1.3 s |
| `checkout.fig` | 99 KB | 48 | 194 ms | 803 ms | 1.7 s |
| `circle-text.fig` | 155 KB | 8 | 185 ms | 367 ms | 1.1 s |
| `demo.fig` | 295 KB | 603 | 388 ms | 1,029 ms | 2.1 s |
| `gold-preview.fig` | 550 KB | 2,369 | 1,154 ms | 2,726 ms | 4.5 s |
| `docs/design.pen` (8 frame views) | 6.7 MB | 20,037 | 2,081–2,779 ms | 162–928 ms | 2.8–3.9 s |
| `material3.fig` | 57.3 MB | 78,947 | 20,751 ms | 1,243 ms | 22.7 s |

First render varies with how much is in the viewport. `nuxtui.fig` (86 MB) was fetched but not rendered. Parse runs on the main thread inside the page, so a large file blocks it; a worker or server-side parse would be needed for files like Material 3.

## 2. Integration friction

- **`next.config.ts` (webpack):** importing `@open-pencil/core/io` fails the client build because it pulls html, pptx and `undici` (via unifont), which use `node:` builtins. Workarounds in the spike: alias directly to the `.pen` and `.fig` reader files (the `.pen` reader is not in the package `exports` map), `undici: false`, and strip the `node:` scheme with empty fallbacks for about 30 builtins. These are spike code and would need hardening and a Turbopack equivalent.
- **Static assets the host must serve:** `canvaskit.wasm` and the bundled fonts (Inter, Caveat, Noto Naskh, emoji metrics) at known URLs. The spike copies them into `public/` with `scripts/openpencil-spike-assets.sh` (untracked).
- **`tsc`: the new error is caused by the spike.** `npx tsc --noEmit` on a clean worktree of 632b3635 (with a baseline `node_modules`, generated Prisma client copied in) exits 0 with no errors. On the spike branch it reports exactly one error: `src/components/__tests__/pixel-canvas.test.tsx(34,71): TS2345 CanvasRenderingContext2D is not assignable to GPUCanvasContext`. The lockfile shows `@open-pencil/canvaskit@0.18.0` depends on `@webgpu/types@0.1.21`, which changes the global `HTMLCanvasElement.getContext` typings. Adopting this would need a type-scope fix.
- The `pnpm add` re-resolved the lockfile (+1193/-526 lines); that churn is not part of the finding.
- **Runtime network dependency:** for `.pen` files the library fetches icons from `https://api.iconify.design/lucide.json?icons=...` while loading. `design.pen` names 115 distinct lucide icons and all resolve there. `IOContext.icons` accepts a host-supplied provider, so a self-hosted mirror is possible; I did not test offline behaviour or a custom provider.

## 3. Fidelity

### Method and limits

- **Reference for `.fig`:** each `.fig` zip contains a `thumbnail.png` that Figma wrote, plus `meta.json` with the thumbnail's page region (`render_coordinates`) and canvas colour. I rendered the same region in the prototype and compared to the thumbnail. This is a comparison with **Figma-authored output**, but the thumbnails are small (88–512 px on the long side), so only layout, colour, fills and glyph shapes can be judged; sub-pixel and hinting differences cannot.
- **"Against OpenPencil":** the prototype uses OpenPencil's own renderer, so it would match the OpenPencil app by construction; I did not run the OpenPencil app or CLI and make no claim from it.
- **Reference for `design.pen`: none.** No Pencil render exists on the box, so the `.pen` section is an inspection of the render against the file's own data, not a diff.
- **Diff metric:** the thumbnail is composited on the `meta.json` background; the render is Lanczos-resized to the thumbnail size. `MAE` is the mean absolute channel difference (0–255). `px>32` is the share of pixels whose largest channel difference exceeds 32. `blk>32` is the same after a 4x box downsample, which suppresses anti-aliasing and hinting.
- Sources: seven `.fig` files from `open-pencil/open-pencil` (`public/demo.fig`, `packages/docs/developers/comark/checkout.fig`, and `tests/fixtures/{gold-preview,circle-text,slots,variable-override-precedence,material3}.fig` via Git LFS). Images are in `evidence/`.

### `.fig` results (host sets page colour and page; rulers off)

| File | Page | MAE | px>32 | blk>32 | Montage (Figma thumbnail, prototype, diff heat) |
|---|---|---|---|---|---|
| `checkout.fig` | 1 | 1.02 | 0.94% | 0.01% | `evidence/checkout-montage.png` |
| `variable-override-precedence.fig` | 2 | 0.96 | 1.16% | 0.00% | `evidence/variable-override-precedence-montage.png` |
| `slots.fig` | 2 | 1.99 | 2.13% | 0.04% | `evidence/slots-montage.png` |
| `circle-text.fig` | 1 | 2.29 | 1.65% | 0.00% | `evidence/circle-text-montage.png` |
| `gold-preview.fig` | 1 | 3.03 | 3.34% | 0.19% | `evidence/gold-preview-montage.png` |
| `demo.fig` (88 px thumb) | 1 | 5.57 | 5.44% | 2.70% | `evidence/demo-montage.png` |
| `material3.fig` (145 px thumb) | 1 | 8.11 | 10.45% | 1.85% | `evidence/material3-montage.png` |

### Differences found

1. **Canvas colour is not read from the file.** `SkiaRenderer` paints its own `pageColor`; the `.fig` colour lives in `meta.json` `client_meta.background_color` and is not on the parsed page. Without setting `renderer.pageColor`, the four dark-canvas files differ on 57–80% of pixels (`circle-text` 120.4 MAE, `slots` 144.2, `variable-override-precedence` 166.2, `demo` 91.6; see `evidence/circle-text__nobg-montage.png`). Setting it from `meta.json` removes that. `checkout` is unaffected (the default is close to its #F5F5F5).
2. **Editor chrome is on by default.** Rulers are drawn on the canvas unless `renderer.showRulers = false`.
3. **Page choice is the host's.** `slots` and `variable-override-precedence` have two pages and Figma's thumbnail shows the second; rendering page 1 gave 148 and 171 MAE. This was a harness error on my side, not a renderer fault.
4. **Residual differences are glyph edges.** The diff images for `gold-preview`, `circle-text`, `slots`, `variable-override-precedence` and `checkout` show only thin outlines around text and strokes; layout, fills, rounded corners, shadows, gradients and the embedded raster images in `gold-preview`, `demo` and `circle-text` match as far as the thumbnails resolve (I inspected the montages for all but `variable-override-precedence`, which I judged from its metrics only).
5. **Not resolved:** `demo.fig` keeps 2.7% block difference concentrated in frames 02, 04 and 05 (image and gradient content), but its thumbnail is 88 px wide, so I cannot say whether that is a defect. On `material3.fig`, the left-column section headings render lighter than in Figma's thumbnail; I did not investigate (font fallback is a candidate, unconfirmed).
6. **Fonts:** only Inter, Caveat, Noto Naskh and the emoji metrics are bundled. The `.fig` and `.pen` runs showed no font download. Whether a given file's fonts were honoured was not checked per file.

### `design.pen` (Chorus design file; inspection only, no reference)

Eight frames rendered: Kanban, Ideas, Schedules (Light and Dark), Agents Usage (Dark), Project Team (Light and Dark), Pixel Workspace Zones. Screens: `evidence/pen-*-op.png`, `evidence/pen2-pixel-zones-dark-op.png`. The file has 166 top-level frames, 15,149 typed nodes in the JSON (the parser reports 20,037 scene nodes, which includes instance expansion; I did not reconcile the two counts), 36 variables and Mode (Light/Dark) themes.

What rendered correctly: layout (auto-layout frames, nested), text, rounded corners and strokes, dividers, progress bars and badges, the dropdown overlay on Schedules, and the Light/Dark theme variables (the Light and Dark Schedules frames pick the right palette, including the footer "Light"/"Dark" label).

Differences and open points:

1. **`.pen` image fills need a host reader.** The first render left the Pixel Workspace frame empty because the `.pen` names `images/pixel-workspace-zones.png` relative to the file. Passing `readAsset` to `readPenDocument` fixed it (the 20-agent pixel scene then drew fully; `evidence/pen2-pixel-zones-dark-op.png`). The file references four images; one, `images/generated-1772508501625.png`, is not in the repo, so that fill cannot draw anywhere.
2. **Icons need Iconify at load time** (section 2). 65 icon objects in the source carry no icon name and draw nothing (some may be instance overrides; I confirmed one) (the "Verified" icon in the Kanban Done card is one); that is a source gap, not a renderer fault.
3. **Fonts:** 5,851 of 6,449 text nodes use IBM Plex Sans and 138 IBM Plex Mono, which are not bundled, and no font was fetched. Text drew in a fallback face that looks like Inter (not verified which). Widths therefore differ from what Pencil shows.
4. **Possible overflow from that:** on the Kanban "In Progress" card, the "2 workers" chip crosses the card's right border. I believe this is the wider fallback font, but I cannot confirm without a Pencil reference.
5. **Long text:** the "Scene notes" line under the Pixel Workspace Zones dialog (219 characters, no width or `textGrowth`) runs past the dialog edge as a single line. The node carries no wrap setting, so I think the file defines this; I did not confirm Pencil's behaviour.

## 4. Recommendation versus the plugin-interface route

**Basis, stated plainly:** the plugin-interface route was not prototyped. What I know of it comes from the Chorus project ideas (BillW's goal of interactive human + agent design during proposal generation; Bob's research notes on OpenPencil Cloud, its MCP server and CLI, the Vue SDK, and the Chorus authz model). So this comparison is **qualitative**, and the measured data above are only for the embed.

| | Embed `@open-pencil/core` in the Chorus React UI (this spike) | Plugin-interface route (documents plugin, first plugin OpenPencil) |
|---|---|---|
| What it gives | A read-only render of `.pen` and `.fig` inside Chorus pages, using Chorus's own components | A source-agnostic interface (`.fig`, `.pen`, `.sketch`; CLI, MCP, Cloud) with live co-design, snapshots into proposal documents, permissions |
| Editing and live co-design | None. The editor, presence, collaboration and the agent's design tools are not part of `core` | Provided by OpenPencil Cloud or the app plus MCP; Chorus links out or embeds a read-only frame |
| Fidelity (measured) | High for layout, fills, shadows, gradients and images; host must set page colour, page, assets; fonts are fallback unless the host supplies them | Not measured here; Cloud/app rendering would be the same engine |
| Weight on Chorus | +14 MB static (3.8 MB gzip WASM), build-config workarounds, a typing change, main-thread parse seconds for big files | Ops weight instead: Postgres, an S3 store, a TLS proxy with WebSockets (Bob's notes), and no JS bundle cost in Chorus beyond an iframe/embed |
| Runtime dependencies | Iconify (or a mirror), served fonts and WASM | A running OpenPencil Cloud or app |

Recommendation:

1. **Do not choose between them on this evidence; they cover different jobs.** The embed is a viable way to *show* a design in Chorus. It does not replace the interactive and agent surface the plugin route is for.
2. **If a read-only preview inside Chorus is wanted,** the embed is feasible but not free. Plan for: the `next.config.ts` work (and a Turbopack answer), the `@webgpu/types` fix, serving WASM and fonts from one place, a host `readAsset`, `pageColor` and page selection, a self-hosted icon provider, and parsing large files off the main thread. For files in the `design.pen` class (a few MB) the load is a few seconds on software WebGL (indicative), and the WASM download is the part that will not shrink.
3. **A lighter alternative for the preview** is the read-only Cloud embed or server-side PNG/SVG export through the CLI (both from Bob's notes; I did not test them). They avoid the bundle and build cost but need a running OpenPencil.
4. **Not covered by this spike:** editing, the `.pen`/`.fig` save round-trip, collaboration, behaviour offline, a real GPU (all timings are software WebGL), `nuxtui.fig`, and a Pencil-rendered reference for `design.pen`. A Pencil export of a few `design.pen` frames would turn section 3's inspection into a true diff.

## Reproduce

Check out the branch, then: `pnpm install --frozen-lockfile`, `scripts/openpencil-spike-assets.sh`, copy `docs/images/pixel-workspace-*.png` to `public/openpencil-spike/images/`, put the `.fig` files in `public/openpencil-spike/`, `SWC_NATIVE_BINDING_CACHE=<dir> DATABASE_URL=postgresql://x@localhost/x pnpm build`, `next start -p 8791`. Query params on `/login/openpencil-spike`: `src`, `fit=page`, `view=x,y,w,h`, `page`, `bg=r,g,b`, `w`, `h`. `scripts/openpencil-fidelity/render.mjs` and `diff.py` drive Chrome and compute the diff (paths inside them are from the devbox run).
