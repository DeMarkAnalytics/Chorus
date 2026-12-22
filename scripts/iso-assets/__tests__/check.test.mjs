import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkProps } from '../check.mjs';
import { getBounds } from '@gltf-transform/core';
import { EXTMeshGPUInstancing } from '@gltf-transform/extensions';
import { capProblems, glbStats, makeIO, readJson, validateManifest } from '../lib.mjs';
import { buildFixtureGlb } from '../make-fixture.mjs';
import { copyFixture, editJson, flipByte } from './helpers.mjs';

const run = (d) => checkProps({ assetsDir: d.assetsDir, spritesDir: d.spritesDir, rebake: false });
const sprite = (d) => join(d.spritesDir, 'fixture-orb', '0@1x.png');

describe('iso:check on the committed props (static checks)', () => {
  it('passes', async () => {
    const r = await checkProps({ rebake: false });
    expect(r.errors).toEqual([]);
    expect(r.totals.assets).toBeGreaterThan(0);
  }, 60_000);
});

describe('iso:check on the committed fixture (static checks)', () => {
  it('passes untouched', async () => {
    const r = await run(copyFixture());
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('fails an oversized GLB', async () => {
    const d = copyFixture();
    appendFileSync(join(d.assetsDir, 'fixture-orb.glb'), Buffer.alloc(900_000));
    const r = await run(d);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/GLB is \d+ B, must be under 1000000/);
  });

  it('fails a missing manifest field', async () => {
    const d = copyFixture();
    editJson(join(d.assetsDir, 'manifest.json'), (m) => { delete m.assets['fixture-orb'].footprint; });
    const r = await run(d);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/fixture-orb\.footprint/);
  });

  it('fails a mountHeightM that is not a positive number', async () => {
    for (const bad of [0, -1, '1.8', null]) {
      const d = copyFixture();
      editJson(join(d.assetsDir, 'manifest.json'), (m) => { m.assets['fixture-orb'].mountHeightM = bad; });
      expect((await run(d)).errors.join('\n'), String(bad)).toMatch(/fixture-orb\.mountHeightM/);
    }
  });

  it('fails a GLB that is not the size its sizing records', async () => {
    const d = copyFixture();
    const glb = await (await makeIO()).read(join(d.assetsDir, 'fixture-orb.glb'));
    const { min, max } = getBounds(glb.getRoot().listScenes()[0]);
    const finalM = max.map((v, i) => +(v - min[i]).toFixed(3));
    const set = (size) => editJson(join(d.assetsDir, 'manifest.json'), (m) => { const e = m.assets['fixture-orb']; e.sizing = { method: 'fit height', targetM: [1, 1, 1], scale: 1, finalM: size }; e.raw.sha256 = e.committed.sha256; });
    set(finalM);
    expect((await run(d)).errors).toEqual([]);
    set([finalM[0], finalM[1] + 0.01, finalM[2]]);
    expect((await run(d)).errors.join('\n')).toMatch(/fixture-orb: GLB measures .* sizing\.finalM says/);
  });

  it('fails a sized entry without a valid raw.sha256', () => {
    const m = readJson(join(copyFixture().assetsDir, 'manifest.json')), e = m.assets['fixture-orb'];
    e.sizing = { method: 'fit height', targetM: [1, 1, 1], scale: 1, finalM: [1, 1, 1] };
    for (const sha of [undefined, 'abc']) { e.raw.sha256 = sha; expect(validateManifest(m).join(), String(sha)).toMatch(/fixture-orb\.raw\.sha256/); }
    e.raw.sha256 = 'a'.repeat(64);
    expect(validateManifest(m)).toEqual([]);
    delete e.sizing;
    e.raw.sha256 = 'abc';
    expect(validateManifest(m).join()).toMatch(/fixture-orb\.raw\.sha256/);
  });

  it('fails sprites baked at another mount height', async () => {
    const d = copyFixture();
    editJson(join(d.assetsDir, 'manifest.json'), (m) => { m.assets['fixture-orb'].mountHeightM = 1.8; });
    expect((await run(d)).errors.join('\n')).toMatch(/baked at mountHeightM undefined, the manifest says 1\.8/);
  });

  it('fails credits that are not numbers', async () => {
    for (const [field, value] of [['discarded', [{ credits: 'n/a' }]], ['discarded', { credits: 5 }], ['discarded', [{ credits: -5 }]], ['retexture', { credits: '5' }]]) {
      const d = copyFixture();
      editJson(join(d.assetsDir, 'manifest.json'), (m) => { m.assets['fixture-orb'][field] = value; });
      expect((await run(d)).errors.join('\n'), JSON.stringify(value)).toMatch(new RegExp(`fixture-orb\\.${field}:`));
    }
  });

  it('fails a missing sprite', async () => {
    const d = copyFixture();
    rmSync(sprite(d));
    const r = await run(d);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/sprite fixture-orb\/0@1x\.png is missing/);
  });

  it('fails a changed sprite PNG byte', async () => {
    const d = copyFixture();
    flipByte(sprite(d));
    const r = await run(d);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/0@1x\.png bytes differ from sprites\.json/);
  });

  it('fails a bake made with a CHROME_PATH override', async () => {
    const d = copyFixture();
    editJson(join(d.spritesDir, 'sprites.json'), (s) => { s.bake.override = true; });
    const r = await run(d);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/CHROME_PATH override/);
  });
});

