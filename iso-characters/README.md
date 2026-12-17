# Evidence: base iso character (Chorus task d275e815)

Viewer screenshots for the GLBs committed on `feat/iso-characters` under `assets/characters/base/` (round 2 @ 36e196f9).
They're kept on this branch so the screenshots stay out of the asset PR.

Each strip comes from three.js r187 GLTFLoader + AnimationMixer in Playwright's Chromium (SwiftShader). It samples the clip at 0/25/50/75% of its length, from a front-3/4 view (top row) and a side view (bottom row), with a hemisphere fill and a warm key light from the upper left.

| Clip | Source | Measured motion | File |
|---|---|---|---|
| walk | preset 30 Casual Walk | right upper arm 26°, hips yaw −6..2° | anim-walk.png |
| idle-wait | preset 243 Idle 3 | hips yaw −4..6° | anim-idle-wait.png |
| type | Text to Motion | hands 15–23° | anim-type.png |
| read | Text to Motion, take 2 | held pose | anim-read.png |
| write | Text to Motion, take 3 | right forearm 121°, upper arm 45°, hips yaw −45..18° | anim-write.png |
| play | Text to Motion | hands 41–43° | anim-play.png |

Round 2 also lifted the clothing albedo from #858585 to #D8D8D8: compare `texture-before-lift.png` and `texture-after-lift.png`.

Rejected takes: `rejected-*` files (read take 1, write takes 1 and 2, idle presets 0, 11 and 244).
