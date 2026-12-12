// Option (a): canvas 2D draws pre-rendered sprites back to front. Imports nothing from three.js.
import { BOB_AMPLITUDE_M, CANVAS_H, CANVAS_W, FPS_WINDOW_MS, PX_PER_M, SPRITE_ANCHOR_Y, SPRITE_SIZE, UP, bobY, layout, project } from './shared.js';

const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const desks = layout()
  .map((d) => ({ ...d, ...project(d.x, 0, d.z) }))
  .sort((a, b) => a.depth - b.depth); // far to near

let sprites;
function draw(tMs) {
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  for (const d of desks) {
    const lift = bobY(d.i, tMs) * UP[1] * PX_PER_M; // vertical world offset projects onto screen y by UP[1]
    ctx.drawImage(sprites[d.facing], Math.round(d.sx - SPRITE_SIZE / 2), Math.round(d.sy - SPRITE_ANCHOR_Y - lift));
  }
}
const sync = () => ctx.getImageData(0, 0, 1, 1); // forces the canvas to flush before the timestamp

(async () => {
  sprites = await Promise.all(
    [0, 1, 2, 3].map(async (f) => {
      const img = new Image();
      img.src = `sprites/desk-${f}.png`;
      await img.decode();
      return img;
    }),
  );
  draw(0);
  sync();
  const firstPaintMs = performance.now();
  let frames = 0;
  let drawMs = 0;
  const t0 = performance.now();
  await new Promise((resolve) => {
    const tick = () => {
      const now = performance.now();
      draw(now - t0);
      sync();
      drawMs += performance.now() - now;
      frames++;
      if (now - t0 < FPS_WINDOW_MS) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
  const elapsed = performance.now() - t0;
  window.__result = { firstPaintMs, fps: (frames * 1000) / elapsed, frames, avgDrawMs: drawMs / frames, bobAmplitudeM: BOB_AMPLITUDE_M };
})();
