// Runs inside the pinned Chromium (loaded by render-characters.mjs): renders one animated character GLB per call,
// every sampled time x view, as a base pass (the prop bake's lit + GTAO pipeline) and a clothing mask pass.
import { AnimationMixer, Box3, CanvasTexture, Group, MeshBasicMaterial, NoBlending, NoColorSpace, Scene, Vector3, WebGLRenderer } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { addLights } from './camera.mjs';
import { makePipeline, readFrame } from './bake-page.mjs';
import { greyWeight } from './clothing.mjs';

// White where the base-colour texel is clothing (greyWeight), as an alpha map on the same UVs as the texture.
function maskMaterial(map) {
  const { width, height } = map.image;
  const src = document.createElement('canvas');
  src.width = width;
  src.height = height;
  const ctx = src.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(map.image, 0, 0);
  const img = ctx.getImageData(0, 0, width, height);
  const px = img.data;
  for (let i = 0; i < px.length; i += 4) {
    const w = Math.round(greyWeight(px[i], px[i + 1], px[i + 2]) * 255);
    px[i] = px[i + 1] = px[i + 2] = w;
    px[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const alphaMap = new CanvasTexture(src);
  alphaMap.colorSpace = NoColorSpace;
  alphaMap.flipY = map.flipY;
  alphaMap.channel = map.channel;
  alphaMap.wrapS = map.wrapS;
  alphaMap.wrapT = map.wrapT;
  alphaMap.magFilter = map.magFilter;
  alphaMap.minFilter = map.minFilter;
  // NoBlending writes (1, 1, 1, mask) straight into the frame, so non-clothing pixels land fully transparent while
  // still writing depth: skin or hair in front of clothing hides it, exactly as in the base pass.
  return new MeshBasicMaterial({ color: 0xffffff, alphaMap, transparent: true, blending: NoBlending, depthWrite: true });
}

window.chars = {
  async info() {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return { renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown' };
  },

  // job: { glbUrl, frame: {w,h,anchorY}, views: [{name, deg}], times: number[], shift: [x, z] }
  //   -> { centre: [x, z], frames: [{ view, i, width, height, base: Uint8Array, mask: Uint8Array }] }
  async renderClip(job) {
    const canvas = document.createElement('canvas');
    const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setClearColor(0x000000, 0);
    const scene = addLights(new Scene());
    const gltf = await new GLTFLoader().loadAsync(job.glbUrl);
    if (gltf.animations.length !== 1) throw new Error(`${job.glbUrl}: expected 1 animation, got ${gltf.animations.length}`);
    // Centre on the rest pose's x/z (the same rig in every clip), so all clips share one foot anchor; feet stay on y = 0.
    const rest = new Box3().setFromObject(gltf.scene);
    const c = rest.getCenter(new Vector3());
    // `shift` then moves a clip whose body is not over that anchor: a seated preset that sits down behind where it stood.
    gltf.scene.position.set(-c.x + job.shift[0], 0, -c.z + job.shift[1]);
    const holder = new Group();
    holder.add(gltf.scene);
    scene.add(holder);
    const meshes = [];
    gltf.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
    const base = new Map(meshes.map((m) => [m, m.material]));
    const masks = new Map(meshes.map((m) => {
      if (!m.material.map) throw new Error(`${job.glbUrl}: mesh ${m.name} has no base-colour texture to classify`);
      return [m, maskMaterial(m.material.map)];
    }));
    const mixer = new AnimationMixer(gltf.scene);
    const clip = gltf.animations[0];
    const action = mixer.clipAction(clip);
    action.play();
    const pipeline = makePipeline(renderer, scene, 1, job.frame);
    const frames = [];
    for (const view of job.views) {
      holder.rotation.y = (view.deg * Math.PI) / 180;
      job.times.forEach((t, i) => {
        action.time = t % clip.duration; // a window may run past the end of a looping source clip
        mixer.update(0);
        for (const m of meshes) m.material = base.get(m);
        const b = pipeline.render();
        for (const m of meshes) m.material = masks.get(m);
        renderer.setRenderTarget(null);
        renderer.clear();
        renderer.render(scene, pipeline.camera);
        const k = readFrame(renderer, b.width, b.height);
        frames.push({ view: view.name, i, width: b.width, height: b.height, base: b.rgba, mask: k.rgba });
      });
    }
    pipeline.dispose();
    for (const m of masks.values()) { m.alphaMap.dispose(); m.dispose(); }
    renderer.dispose();
    renderer.forceContextLoss();
    return { centre: [+c.x.toFixed(4), +c.z.toFixed(4)], frames };
  },
};