describe('iso:check, more faults', () => {
  it('fails the triangle and texture caps while the file is under the byte cap', async () => {
    const d = copyFixture();
    writeFileSync(join(d.assetsDir, 'fixture-orb.glb'), await buildFixtureGlb({ textureSize: 1100, noisy: false }));
    const r = await run(d);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/6412 triangles, cap 3000/);
    expect(r.errors.join('\n')).toMatch(/texture 1100px, cap 1024/);
  }, 60_000);

  it('does not parse a GLB that is already over the byte cap', async () => {
    const d = copyFixture();
    writeFileSync(join(d.assetsDir, 'fixture-orb.glb'), Buffer.alloc(1_100_000)); // not a GLB: a parse would add a "does not parse" error
    const r = await run(d);
    expect(r.errors.join('\n')).toMatch(/GLB is 1100000 B, must be under 1000000/);
    expect(r.errors.join('\n')).not.toMatch(/does not parse/);
  });

  it('refuses to byte-compare while CHROME_PATH is set', async () => {
    const d = copyFixture();
    const prev = process.env.CHROME_PATH;
    process.env.CHROME_PATH = '/nonexistent/chrome';
    try {
      const r = await checkProps({ assetsDir: d.assetsDir, spritesDir: d.spritesDir, rebake: true });
      expect(r.ok).toBe(false);
      expect(r.errors.join('\n')).toMatch(/CHROME_PATH is set/);
    } finally {
      if (prev === undefined) delete process.env.CHROME_PATH; else process.env.CHROME_PATH = prev;
    }
  });

  it('fails sprites baked from a different GLB, and a stale camera', async () => {
    const d = copyFixture();
    editJson(join(d.spritesDir, 'sprites.json'), (s) => { s.props['fixture-orb'].glb = '0'.repeat(64); s.camera.yaw = 0; });
    const r = await run(d);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/baked from a different GLB/);
    expect(r.errors.join('\n')).toMatch(/sprites\.json camera is/);
  });

  it('reports a null manifest entry instead of throwing', async () => {
    const d = copyFixture();
    editJson(join(d.assetsDir, 'manifest.json'), (m) => { m.assets['fixture-orb'] = null; });
    const r = await run(d);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/fixture-orb: not an object/);
  });

  it('reports a manifest that is not an object instead of throwing', async () => {
    const d = copyFixture();
    writeFileSync(join(d.assetsDir, 'manifest.json'), 'null');
    expect(await run(d)).toMatchObject({ ok: false, errors: ['manifest: not an object'] });
    const e = copyFixture();
    writeFileSync(join(e.spritesDir, 'sprites.json'), 'null');
    expect((await run(e)).errors.join('\n')).toMatch(/sprites\.json camera is undefined/);
  });

  it('fails a recorded byte count that does not match the PNG', async () => {
    const d = copyFixture();
    editJson(join(d.spritesDir, 'sprites.json'), (s) => { s.props['fixture-orb'].frames['0@1'].bytes += 1; });
    const r = await run(d);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/fixture-orb\/0@1x\.png is \d+ B, the file is \d+ B/);
  });

  it('never turns a bad manifest id into a path', async () => {
    const d = copyFixture();
    editJson(join(d.assetsDir, 'manifest.json'), (m) => { m.assets['../../etc/passwd'] = structuredClone(m.assets['fixture-orb']); });
    const r = await run(d);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/id must match/);
    expect(r.errors.join('\n')).not.toMatch(/passwd\.glb/);
  });
});

