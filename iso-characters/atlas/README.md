# Character atlas evidence (task bfbd9cce)

Rendered from `feat/iso-characters` @ d6f8e1f7 (`pnpm iso:characters`).

- `headings-8way.png`: rows walk, idle-wait, type, read, write, play; columns S, SE, E, NE, N (rendered) then NW, W, SW (runtime mirrors of NE, E, SE). Frame 0 of each.
- `clips-SE-all-frames.png`: every sampled frame of every clip in the SE view.
- `tint-demo.png`: one walk frame, its mask, then the runtime recipe (mask, `source-in` fill, `multiply` over base) in six hues.
- `quantisation-original-q90-q80-q70.png`: 2x nearest-neighbour crops of the lossless render and palette PNGs at quality 90, 80 (shipped), 70.
