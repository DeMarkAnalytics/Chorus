# Iso assets: optimize, bake, check, characters

Raw Meshy GLB -> committed GLB -> iso sprites. Dev tooling only: three.js, playwright, gltf-transform, sharp, meshoptimizer and fflate are exact-pinned `devDependencies` and never reach the app bundle (`__tests__/hygiene.test.mjs`).

```sh
pnpm install
pnpm exec playwright install chromium     # the pinned bake browser (once per box / playwright bump)

pnpm iso:optimize --in <raw.glb> --id <id> --footprint 1x1 --meta <generation.json>
pnpm iso:bake                              # assets/iso/props -> public/iso/props + assets/iso/props/contact-sheet.png
pnpm iso:check                             # caps, manifest, sprite set, and a re-bake that must not change a byte
pnpm iso:characters                        # assets/characters/render.config.json -> public/iso/characters/characters{.png,-mask.png,.json}
pnpm iso:places --out <png>                # contact sheet: every seat design in every direction, with its agent
```

- **Optimize** caps a GLB at 3000 triangles, 1024px textures and < 1,000,000 B, then writes `<id>.glb` and its `manifest.json` entry. `--meta` carries the generation record (prompt, preview/refine task ids and credits, seed, attempts). Run it **before** committing so a raw GLB never enters git history.
- **Prepare** (`iso:optimize --prepare`) starts from the raw GLB exactly as Meshy serves it and first applies the entry's recorded `sizing` (rotate, scale to the art-direction size) and `localEdit.steps` (`prepare.mjs`: `recolour`, `repaint`, `borrowTexel`, `alignNormals`, `dropComponent`, `addQuad`, each with its thresholds in the manifest). To rebuild a committed GLB, download the `refine.taskId` model and run `pnpm iso:optimize --in <raw.glb> --id <id> --prepare`; a file that does not match the recorded `raw.sha256` (required with a `sizing`) is refused. An entry with a `sizing` or `localEdit` refuses to optimize without `--prepare`. For a new asset, put `sizing` (`method`, `targetM` as `[w, h, d]`, optional `rotateXDeg` / `rotateYDeg`) and any `localEdit` in `--meta` and pass `--prepare`; it measures and records `scale` and `finalM`. The asset must also be in `art-direction.json`, with that entry's frame in `--meta`, and a new variant in `VARIANTS` (`src/lib/iso/assets/index.ts`), or it is never drawn. In `--meta`, `null` clears an optional field; when `--meta` names a new Meshy task, `--in` must be that task's GLB, and the tool lists the old model's fields you must give, or clear if optional (a new preview task adds the prompt record and any rotation).
- **Bake** renders 4 facings x DPR 1 and 2 with `camera.mjs` in Playwright's bundled Chromium with SwiftShader forced, lit by `addLights` (warm key + hemisphere fill) with a GTAO pass (`AO` in `camera.mjs`). `CHROME_PATH=<chrome>` is for debugging only: it is recorded as `bake.override` in `sprites.json` and `iso:check` refuses it.
- An entry's optional `mountHeightM` (from `art-direction.json`, passed in `--meta`) hangs a wall item with its centre that many metres above the anchor; without it the bake stands the model on the floor.
- **Check** takes `--assets <dir>` and `--sprites <dir>` (defaults above) and `--no-rebake` to skip the browser step. `__fixtures__/` is a complete synthetic tree for trying it: `pnpm iso:check --assets scripts/iso-assets/__fixtures__/assets --sprites scripts/iso-assets/__fixtures__/sprites`.
- `ISO_BAKE_TESTS=1 pnpm test scripts/iso-assets` also runs the Chromium-backed tests.

