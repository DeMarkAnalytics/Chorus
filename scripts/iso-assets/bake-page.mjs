// Runs inside the pinned Chromium (loaded by bake.mjs): renders one GLB per call, then the labelled contact sheet.
import { Box3, Group, Scene, Vector3, WebGLRenderer } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { AO, addLights, makeCamera } from './camera.mjs';

const dpr1 = []; // { id, deg, frame, imageData } kept for the contact sheet

// GTAOPass builds its denoise noise with SimplexNoise, whose permutation table comes from Math.random; a fixed seed keeps the bake byte-reproducible.
function seeded(fn) {
  const real = Math.random;
  let a = 0x2f6e2b1;
  Math.random = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  try { return fn(); } finally { Math.random = real; }
}

function renderFrame(renderer, scene, holder, deg, dpr, frame) {
  const camera = makeCamera({ dpr, frameW: frame.w, frameH: frame.h, anchorY: frame.anchorY });
  const { widthPx, heightPx } = camera.userData;
  renderer.setSize(widthPx, heightPx, false);
  holder.rotation.y = (deg * Math.PI) / 180;
  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(1);
  composer.setSize(widthPx, heightPx);
  const ao = seeded(() => new GTAOPass(scene, camera, widthPx, heightPx));
  ao.updateGtaoMaterial({ radius: AO.radius, distanceExponent: AO.distanceExponent, thickness: AO.thickness, scale: AO.scale, samples: AO.samples, distanceFallOff: AO.distanceFallOff });
  ao.blendIntensity = AO.blendIntensity;
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(ao);
  composer.addPass(new OutputPass());
  composer.render();
  composer.dispose();
  ao.dispose();
  const gl = renderer.getContext();
  const raw = new Uint8Array(widthPx * heightPx * 4);
  gl.readPixels(0, 0, widthPx, heightPx, gl.RGBA, gl.UNSIGNED_BYTE, raw);
  const rgba = new Uint8Array(raw.length);
  const stride = widthPx * 4;
  for (let y = 0; y < heightPx; y++) rgba.set(raw.subarray((heightPx - 1 - y) * stride, (heightPx - y) * stride), y * stride); // GL rows run bottom-up
  return { width: widthPx, height: heightPx, rgba };
}

window.iso = {
  async info() {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return { renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown' };
  },

  // job: { id, glbUrl, frame: {w,h,anchorY}, facings: number[], dprs: number[], keepForSheet: boolean } -> [{ deg, dpr, width, height, rgba: Uint8Array, clipped }]
  async bakeAsset(job) {
    const canvas = document.createElement('canvas');
    const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setClearColor(0x000000, 0);
    const scene = addLights(new Scene());
    const gltf = await new GLTFLoader().loadAsync(job.glbUrl);
    const box = new Box3().setFromObject(gltf.scene);
    const c = box.getCenter(new Vector3());
    gltf.scene.position.set(-c.x, -box.min.y, -c.z); // centred on x/z, standing on y = 0
    const holder = new Group();
    holder.add(gltf.scene);
    scene.add(holder);
    const frames = [];
    for (const dpr of job.dprs) {
      for (const deg of job.facings) {
        const { width, height, rgba } = renderFrame(renderer, scene, holder, deg, dpr, job.frame);
        const edge = (x, y) => rgba[(y * width + x) * 4 + 3] !== 0;
        let clipped = false;
        for (let x = 0; x < width && !clipped; x++) clipped = edge(x, 0) || edge(x, height - 1);
        for (let y = 0; y < height && !clipped; y++) clipped = edge(0, y) || edge(width - 1, y);
        frames.push({ deg, dpr, width, height, rgba, clipped });
        if (dpr === 1 && job.keepForSheet) dpr1.push({ id: job.id, deg, frame: job.frame, imageData: new ImageData(new Uint8ClampedArray(rgba), width, height) });
      }
    }
    renderer.dispose();
    renderer.forceContextLoss();
    return frames;
  },

  // Every asset x facing at DPR 1, whole frame (nothing cropped), with the anchor marked. Text makes the bytes machine-dependent, so iso:check skips it.
  async contactSheet() {
    const pad = 8, label = 18;
    const ids = [...new Set(dpr1.map((f) => f.id))];
    const cellW = Math.max(...dpr1.map((f) => f.frame.w)) + pad;
    const cellH = Math.max(...dpr1.map((f) => f.frame.h)) + pad + label;
    const cols = Math.max(...ids.map((id) => dpr1.filter((f) => f.id === id).length));
    const sheet = document.createElement('canvas');
    sheet.width = cols * cellW + pad;
    sheet.height = ids.length * cellH + pad;
    const ctx = sheet.getContext('2d');
    ctx.fillStyle = '#d8d8d8';
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.font = '13px monospace';
    ids.forEach((id, row) => {
      dpr1.filter((f) => f.id === id).forEach((f, col) => {
        const x = pad + col * cellW, y = pad + row * cellH + label;
        const tmp = document.createElement('canvas');
        tmp.width = f.imageData.width;
        tmp.height = f.imageData.height;
        tmp.getContext('2d').putImageData(f.imageData, 0, 0);
        ctx.fillStyle = '#f4f4f4';
        ctx.fillRect(x, y, f.frame.w, f.frame.h);
        ctx.drawImage(tmp, x, y);
        ctx.strokeStyle = '#c0392b';
        ctx.strokeRect(x + 0.5, y + 0.5, f.frame.w - 1, f.frame.h - 1);
        ctx.beginPath();
        ctx.moveTo(x + f.frame.w / 2 - 5, y + f.frame.anchorY);
        ctx.lineTo(x + f.frame.w / 2 + 5, y + f.frame.anchorY);
        ctx.moveTo(x + f.frame.w / 2, y + f.frame.anchorY - 5);
        ctx.lineTo(x + f.frame.w / 2, y + f.frame.anchorY + 5);
        ctx.stroke();
        ctx.fillStyle = '#111';
        ctx.fillText(`${id} ${f.deg}°`, x, y - 5);
      });
    });
    return sheet.toDataURL('image/png');
  },
};
