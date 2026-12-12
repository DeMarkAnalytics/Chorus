# Iso prop assets: optimize, bake, check

Raw Meshy GLB -> committed GLB -> iso sprites. Dev tooling only: three.js, playwright, gltf-transform, sharp, meshoptimizer and fflate are exact-pinned `devDependencies` and never reach the app bundle (`__tests__/hygiene.test.mjs`).

```sh
pnpm install
pnpm exec playwright install chromium     # the pinned bake browser (once per box / playwright bump)

pnpm iso:optimize --in <raw.glb> --id <id> --footprint 1x1 --meta <generation.json>
pnpm iso:bake                              # assets/iso/props -> public/iso/props + assets/iso/props/contact-sheet.png
pnpm iso:check                             # caps, manifest, sprite set, and a re-bake that must not change a byte
```

- **Optimize** caps a GLB at 3000 triangles, 1024px textures and < 1,000,000 B, then writes `<id>.glb` and its `manifest.json` entry. `--meta` carries the generation record (prompt, preview/refine task ids and credits, seed, attempts). Run it **before** committing so a raw GLB never enters git history.
- **Bake** renders 4 facings x DPR 1 and 2 with `camera.mjs` in Playwright's bundled Chromium with SwiftShader forced. `CHROME_PATH=<chrome>` is for debugging only: it is recorded as `bake.override` in `sprites.json` and `iso:check` refuses it.
- **Check** takes `--assets <dir>` and `--sprites <dir>` (defaults above) and `--no-rebake` to skip the browser step. `__fixtures__/` is a complete synthetic tree for trying it: `pnpm iso:check --assets scripts/iso-assets/__fixtures__/assets --sprites scripts/iso-assets/__fixtures__/sprites`.
- `ISO_BAKE_TESTS=1 pnpm test scripts/iso-assets` also runs the Chromium-backed tests.