Notes
- Any change to the lights or AO re-hashes every sprite, so re-bake and commit them together. `bake-page.mjs` fixes the `Math.random` seed `GTAOPass` draws its noise from; `iso:check` fails the re-bake without it.
- `manifest.creditCap` is the approved Meshy budget (600 unless BillW raises it on the idea): raising it is a reviewed diff, not something `iso:check` can judge. `iso:optimize` adds the credits a run records on its entry (kept tasks, `retexture`, `discarded`) to `creditsSpent`; pass `--credits-spent <total>` for spend no entry records, when `--meta` replaces a Meshy task (required), or when you itemise spend that was already counted.
- `sprites.json` records the sha256 of the GLB each prop was baked from, so a re-optimized GLB with stale sprites fails `iso:check --no-rebake`; only the full check proves the bytes by re-baking.
- Bake only GLBs that `iso:optimize` produced or a maintainer reviewed: Chromium runs without its sandbox on devboxes, the bake page can reach only its own loopback server, and the GLB is parsed and capped before it is rendered.
- CI runs the static part of `iso:check` on the committed props (`check.test.mjs`), but not the Chromium bake or its byte comparison; the determinism proof is run by hand (two boxes, same i9 CPU, on the committed fixture).
- `contact-sheet.png` has rendered text, so its bytes differ per machine; commit it only when reviewers need to see it.

## Places sheet (`iso:places`)

`places-sheet.mjs` draws every place an agent settles in: each desk chair, library seat and stool design in each
direction the layout turns it, each library seat a second time with a waiting agent in it, a bank of arcade cabinets
with its three players and a whiteboard with two writers and a watcher. It reads the committed sprites and runs the scene's own code from `src/lib/iso` (layout, the place table in
`places.ts`, the depth order, the projection), loaded through Vite, so a change to an offset or to the depth rule shows
on the next run. Furniture and bodies only: no floor, walls, shadows or tints. Run it after changing `PLACES`, a seat
model or a seated clip, and post the sheet on the PR. The labels are rendered text, so the bytes differ per machine:
the sheet is not committed. `--agents <n>` picks the headcount the layout is built for (default 20).

## Characters (`iso:characters`)

`render-characters.mjs` renders the animated character GLBs in `assets/characters/base/` into one base atlas, one
pixel-aligned clothing-mask atlas and `characters.json` (the module contract in the *Iso agent characters* tech design).
Everything it does is set by `assets/characters/render.config.json`:

- **frame** (`w`, `h`, `anchorY`, DPR 1): one cell size for every frame; the anchor (`w / 2`, `anchorY`) is the floor
  point under the character. `pnpm iso:characters --measure` renders into an oversized frame and prints how far each
  clip reaches from the anchor, so the frame can be re-sized after a new character or clip. A frame that touches its
  cell edge fails the render.
- **views**: the model yaw (degrees, `holder.rotation.y`) for S, SE, E, NE and N. S (45°) and E (135°) face straight
  down and right on screen; SE (90°) and NE (180°) face along the world tile axes, so walking along a grid axis matches
  its sprite. SW, W and NW are the runtime's horizontal flips of SE, E and NE.
- **clips**: per clip, the GLB, and one loop to sample: `frames` evenly over `[start, start + period)`. The loop windows
  were picked where the pose at the end best matches the start (smallest mean joint-angle difference); `fps` is
  `frames / period`, so playback runs at the clip's real speed. A window may run past the end of a source clip that
  loops (`sit-wait` does): the time wraps. `shift` (`[x, z]` in metres, optional) moves a clip whose body is not over
  the rig's rest position, such as a seated preset that sits down behind where it stood. It is recorded with the
  sampling in `characters.json`.
- **frame count**: the atlas holds 198 frames of this size inside `maxAtlasPx`, which is 39 per view. The seven clips
  use all 39 (8 + 4 + 5 + 3 + 8 + 8 + 3). A new clip or a longer one needs frames from another clip, a smaller frame
  (`--measure` shows the poses need 222 × 351 px of the 224 × 354) or a second atlas.
- **encode**: the base atlas is a palette PNG (libimagequant `quality` 80, no dither); the mask alpha is snapped to
  `maskLevels` steps. This is what keeps base + mask under the 1.5 MB budget (NFR-2) without cutting frames or scale.
- **maxAtlasPx** caps both atlas sides (4096, the safe texture size for low-end GPUs).

Same camera, light rig and GTAO pass as the prop bake (`camera.mjs`, `bake-page.mjs`), at the props' 180 px/m, DPR 1
only. The mask pass swaps each mesh to white with an alpha map built from the base-colour texture by
`clothing.mjs` (the classifier `--lift-grey` uses), with depth on and blending off, so skin or hair in front of
clothing hides it exactly as in the base pass. Re-running gives an identical `characters.json` and identical atlas
sizes; the PNG bytes may differ across machines (quantisation), which the contract does not require.
