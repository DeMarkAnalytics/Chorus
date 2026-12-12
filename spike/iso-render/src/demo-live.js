// Option (b): live three.js scene, OrthographicCamera at the same angle, same 20-desk layout.
import { WebGLRenderer } from 'three';
import { BOB_AMPLITUDE_M, CANVAS_H, CANVAS_W, FPS_WINDOW_MS, bobY, layout } from './shared.js';
import { loadDesk, makeCamera, makeScene } from './scene.js';

const canvas = document.getElementById('c');
const antialias = new URLSearchParams(location.search).get('aa') !== '0'; // ?aa=0 is a supplementary no-MSAA variant
const renderer = new WebGLRenderer({ canvas, alpha: true, antialias });
renderer.setPixelRatio(1);
renderer.setSize(CANVAS_W, CANVAS_H, false);
renderer.setClearColor(0x000000, 0);
const scene = makeScene();
const camera = makeCamera(CANVAS_W, CANVAS_H, CANVAS_W / 2, CANVAS_H / 2);
const gl = renderer.getContext();
const px = new Uint8Array(4);
const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // forces the GPU to finish before the timestamp

(async () => {
  const template = await loadDesk('assets/desk.glb');
  const desks = layout().map((d) => {
    const obj = template.clone(true); // shares geometry, material and texture
    obj.rotation.y = (d.facing * Math.PI) / 2;
    obj.position.set(d.x, 0, d.z);
    scene.add(obj);
    return { ...d, obj };
  });
  renderer.render(scene, camera);
  sync();
  const firstPaintMs = performance.now();
  let frames = 0;
  let drawMs = 0;
  const t0 = performance.now();
  await new Promise((resolve) => {
    const tick = () => {
      const now = performance.now();
      for (const d of desks) d.obj.position.y = bobY(d.i, now - t0);
      renderer.render(scene, camera);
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