describe('glb stats and caps', () => {
  it('counts strips, fans and instanced meshes as drawn, and the byte cap at its boundary', async () => {
    const io = await makeIO();
    const doc = await io.readBinary(new Uint8Array(readFileSync(fileURLToPath(new URL('../__fixtures__/assets/fixture-orb.glb', import.meta.url)))));
    const lists = glbStats(doc).tris;
    expect(lists).toBe(2946);
    const mesh = doc.getRoot().listMeshes()[0];
    doc.getRoot().listScenes()[0].addChild(doc.createNode('again').setMesh(mesh));
    expect(glbStats(doc).tris).toBe(lists * 2);
    mesh.listPrimitives().forEach((p) => p.setMode(5));
    const strips = mesh.listPrimitives().reduce((n, p) => n + p.getIndices().getCount() - 2, 0);
    expect(glbStats(doc).tris).toBe(strips * 2);
    // EXT_mesh_gpu_instancing draws the mesh once per instance attribute row
    const inst = doc.createExtension(EXTMeshGPUInstancing).createInstancedMesh().setAttribute('TRANSLATION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(9)).setBuffer(doc.getRoot().listBuffers()[0]));
    doc.getRoot().listNodes().find((n) => n.getMesh() && n.getName() === 'fixture').setExtension('EXT_mesh_gpu_instancing', inst);
    expect(glbStats(doc).tris).toBe(strips * 3 + strips);
    expect(capProblems({ bytes: 999_999 })).toEqual([]);
    expect(capProblems({ bytes: 1_000_000 })).toHaveLength(1);
  });
});

describe('manifest validation', () => {
  it('rejects spend above the cap and below the recorded credits', () => {
    const m = readJson(fileURLToPath(new URL('../__fixtures__/assets/manifest.json', import.meta.url)));
    expect(validateManifest(m)).toEqual([]);
    expect(validateManifest({ ...m, creditsSpent: 601 }).join()).toMatch(/exceeds creditCap/);
    m.assets['fixture-orb'].refine.credits = 10;
    expect(validateManifest(m).join()).toMatch(/below the 10 credits recorded/);
  });

  it('rejects URLs and signed-URL parameters anywhere in an entry (NFR-4), and oversized frames', () => {
    const m = readJson(fileURLToPath(new URL('../__fixtures__/assets/manifest.json', import.meta.url)));
    m.assets['fixture-orb'].preview.model_urls = { glb: 'https://assets.example/x.glb?Signature=abc&Expires=1' };
    expect(validateManifest(m).join()).toMatch(/fixture-orb\.preview\.model_urls\.glb: looks like a URL/);
    delete m.assets['fixture-orb'].preview.model_urls;
    for (const auth of ['Bearer abc', 'msy_abc']) expect(validateManifest({ ...m, assets: { x: { ...m.assets['fixture-orb'], discarded: [{ credits: 0, auth }] } } }).join(), auth).toMatch(/x\.discarded\.0\.auth: looks like a URL/);
    const url = 'https://assets.example/x?Signature=abc';
    expect(validateManifest({ ...m, note: url }).join()).toMatch(/manifest\.note: looks like a URL/);
    expect(validateManifest({ ...m, assets: { x: { ...m.assets['fixture-orb'], discarded: [{ credits: 0, [url]: 1 }] } } }).join()).toMatch(/x\.discarded\.0 key: looks like a URL/);
    m.assets['fixture-orb'].frame = { w: 5000, h: 5000, anchorY: 10 };
    expect(validateManifest(m).join()).toMatch(/fixture-orb\.frame/);
  });
});
