// Synthetic test input for the iso tooling: a textured sphere on a plinth, over the optimize caps (>3000 tris, 2048px texture). Not a Meshy asset.
import { Document } from '@gltf-transform/core';
import sharp from 'sharp';
import { makeIO } from './lib.mjs';

function sphere(radius, cy, segW, segH) {
  const pos = [], nor = [], uv = [], idx = [];
  for (let y = 0; y <= segH; y++) {
    for (let x = 0; x <= segW; x++) {
      const u = x / segW, v = y / segH, th = u * 2 * Math.PI, ph = v * Math.PI;
      const n = [Math.cos(th) * Math.sin(ph), Math.cos(ph), Math.sin(th) * Math.sin(ph)];
      pos.push(n[0] * radius, cy + n[1] * radius, n[2] * radius);
      nor.push(...n);
      uv.push(u, v);
    }
  }
  for (let y = 0; y < segH; y++) for (let x = 0; x < segW; x++) {
    const a = y * (segW + 1) + x, b = a + segW + 1;
    idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  return { pos, nor, uv, idx };
}

function box(w, h, d, cy) {
  const pos = [], nor = [], uv = [], idx = [];
  const faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [0, 0, -1], [1, 0, 0]], [[0, 0, 1], [0, 1, 0], [-1, 0, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]];
  const half = [w / 2, h / 2, d / 2];
  for (const [n, up, right] of faces) {
    const base = pos.length / 3;
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      pos.push(...[0, 1, 2].map((i) => (n[i] + up[i] * t + right[i] * s) * half[i] + (i === 1 ? cy : 0)));
      nor.push(...n);
      uv.push((s + 1) / 2, (t + 1) / 2);
    }
    idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  return { pos, nor, uv, idx };
}

// Mulberry32: a seeded PRNG so the texture, and with it the committed fixture, is reproducible.
function rng(seed) {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

async function texture(size, noisy) {
  const rand = rng(42);
  const rgba = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4, check = ((x >> 7) + (y >> 7)) & 1;
    const noise = noisy ? (rand() - 0.5) * 24 : 0;
    rgba[i] = Math.max(0, Math.min(255, 70 + 150 * (x / size) + (check ? 30 : 0) + noise));
    rgba[i + 1] = Math.max(0, Math.min(255, 90 + 120 * (y / size) + noise));
    rgba[i + 2] = Math.max(0, Math.min(255, 200 - 120 * (x / size) + (check ? 0 : 25) + noise));
    rgba[i + 3] = 255;
  }
  return sharp(rgba, { raw: { width: size, height: size, channels: 4 } }).png().toBuffer();
}

// `noisy: false` gives a flat texture that compresses to a few KB, for tests that need an over-cap GLB under the byte cap.
export async function buildFixtureGlb({ textureSize = 2048, sphereSegments = [80, 40], noisy = true } = {}) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const tex = doc.createTexture('checker').setImage(new Uint8Array(await texture(textureSize, noisy))).setMimeType('image/png');
  const mat = doc.createMaterial('fixture').setBaseColorTexture(tex).setRoughnessFactor(0.8).setMetallicFactor(0);
  const prims = [box(0.6, 0.2, 0.6, 0.1), sphere(0.3, 0.5, ...sphereSegments)].map((g) => doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(g.pos)).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(g.nor)).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(g.uv)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(g.idx)).setBuffer(buffer))
    .setMaterial(mat));
  const mesh = doc.createMesh('fixture');
  prims.forEach((p) => mesh.addPrimitive(p));
  doc.createScene('s').addChild(doc.createNode('fixture').setMesh(mesh));
  return Buffer.from(await (await makeIO()).writeBinary(doc));
}

export const FIXTURE_META = {
  prompt: 'Synthetic fixture for the iso tooling (a textured sphere on a plinth). Not a Meshy asset.',
  negativePrompt: null,
  preview: { model: 'fixture', targetPolycount: 3000, taskId: 'fixture-preview', credits: 0 },
  refine: { model: 'fixture', taskId: 'fixture-refine', credits: 0 },
  seed: null,
  attempts: 1,
};
