import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, getBounds } from '@gltf-transform/core';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { glbStats, makeIO, readJson, sha256, validateEntry, writeJson } from '../lib.mjs';
import { FIXTURE_META, box } from '../make-fixture.mjs';
import { editJson } from './helpers.mjs';
import { optimizeToManifest } from '../optimize.mjs';
import { prepareDoc } from '../prepare.mjs';

const RED = [248, 40, 45], DARK_RED = [124, 20, 22], CHARCOAL = [58, 50, 48], TEAL = [98, 174, 153];

// A 1 x 2 x 1 m tower with a thin 12-triangle "cable" lying on the floor out to x = -1.5, textured in four colour bands.
async function rawGlb() {
  const doc = new Document(), buf = doc.createBuffer();
  const px = Buffer.alloc(64 * 64 * 3);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) px.set([RED, DARK_RED, CHARCOAL, TEAL][y >> 4], (y * 64 + x) * 3);
  const png = await sharp(px, { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();
  const tower = box(1, 2, 1, 1), cable = box(0.9, 0.02, 0.02, 0.01);
  for (let i = 0; i < cable.pos.length; i += 3) cable.pos[i] -= 1.05;
  const n = tower.pos.length / 3;
  const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', acc('VEC3', new Float32Array([...tower.pos, ...cable.pos])))
    .setAttribute('NORMAL', acc('VEC3', new Float32Array([...tower.nor, ...cable.nor])))
    .setAttribute('TEXCOORD_0', acc('VEC2', new Float32Array([...tower.uv, ...cable.uv])))
    .setIndices(acc('SCALAR', new Uint32Array([...tower.idx, ...cable.idx.map((i) => i + n)])))
    .setMaterial(doc.createMaterial('m').setBaseColorTexture(doc.createTexture('t').setImage(new Uint8Array(png)).setMimeType('image/png')));
  doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
  return Buffer.from(await (await makeIO()).writeBinary(doc));
}
const load = async () => (await makeIO()).readBinary(new Uint8Array(await rawGlb()));
const size = (doc) => { const { min, max } = getBounds(doc.getRoot().listScenes()[0]); return { min, max, whd: max.map((v, i) => v - min[i]) }; };
const texel = async (doc, band) => {
  const { data, info } = await sharp(doc.getRoot().listTextures()[0].getImage()).raw().toBuffer({ resolveWithObject: true });
  const i = (band * 16 + 8) * info.width * info.channels;
  return [...data.subarray(i, i + 3)];
};

// Raw bounds are 2 x 2 x 1 m (x from -1.5 to 0.5).
const HALF = { method: 'fit height', targetM: [1, 1, 1], scale: 0.5, finalM: [1, 1, 0.5] };
const DROP = { op: 'dropComponent', match: { belowY: 0.05, reachesX: -0.4 }, tris: 12 };
// The same cable, selected by a box (m, after HALF sizing: the cable spans x -0.5 to -0.05 on the floor).
const DROP_BOX = { op: 'dropComponent', match: { min: [-0.51, -0.01, -0.02], max: [-0.04, 0.02, 0.02] }, tris: 12 };
const RECOLOUR = { op: 'recolour', match: { hue: [327, 33], minSaturation: 0.44, minValue: 0.31 }, to: '#D0705A', referenceValue: 248 / 255, maxShade: 1.15 };
const edit = (...steps) => ({ credits: 0, what: 'w', why: 'y', steps });

describe('prepareDoc sizing', () => {
  it('scales to the recorded size, on the floor and centred', async () => {
    const doc = await load();
    await prepareDoc(doc, { sizing: HALF });
    const { min, max, whd } = size(doc);
    expect(whd.map((v) => +v.toFixed(4))).toEqual([1, 1, 0.5]);
    expect(min[1]).toBeCloseTo(0);
    expect(min[0] + max[0]).toBeCloseTo(0);
  });

  it('lays a flat item down and sets its thickness separately', async () => {
    const doc = await load();
    await prepareDoc(doc, { sizing: { method: 'uniform fit inside [w, h, d]; height set to spec', targetM: [2, 0.02, 2], rotateXDeg: -90, scale: 1, finalM: [2, 0.02, 2] } });
    expect(size(doc).whd.map((v) => +v.toFixed(4))).toEqual([2, 0.02, 2]);
  });

  it('fits the whole model inside the target when the axes need different scales', async () => {
    const doc = await load();
    expect(await prepareDoc(doc, { sizing: { method: 'uniform fit inside [w, h, d]', targetM: [2, 1, 4] } })).toMatchObject({ scale: 0.5, finalM: [1, 1, 0.5] });
  });

  // The cable lies on the floor, reaching out along -x from the tower.
  it.each([['rotateYDeg', 90, 2, 1], ['rotateYDeg', -90, 2, -1], ['rotateXDeg', 180, 1, 1]])('turns the right way for %s %d', async (key, deg, axis, side) => {
    const doc = await load();
    await prepareDoc(doc, { sizing: { method: 'fit height', targetM: [1, 2, 1], [key]: deg } });
    const P = doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION'), { min, max } = size(doc);
    const cable = P.getElement(P.getCount() - 1, []);
    expect(Math.sign(cable[axis] - (min[axis] + max[axis]) / 2)).toBe(side);
  });

  it('tips a model forward or back by the sign of rotateXDeg', async () => {
    for (const [deg, side] of [[90, 1], [-90, -1]]) {
      const doc = await load();
      const N = doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('NORMAL');
      const up = Array.from({ length: N.getCount() }, (_, i) => i).find((i) => N.getElement(i, [])[1] > 0.9);
      await prepareDoc(doc, { sizing: { method: 'fit height', targetM: [1, 1, 1], rotateXDeg: deg } });
      expect(Math.sign(Math.round(doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('NORMAL').getElement(up, [])[2])), String(deg)).toBe(side);
    }
  });

  it('turns the model about y', async () => {
    const doc = await load();
    await prepareDoc(doc, { sizing: { method: 'fit height', targetM: [1, 2, 1], rotateYDeg: 90 } });
    expect(size(doc).whd.map((v) => +v.toFixed(4))).toEqual([1, 2, 2]);
  });

  it('measures scale and finalM for a new asset that records neither', async () => {
    const { scale, finalM, ...rest } = HALF;
    expect(await prepareDoc(await load(), { sizing: rest })).toEqual({ ...rest, scale, finalM });
  });

  it('refuses a GLB that is not the recorded one, an unknown method and a missing record', async () => {
    await expect(prepareDoc(await load(), { sizing: { ...HALF, scale: 0.7 } })).rejects.toThrow(/recorded raw GLB/);
    await expect(prepareDoc(await load(), { sizing: { ...HALF, finalM: [1, 1, 0.9] } })).rejects.toThrow(/prepared size/);
    await expect(prepareDoc(await load(), { sizing: { ...HALF, method: 'by eye' } })).rejects.toThrow(/unknown sizing.method/);
    await expect(prepareDoc(await load(), {})).rejects.toThrow(/no "sizing"/);
  });
});

describe('prepareDoc local edits', () => {
  it('recolours matching texels, keeps their shading and leaves the rest', async () => {
    const doc = await load();
    await prepareDoc(doc, { sizing: HALF, localEdit: edit(RECOLOUR) });
    expect(await texel(doc, 0)).toEqual([208, 112, 90]);
    expect(await texel(doc, 1)).toEqual([104, 56, 45]);
    expect(await texel(doc, 2)).toEqual(CHARCOAL);
    expect(await texel(doc, 3)).toEqual(TEAL);
  });

  it('recolour leaves texels below minValue or minSaturation and caps the shade at maxShade', async () => {
    const run = async (match, more) => { const doc = await load(); await prepareDoc(doc, { sizing: HALF, localEdit: edit({ ...RECOLOUR, match: { ...RECOLOUR.match, ...match }, ...more }) }); return doc; };
    expect(await texel(await run({ minValue: 0.6 }), 1)).toEqual(DARK_RED);
    const wide = { hue: [0, 360], minValue: 0 };
    expect(await texel(await run({ ...wide, minSaturation: 0.5 }), 3)).toEqual(TEAL); // saturation 0.44
    expect(await texel(await run({ ...wide, minSaturation: 0.4 }), 3)).not.toEqual(TEAL);
    expect(await texel(await run({}, { referenceValue: 0.5, maxShade: 1 }), 0)).toEqual([208, 112, 90]);
  });

  it('repaints dark texels flat', async () => {
    const doc = await load();
    await prepareDoc(doc, { sizing: HALF, localEdit: edit({ op: 'repaint', match: { maxLuma: 60 }, to: '#62AE99' }) });
    expect(await texel(doc, 2)).toEqual(TEAL);
    expect(await texel(doc, 0)).toEqual(RED);
  });

  it('drops the matched component and recentres on what is left', async () => {
    const doc = await load();
    expect(glbStats(doc).tris).toBe(24);
    await prepareDoc(doc, { sizing: { ...HALF, finalM: [0.5, 1, 0.5] }, localEdit: edit(DROP) });
    expect(glbStats(doc).tris).toBe(12);
    const { min, max } = size(doc);
    expect([min[0], max[0]].map((v) => +v.toFixed(4))).toEqual([-0.25, 0.25]);
  });

  it('drops the components lying wholly inside a box, and only the recorded number of them', async () => {
    const doc = await load();
    await prepareDoc(doc, { sizing: { ...HALF, finalM: [0.5, 1, 0.5] }, localEdit: edit(DROP_BOX) });
    expect(glbStats(doc).tris).toBe(12);
    const { min, max } = size(doc);
    expect([min[0], max[0], max[1]].map((v) => +v.toFixed(4))).toEqual([-0.25, 0.25, 1]);
    const run = async (step) => prepareDoc(await load(), { sizing: HALF, localEdit: edit(step) });
    await expect(run({ ...DROP_BOX, components: 2 })).rejects.toThrow(/expected 2 component\(s\) with 12 triangles in total, matched \[12\]/);
    await expect(run({ ...DROP_BOX, match: { ...DROP_BOX.match, min: [-0.4, -0.01, -0.02] } })).rejects.toThrow(/no component matched/); // the box cuts through the cable
    await expect(run({ ...DROP_BOX, match: { ...DROP_BOX.match, max: [-0.2, 0.02, 0.02] } })).rejects.toThrow(/no component matched/);
  });

  it('refuses a drop that matches no component, even when the step records none', async () => {
    const empty = { op: 'dropComponent', match: { min: [2, 2, 2], max: [3, 3, 3] }, tris: 12 };
    await expect(prepareDoc(await load(), { sizing: HALF, localEdit: edit(empty) })).rejects.toThrow(/dropComponent: no component matched/);
    await expect(prepareDoc(await load(), { sizing: HALF, localEdit: edit({ ...empty, components: 0, tris: 0 }) })).rejects.toThrow(/dropComponent: .*malformed tris, components/);
  });

  it('drops a component after a step that left the mesh unindexed', async () => {
    const doc = await load();
    const borrow = { op: 'borrowTexel', match: { min: [-1, -0.01, -1], max: [1, 0.02, 1] }, uv: [0.25, 0.75], faces: 14 };
    await prepareDoc(doc, { sizing: { ...HALF, finalM: [0.5, 1, 0.5] }, localEdit: edit(borrow, DROP) });
    expect(glbStats(doc).tris).toBe(12);
  });

  it('keeps a recolour or repaint inside its UV rectangle', async () => {
    // The red band is the image's top quarter (v 0 to 0.25); the rectangle takes its left half only.
    const uv = { min: [0, 0], max: [0.5, 0.25] };
    const at = async (doc, x, y) => { const { data, info } = await sharp(doc.getRoot().listTextures()[0].getImage()).raw().toBuffer({ resolveWithObject: true }); return [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)]; };
    const recoloured = await load();
    await prepareDoc(recoloured, { sizing: HALF, localEdit: edit({ ...RECOLOUR, match: { ...RECOLOUR.match, uv } }) });
    expect(await at(recoloured, 31, 8)).toEqual([208, 112, 90]);
    expect(await at(recoloured, 32, 8)).toEqual(RED);
    expect(await at(recoloured, 8, 24)).toEqual(DARK_RED); // in the hue range, below the rectangle
    const repainted = await load();
    await prepareDoc(repainted, { sizing: HALF, localEdit: edit({ op: 'repaint', match: { maxLuma: 256, uv }, to: '#62AE99' }) });
    expect(await at(repainted, 31, 15)).toEqual(TEAL);
    expect(await at(repainted, 32, 15)).toEqual(RED);
    expect(await at(repainted, 31, 16)).toEqual(DARK_RED);
    const miss = { ...RECOLOUR, match: { ...RECOLOUR.match, uv: { min: [0, 0.5], max: [1, 1] } } }; // only charcoal and teal there
    await expect(prepareDoc(await load(), { sizing: HALF, localEdit: edit(miss) })).rejects.toThrow(/recolour: no texel matched/);
  });

  it('points one box of faces at a single texel', async () => {
    const doc = await load();
    const step = { op: 'borrowTexel', match: { min: [-1, -0.01, -1], max: [1, 0.02, 1] }, uv: [0.25, 0.75] };
    await prepareDoc(doc, { sizing: HALF, localEdit: edit({ ...step, faces: 14 }) }); // the cable plus the tower's bottom
    const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0], uv = prim.getAttribute('TEXCOORD_0'), P = prim.getAttribute('POSITION');
    for (let i = 0; i < uv.getCount(); i += 3) {
      const inBox = [0, 1, 2].every((k) => P.getElement(i + k, [])[1] < 0.02);
      if (inBox) for (const k of [0, 1, 2]) expect(uv.getElement(i + k, [])).toEqual([0.25, 0.75]);
    }
    await expect(prepareDoc(await load(), { sizing: HALF, localEdit: edit({ ...step, faces: 3 }) })).rejects.toThrow(/expected 3 faces in the box, matched 14/);
  });

  it('realigns inverted and zero normals and leaves good ones', async () => {
    const doc = await load();
    const normal = () => doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('NORMAL');
    normal().setElement(0, [-1, 0, 0]).setElement(1, [0, 0, 0]);
    const tilted = [0.8, 0.6, 0];
    normal().setElement(2, tilted);
    await prepareDoc(doc, { sizing: HALF, localEdit: edit({ op: 'alignNormals' }) });
    const seen = Array.from({ length: 6 }, (_, i) => normal().getElement(i, []).map((v) => +v.toFixed(3)));
    expect(seen).toContainEqual(tilted);
    expect(seen.filter((n) => n.join() !== tilted.join())).toEqual(Array(4).fill([1, 0, 0]));
    await expect(prepareDoc(await load(), { sizing: HALF, localEdit: edit({ op: 'alignNormals' }) })).rejects.toThrow(/no normal needed/);
  });

  it('closes a gap with a quad of two triangles that takes one texel', async () => {
    const quad = { op: 'addQuad', corners: [[0.2, 0.1, 0.1], [0.2, 0.1, -0.1], [0.2, 0.3, -0.1], [0.2, 0.3, 0.1]], uv: [0.25, 0.75] };
    const borrow = { op: 'borrowTexel', match: { min: [-1, -0.01, -1], max: [1, 0.02, 1] }, uv: [0.25, 0.75], faces: 14 }; // leaves the mesh unindexed
    for (const steps of [[quad], [borrow, quad]]) {
      const doc = await load();
      await prepareDoc(doc, { sizing: HALF, localEdit: edit(...steps) });
      expect(glbStats(doc).tris).toBe(26);
      const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0], n = prim.getAttribute('POSITION').getCount();
      const last = (semantic) => Array.from({ length: 6 }, (_, i) => prim.getAttribute(semantic).getElement(n - 6 + i, []).map((v) => +v.toFixed(4)));
      expect(last('POSITION')).toEqual([0, 1, 2, 0, 2, 3].map((i) => quad.corners[i]));
      expect(last('NORMAL')).toEqual(Array(6).fill([1, 0, 0]));
      expect(last('TEXCOORD_0')).toEqual(Array(6).fill(quad.uv));
      if (prim.getIndices()) expect([...prim.getIndices().getArray().slice(-6)]).toEqual([0, 1, 2, 3, 4, 5].map((i) => n - 6 + i));
    }
    const run = async (step) => prepareDoc(await load(), { sizing: HALF, localEdit: edit({ ...quad, ...step }) });
    await expect(run({ corners: quad.corners.map(([, y, z]) => [0.6, y, z]) })).rejects.toThrow(/four corners inside the model bounds/);
    await expect(run({ corners: quad.corners.slice(1) })).rejects.toThrow(/addQuad: .*malformed corners/);
    await expect(run({ corners: [quad.corners[0], quad.corners[0], quad.corners[0], quad.corners[3]] })).rejects.toThrow(/addQuad: .*malformed corners/);
    await expect(run({ uv: [0.25, 1.5] })).rejects.toThrow(/addQuad: .*malformed uv/);
  });

  it('fails when a step matches nothing or the wrong thing', async () => {
    const run = async (step) => prepareDoc(await load(), { sizing: HALF, localEdit: edit(step) });
    await expect(run({ ...RECOLOUR, match: { ...RECOLOUR.match, hue: [200, 220] } })).rejects.toThrow(/no texel matched/);
    for (const match of [{ belowY: 0.001, reachesX: -0.4 }, { belowY: 0.05, reachesX: -0.6 }]) await expect(run({ ...DROP, match })).rejects.toThrow(/no component matched/);
    await expect(run({ ...DROP, tris: 11 })).rejects.toThrow(/expected 1 component\(s\) with 11 triangles in total, matched \[12\]/);
    await expect(run({ op: 'constructor' })).rejects.toThrow(/unknown localEdit op/);
  });
});

