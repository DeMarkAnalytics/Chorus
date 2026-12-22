import { Document } from '@gltf-transform/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { glbStats, makeIO } from '../lib.mjs';
import { liftGrey, optimizeCharacterGlb } from '../optimize-character.mjs';

// A tiny skinned, animated character stand-in: a fan of triangles bound to two joints, a rotation clip
// on the child joint, and a patterned 2048 px base-colour texture for the resize to act on.
async function buildSkinnedGlb({ textureSize = 2048 } = {}) {
  const doc = new Document();
  const buf = doc.createBuffer();
  const n = 400;
  const pos = new Float32Array(n * 9), uv = new Float32Array(n * 6), joints = new Uint16Array(n * 12), weights = new Float32Array(n * 12);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, b = ((i + 1) / n) * Math.PI * 2;
    pos.set([0, 0, 0, Math.cos(a), Math.sin(a) + 1, 0, Math.cos(b), Math.sin(b) + 1, 0], i * 9);
    uv.set([0.5, 0.5, (Math.cos(a) + 1) / 2, (Math.sin(a) + 1) / 2, (Math.cos(b) + 1) / 2, (Math.sin(b) + 1) / 2], i * 6);
    for (let v = 0; v < 3; v++) { joints.set([0, 1, 0, 0], (i * 3 + v) * 4); weights.set([0.5, 0.5, 0, 0], (i * 3 + v) * 4); }
  }
  const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  const noise = Buffer.alloc(textureSize * textureSize * 3);
  for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
  // Meshy ships its base colour as a 2K JPEG, so the fixture does too.
  const jpeg = await sharp(noise, { raw: { width: textureSize, height: textureSize, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  const tex = doc.createTexture('base').setImage(new Uint8Array(jpeg)).setMimeType('image/jpeg');
  const mat = doc.createMaterial('cloth').setBaseColorTexture(tex);
  const prim = doc.createPrimitive().setMaterial(mat)
    .setAttribute('POSITION', acc('VEC3', pos)).setAttribute('TEXCOORD_0', acc('VEC2', uv))
    .setAttribute('JOINTS_0', acc('VEC4', joints)).setAttribute('WEIGHTS_0', acc('VEC4', weights));
  const hips = doc.createNode('Hips'), spine = doc.createNode('Spine').setTranslation([0, 1, 0]);
  hips.addChild(spine);
  const ibm = new Float32Array(32);
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0);
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1], 16);
  const skin = doc.createSkin('rig').addJoint(hips).addJoint(spine).setSkeleton(hips).setInverseBindMatrices(acc('MAT4', ibm));
  const body = doc.createNode('Body').setMesh(doc.createMesh('body').addPrimitive(prim)).setSkin(skin);
  doc.createScene().addChild(hips).addChild(body);
  const sampler = doc.createAnimationSampler().setInput(acc('SCALAR', new Float32Array([0, 1])))
    .setOutput(acc('VEC4', new Float32Array([0, 0, 0, 1, 0, 0, 0.3826834, 0.9238795])));
  doc.createAnimation('wave').addSampler(sampler)
    .addChannel(doc.createAnimationChannel().setTargetNode(spine).setTargetPath('rotation').setSampler(sampler));
  return Buffer.from(await (await makeIO()).writeBinary(doc));
}

describe('optimize-character', () => {
  it('shrinks the texture to 1024 px and keeps the mesh, skin and animation intact', async () => {
    const raw = await buildSkinnedGlb();
    const { glb, before, after, problems } = await optimizeCharacterGlb(raw);
    expect(problems).toEqual([]);
    expect(before.texture).toBe(2048);
    expect(after.texture).toBe(1024);
    expect(after.bytes).toBeLessThan(before.bytes);
    expect(after.bytes).toBeLessThan(1_000_000);
    expect(after.tris).toBe(before.tris);
    expect(after).toMatchObject({ skins: 1, joints: 2, animations: 1 });
    const doc = await (await makeIO()).readBinary(new Uint8Array(glb));
    expect(glbStats(doc).tris).toBe(400);
    const [prim] = doc.getRoot().listMeshes()[0].listPrimitives();
    expect(prim.getAttribute('JOINTS_0').getCount()).toBe(1200);
    expect(doc.getRoot().listAnimations()[0].listChannels()[0].getTargetNode().getName()).toBe('Spine');
  }, 60_000);

  it('lifts mid-grey clothing texels to the target mean and leaves skin and dark texels alone', async () => {
    // Three bands: clothing grey #808080, skin #F8B088, hair/shoes #111111.
    const w = 64, h = 48, px = Buffer.alloc(w * h * 3);
    const bands = [[128, 128, 128], [248, 176, 136], [17, 17, 17]];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set(bands[Math.floor(y / 16)], (y * w + x) * 3);
    const png = await sharp(px, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
    const r = await liftGrey(png, 217);
    expect(r.meanBefore).toBe(128);
    expect(r.meanAfter).toBeGreaterThanOrEqual(216);
    expect(r.meanAfter).toBeLessThanOrEqual(218);
    const { data } = await sharp(Buffer.from(r.image)).raw().toBuffer({ resolveWithObject: true });
    const at = (y) => [...data.subarray((y * w + 5) * 3, (y * w + 5) * 3 + 3)];
    expect(at(8)).toEqual([217, 217, 217]);
    expect(at(24)).toEqual([248, 176, 136]);
    expect(at(40)).toEqual([17, 17, 17]);
  });

  it('applies --lift-grey to the GLB base colour and reports the means', async () => {
    const { lift, problems } = await optimizeCharacterGlb(await buildSkinnedGlb({ textureSize: 256 }), { liftGreyTo: 217 });
    expect(problems).toEqual([]);
    expect(lift).toMatchObject({ target: 217 });
    await expect(optimizeCharacterGlb(await buildSkinnedGlb({ textureSize: 64 }), { liftGreyTo: 400 })).rejects.toThrow(/1-255/);
  }, 60_000);
});
