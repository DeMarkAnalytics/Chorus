import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document } from '@gltf-transform/core';
import { makeIO } from '../lib.mjs';

export const FIXTURE = fileURLToPath(new URL('../__fixtures__/', import.meta.url));

// A scratch copy of the committed fixture tree, so a test can break it freely.
export function copyFixture() {
  const root = mkdtempSync(join(tmpdir(), 'iso-fixture-'));
  cpSync(FIXTURE, root, { recursive: true });
  return { root, assetsDir: join(root, 'assets'), spritesDir: join(root, 'sprites') };
}

export const editJson = (path, fn) => { const j = JSON.parse(readFileSync(path, 'utf8')); fn(j); writeFileSync(path, JSON.stringify(j, null, 2)); };

// Flips one byte inside the file's compressed body; returns the new bytes.
export function flipByte(path) {
  const bytes = readFileSync(path);
  bytes[bytes.length - 20] ^= 0xff;
  writeFileSync(path, bytes);
  return bytes;
}

// A 0.6 m flat-grey cube standing on y = 0, for measuring light ratios per face.
export async function buildCubeGlb(albedo = 0.5) {
  const faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, -1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [0, 0, -1], [1, 0, 0]], [[0, 0, 1], [0, 1, 0], [-1, 0, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]];
  const pos = [], nor = [], idx = [];
  for (const [n, up, right] of faces) {
    const base = pos.length / 3;
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      pos.push(...[0, 1, 2].map((i) => (n[i] + up[i] * t + right[i] * s) * 0.3 + (i === 1 ? 0.3 : 0)));
      nor.push(...n);
    }
    idx.push(base, base + 2, base + 1, base, base + 3, base + 2); // counter-clockwise seen from outside
  }
  const doc = new Document();
  const buffer = doc.createBuffer();
  const acc = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const prim = doc.createPrimitive().setAttribute('POSITION', acc('VEC3', new Float32Array(pos))).setAttribute('NORMAL', acc('VEC3', new Float32Array(nor))).setIndices(acc('SCALAR', new Uint32Array(idx)))
    .setMaterial(doc.createMaterial('grey').setBaseColorFactor([albedo, albedo, albedo, 1]).setRoughnessFactor(1).setMetallicFactor(0));
  doc.createScene('s').addChild(doc.createNode('cube').setMesh(doc.createMesh('cube').addPrimitive(prim)));
  return Buffer.from(await (await makeIO()).writeBinary(doc));
}
