# Pixel View: walks into a seat that faces the viewer (not for merge)

Frames of the last steps of a walk into a seat, drawn with the committed sprites and the scene's own layout, motion
and depth order at `de5c28c6`. In each picture the top row draws the walker as a plain point (the order before the
fix) and the bottom row draws it as the scene does now. A frame labelled "SEAT OVER AGENT" has the seat drawn after
the agent.

- `beanbag-walk-in.png`: library seat 5, walked into from the front.
- `desk-chair-walk-in.png`: desk 0, walked into from behind.
- `stool-walk-in.png`: stool 0, walked into from the side.

Made with `walk-strip.mjs`, run from a copy inside `scripts/iso-assets/` so that it finds `sharp`:
`node scripts/iso-assets/walk-strip.mjs <repo root> <out.png>`.
