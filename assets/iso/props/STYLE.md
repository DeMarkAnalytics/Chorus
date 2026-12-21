# Iso props: style rules

Readable copy of the approved art direction (PRD b7c76bd0, *Isometric art direction*, with the style-mock
corrections BillW approved on 2026-12-17). The data the pipeline and renderer read is
[`art-direction.json`](./art-direction.json); if the two disagree, the JSON wins and this page is out of date. The
camera, light rig and caps are owned by `scripts/iso-assets/camera.mjs` and `lib.mjs`; the JSON mirrors them and
its unit test fails if they drift.

## Look
- Stylised low-poly, toy-like and Sims-adjacent: simple readable shapes, bevelled edges, smooth colour areas, light texture.
- At most **3,000 triangles**, GLB under 1 MB (1,000,000 B), 1K textures. Meshy preview at `target_polycount` 3000, then refine with texture.
- No text, logos, UI on screens or fine clutter. Monitors and arcade screens are flat screen teal.

## Palette (fixed in light and dark themes; only the canvas background follows the theme)

| Role | Name | Hex |
|---|---|---|
| Primary wood | Oak | `#C99A66` |
| Dark wood / trim | Walnut | `#8A5A3B` |
| Walls, light surfaces | Cream | `#EFE6D4` |
| Carpet | Warm grey | `#A39E93` |
| Metal, plastic, chair frames | Charcoal | `#3A3A3C` |
| Accent 1 (primary) | Muted teal | `#3F8F8A` |
| Accent 2 | Coral | `#D0705A` |
| Accent 3 | Mustard | `#D9A441` |
| Plants | Leaf | `#5F9A5A` |
| Monitor and arcade screens | Screen teal | `#22403E` |
| Glass and water | Pale blue | `#A9CFE0` |

A variant may swap its accent (teal, coral, mustard) but never brings in a colour outside this table.

## Light (baked; source of truth is `scripts/iso-assets/camera.mjs`)
- Key: warm `#FFF4E0` directional at (−4, 8, 5), upper left of the view, intensity 1.5.
- Fill: hemisphere, sky `#EFE6D4`, ground `#A39E93`, intensity 2.8.
- Soft AO: GTAO, radius 0.25 m, blend 0.8. No cast shadows in the PNGs.
- The renderer draws a **contact shadow** under each sprite at runtime: a charcoal ellipse at 30% opacity, sized to the footprint.

## Camera, grid and sprites
- Orthographic, 30° elevation, 45° yaw, **180 px per metre** at DPR 1. Four facings: 0/90/180/270°.
- **1 m tiles**: a 255 × 127 px diamond at DPR 1. Every asset states its footprint in tiles.
- Baked at DPR 1 and **DPR 2** (DPR 2 doubles every figure below). The anchor is the base centre.

| Class | Frame (w × h, DPR 1) | anchorY | Used by |
|---|---|---|---|
| S | 256 × 256 | 190 | wait, floor tiles |
| T | 256 × 448 | 384 | desk, chair, libseat, shelf, arcade, plant, lamp, cooler, coffee, clock, wall-half |
| X | 384 × 512 | 416 | board, wall-full |
| R | 512 × 256 | 128 | rug |

Desks are in T because the monitor reaches about 1.06 m (BillW, 2026-12-17); their `boundsHeightM` (1.1 m)
is the height to resize and fit to, while `footprintM` keeps the 0.75 m desktop. The clock is baked with its
centre at `mountHeightM` (1.8 m) above the wall-base anchor. R is 512 × 256, not the
PRD's 512 × 192: a 1.5 × 2.0 m rug projects to about 445 × 226 px. The unit test checks that every
footprint projects inside its class at every facing, with a 2 px margin for Meshy items.

## Walls and floors (renderer-drawn, not Meshy)
- Sims-style cutaway: full 2.4 m walls only on the far north and west edges; zones are split by 1.0 m half-walls. No wall stands in front of an agent.
- floor-carpet (warm grey, 1 px darker seam), floor-wood (oak, 3 planks per tile), wall-full (cream, 0.1 m walnut skirting), wall-half (cream, oak cap).
- Drawn faces are shaded as the light rig would light them: **top 100%, left 88%, right 72%** of the base colour.

## Variety
- 2–3 variants per core furniture type; decor, floors and walls have one each. No runtime tint on furniture.
- Variants are chosen by a stable hash of the slot index, so the scene never reshuffles.

## Meshy prompt template

```
Stylized low-poly {asset}, {variant details}. Simple bevelled shapes, soft matte materials,
warm office palette: {palette colours from the table}. Single object, centred, upright,
real-world size about {W} x {D} x {H} m. No text, no logos, no clutter, no baked shadows,
no floor or background.
```

Flat pieces (the rug) say "lying flat" instead of "upright". Put hex values inline, taken only from the palette.
