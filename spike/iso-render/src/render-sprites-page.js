import { WebGLRenderer } from 'three';
import { SPRITE_ANCHOR_Y, SPRITE_SIZE } from './shared.js';
import { loadDesk, makeCamera, makeScene } from './scene.js';

// Called by scripts/render-sprites.mjs: returns 4 PNG data URLs, one per facing (0, 90, 180, 270 degrees about y).
window.renderFacings = async (glbUrl) => {
  const canvas = document.createElement('canvas');
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(SPRITE_SIZE, SPRITE_SIZE, false);
  renderer.setClearColor(0x000000, 0);
  const scene = makeScene();
  const desk = await loadDesk(glbUrl);
  scene.add(desk);
  const camera = makeCamera(SPRITE_SIZE, SPRITE_SIZE, SPRITE_SIZE / 2, SPRITE_ANCHOR_Y);
  const out = [];
  for (let f = 0; f < 4; f++) {
    desk.rotation.y = (f * Math.PI) / 2;
    renderer.render(scene, camera);
    out.push(canvas.toDataURL('image/png'));
  }
  return out;
};
