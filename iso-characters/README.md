# Evidence: base iso character (Chorus task d275e815)

Viewer screenshots for the GLBs committed on `feat/iso-characters` under `assets/characters/base/`.
They're kept on this branch so the screenshots stay out of the asset PR.

Each strip comes from three.js r187 GLTFLoader + AnimationMixer in Playwright's Chromium (SwiftShader). It samples the clip at 0/25/50/75% of its length, from a front-3/4 view (top row) and a side view (bottom row), with a hemisphere fill and a warm key light from the upper left.

| Clip | Source | File |
|---|---|---|
| walk | preset 30 Casual Walk | anim-walk.png |
| idle-wait | preset 0 Idle | anim-idle-wait.png |
| type | Text to Motion | anim-type.png |
| read | Text to Motion, take 2 | anim-read.png |
| write | Text to Motion, take 2 | anim-write.png |
| play | Text to Motion | anim-play.png |

Also included: `rigged-bind-pose.png`, Meshy's textured thumbnail, and the two rejected first takes for read and write.