describe('iso:optimize --prepare', () => {
  let dir, input;
  beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), 'iso-prepare-')); input = join(dir, 'raw.glb'); writeFileSync(input, await rawGlb()); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('repeats the edits from the manifest alone, byte for byte, and keeps the whole record', async () => {
    const metaPath = join(dir, 'meta.json');
    const extra = { sizing: { ...HALF, finalM: [0.5, 1, 0.5] }, localEdit: edit(DROP, RECOLOUR), promptSource: 'p', discarded: [{ attempt: 1, credits: 5, why: 'torn' }] };
    writeJson(metaPath, { ...FIXTURE_META, preview: { ...FIXTURE_META.preview, topology: 'triangle' }, ...extra });
    const first = await optimizeToManifest({ input, id: 'lamp', footprint: '1x1', metaPath, prepare: true, assetsDir: dir });
    expect(first.entry.raw).toMatchObject({ tris: 24, sha256: sha256(readFileSync(input)) });
    expect(first.entry.committed.tris).toBe(12);
    const glb = readFileSync(join(dir, 'lamp.glb'));

    await optimizeToManifest({ input, id: 'lamp', prepare: true, assetsDir: dir });
    expect(readFileSync(join(dir, 'lamp.glb')).equals(glb)).toBe(true);
    const again = readJson(join(dir, 'manifest.json')).assets.lamp;
    expect(again).toEqual(JSON.parse(JSON.stringify(first.entry)));
    expect(again).toMatchObject({ ...extra, preview: { topology: 'triangle' } });

    await expect(optimizeToManifest({ input, id: 'lamp', assetsDir: dir })).rejects.toThrow(/--prepare/);
  });

  describe('on an entry with only a sizing', () => {
    const task = (taskId) => ({ ...FIXTURE_META.refine, taskId, credits: 10 });
    const optimize = async (meta, opts) => {
      const metaPath = join(dir, 'meta.json');
      if (meta) writeJson(metaPath, { ...FIXTURE_META, ...meta });
      return (await optimizeToManifest({ input, id: 'lamp', metaPath: meta && metaPath, prepare: true, assetsDir: dir, ...opts })).entry;
    };
    const spent = () => readJson(join(dir, 'manifest.json')).creditsSpent;
    beforeEach(() => optimize({ sizing: { method: HALF.method, targetM: HALF.targetM }, refine: task('one'), meshyGlbBytes: 9 }, { footprint: '1x1' }));

    it('records the measured size, and refuses to optimize without --prepare', async () => {
      expect(readJson(join(dir, 'manifest.json')).assets.lamp.sizing).toEqual(HALF);
      await expect(optimize(undefined, { prepare: false })).rejects.toThrow(/has a sizing in its record/);
    });

    it('refuses a different raw GLB of the same task, and takes one of a new task', async () => {
      const io = await makeIO(), doc = await load();
      doc.getRoot().listMaterials()[0].setRoughnessFactor(0.5);
      writeFileSync(input, await io.writeBinary(doc));
      await expect(optimize()).rejects.toThrow(/not the recorded raw GLB of task one/);
      await expect(optimize({ refine: task('one') })).rejects.toThrow(/not the recorded raw GLB of task one/);
      await expect(optimize({ refine: task('two') })).rejects.toThrow(/must also give meshyGlbBytes/);
      const two = { refine: task('two'), meshyGlbBytes: null };
      await expect(optimize(two)).rejects.toThrow(/pass --credits-spent/);
      expect((await optimize(two, { creditsSpent: 20 })).raw.sha256).toBe(sha256(readFileSync(input)));
    });

    it('refuses a new task with the old raw GLB', async () => {
      await expect(optimize({ refine: task('two'), meshyGlbBytes: null }, { creditsSpent: 20 })).rejects.toThrow(/still the old task's raw GLB/);
    });

    it('lists every field of the old model that a new task must give or clear', async () => {
      const edits = { localEdit: edit(RECOLOUR), retexture: { credits: 0 }, variantChange: 'v', promptSource: 'p', negativePrompt: 'n', seed: 7 };
      const turned = { method: HALF.method, targetM: HALF.targetM, rotateYDeg: 90 };
      await optimize({ refine: task('one'), ...edits, sizing: turned });
      const io = await makeIO(), doc = await load();
      doc.getRoot().listMaterials()[0].setRoughnessFactor(0.5);
      writeFileSync(input, await io.writeBinary(doc));
      const { prompt, attempts, negativePrompt, seed, ...bare } = FIXTURE_META;
      const run = (meta) => { const metaPath = join(dir, 'meta.json'); writeJson(metaPath, { ...bare, ...meta }); return optimizeToManifest({ input, id: 'lamp', metaPath, prepare: true, creditsSpent: 20, assetsDir: dir }); };
      await expect(run({ refine: task('two') })).rejects.toThrow(/must also give localEdit, retexture, meshyGlbBytes, variantChange \(/);
      const next = { preview: { ...FIXTURE_META.preview, taskId: 'new' }, refine: task('two') };
      await expect(run(next)).rejects.toThrow(/must also give localEdit, retexture, meshyGlbBytes, variantChange, prompt, negativePrompt, promptSource, seed, attempts, sizing \(/);
      const { entry } = await run({ ...next, prompt, attempts, negativePrompt, seed, promptSource: null, localEdit: null, retexture: null, meshyGlbBytes: null, variantChange: null, sizing: { method: HALF.method, targetM: HALF.targetM } });
      for (const k of [...Object.keys(edits), 'meshyGlbBytes']) expect(entry[k] ?? null, k).toBeNull();
      expect(entry.sizing).toEqual(HALF);
    });

    it.each([[{}, /give meshyGlbBytes, prompt, attempts \(/], [{ why: 'y' }, /attempts, sizing \(/], [{ rotateXDeg: 180 }, /attempts, sizing \(/]])('asks a new preview task for a sizing only when the old one has %j', async (extra, asked) => {
      await optimize({ refine: task('one'), sizing: { method: HALF.method, targetM: HALF.targetM, ...extra } });
      const metaPath = join(dir, 'meta.json');
      writeJson(metaPath, { ...FIXTURE_META, prompt: undefined, attempts: undefined, negativePrompt: undefined, seed: undefined, preview: { ...FIXTURE_META.preview, taskId: 'new' }, refine: task('one') });
      const run = () => optimizeToManifest({ input, id: 'lamp', metaPath, prepare: true, creditsSpent: 20, assetsDir: dir });
      await expect(run()).rejects.toThrow(/still the old task's raw GLB/);
      editJson(join(dir, 'manifest.json'), (m) => { delete m.assets.lamp.raw.sha256; });
      await expect(run()).rejects.toThrow(asked);
    });

    it('measures a new task\'s model again instead of holding it to the old scale', async () => {
      const io = await makeIO(), doc = await load();
      const P = doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION');
      for (let i = 0; i < P.getCount(); i++) P.setElement(i, P.getElement(i, []).map((v) => v * 2));
      writeFileSync(input, await io.writeBinary(doc));
      expect((await optimize({ refine: task('two'), meshyGlbBytes: null }, { creditsSpent: 20 })).sizing).toEqual({ ...HALF, scale: 0.25 });
    });

    it('adds re-texture and discarded credits to creditsSpent once, and clears a field set to null', async () => {
      expect(spent()).toBe(10);
      await optimize(undefined, { creditsSpent: 60 }); // 50 spent outside the entries
      const more = { refine: task('one'), retexture: { credits: 10 }, discarded: [{ attempt: 1, credits: 5 }], meshyGlbBytes: null };
      const entry = await optimize(more);
      expect(spent()).toBe(75);
      expect(entry).not.toHaveProperty('meshyGlbBytes');
      await optimize(more);
      expect(spent()).toBe(75);
    });
  });

  it('rejects a localEdit that only describes the edit in words', () => {
    const bad = (localEdit) => validateEntry('x', { ...FIXTURE_META, sizing: HALF, localEdit }).filter((e) => e.startsWith('x.localEdit'));
    expect(bad({ credits: 0, what: 'w', why: 'y' })).toHaveLength(1);
    expect(bad(edit())).toHaveLength(1);
    expect(bad(edit(DROP))).toEqual([]);
    expect(bad(edit({ ...DROP, op: 'dropComponnt' }))).toEqual(['x.localEdit.steps: unknown op "dropComponnt"']);
  });

  it('rejects a step with a missing, misspelt or malformed field', () => {
    const bad = (step, extra) => validateEntry('x', { ...FIXTURE_META, sizing: HALF, localEdit: edit(step), ...extra }).filter((e) => /^x\.(localEdit|sizing)/.test(e)).map((e) => e.split(':')[0].replace('x.localEdit.steps[0].', ''));
    const BORROW = { op: 'borrowTexel', match: { min: [0, 0, 0], max: [1, 1, 1] }, uv: [0.5, 0.5], faces: 3 };
    const QUAD = { op: 'addQuad', corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], uv: [0.5, 0.5] };
    for (const good of [RECOLOUR, DROP, DROP_BOX, BORROW, QUAD, { op: 'alignNormals' }, { op: 'repaint', match: { maxLuma: 9, uv: { min: [0, 0], max: [1, 1] } }, to: '#62AE99' }]) expect(bad(good), good.op).toEqual([]);
    expect(bad({ ...RECOLOUR, maxShade: undefined })).toEqual(['maxShade']);
    expect(bad({ ...RECOLOUR, to: 'red' })).toEqual(['to']);
    const { minValue, ...match } = RECOLOUR.match;
    expect(bad({ ...RECOLOUR, match: { ...match, minvalue: minValue } })).toEqual(['match.minvalue', 'match.minValue']);
    expect(bad({ ...RECOLOUR, match: { ...RECOLOUR.match, uv: { min: [0, 0] } } })).toEqual(['match.uv']);
    expect(bad({ ...BORROW, faces: 0 })).toEqual(['faces']);
    expect(bad({ ...DROP_BOX, match: { min: [0, 0, 0] } })).toEqual(['match']);
    expect(bad({ ...QUAD, corners: QUAD.corners.slice(1), UV: [0, 0] })).toEqual(['UV', 'corners']);
    expect(bad({ ...QUAD, corners: [[0, 0], ...QUAD.corners.slice(1)], uv: undefined })).toEqual(['corners', 'uv']);
    const [a, b, c, d] = QUAD.corners;
    for (const [why, corners] of Object.entries({ 'no first triangle': [a, a, c, d], 'no second triangle': [a, b, c, c], bent: [a, b, c, [0, 1, 0.5]], crossed: [a, b, d, c], 'null corner': [a, null, c, d] })) expect(bad({ ...QUAD, corners }), why).toEqual(['corners']);
    expect(bad({ ...QUAD, uv: ['0.5', '0.5'] })).toEqual(['uv']);
    expect(bad({ ...QUAD, uv: [0.5, 1.5] })).toEqual(['uv']);
    expect(bad(DROP, { sizing: undefined })).toEqual(['x.sizing']);
  });

  it('rejects a sizing that --prepare could not repeat', () => {
    const bad = (sizing) => validateEntry('x', { ...FIXTURE_META, sizing }).filter((e) => e.startsWith('x.sizing')).map((e) => e.split(':')[0]);
    expect(bad(HALF)).toEqual([]);
    expect(bad({ ...HALF, method: 'by eye' })).toEqual(['x.sizing.method']);
    expect(bad({ ...HALF, scale: undefined, finalM: [1, 1] })).toEqual(['x.sizing.finalM', 'x.sizing.scale']);
    expect(bad({ ...HALF, rotateYdeg: 90, rotateXDeg: '90' })).toEqual(['x.sizing.rotateXDeg', 'x.sizing.rotateYdeg']);
    expect(bad(null)).toHaveLength(4);
  });
});
