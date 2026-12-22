import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { Vector3 } from 'three';
import { bakeProps } from '../bake.mjs';
import { CAMERA, makeCamera } from '../camera.mjs';
import { checkProps } from '../check.mjs';
import { FIXTURE_META, buildFixtureGlb } from '../make-fixture.mjs';
import { frameOf, glbStats, makeIO, readJson, sha256 } from '../lib.mjs';
import { optimizeToManifest } from '../optimize.mjs';
import { buildCubeGlb, copyFixture, editJson, flipByte } from './helpers.mjs';

describe('iso:optimize', () => {
  it('shrinks an over-cap GLB to the caps and writes a schema-valid manifest entry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iso-opt-'));
    const raw = join(dir, 'raw.glb');
    writeFileSync(raw, await buildFixtureGlb());
    const meta = join(dir, 'meta.json');
    writeFileSync(meta, JSON.stringify(FIXTURE_META));
    const { entry } = await optimizeToManifest({ input: raw, id: 'orb', footprint: '2x1', metaPath: meta, assetsDir: join(dir, 'assets') });
    expect(entry.raw.tris).toBeGreaterThan(3000);
    expect(entry.raw.texture).toBe(2048);
    expect(entry.committed.tris).toBeLessThanOrEqual(3000);
    expect(entry.committed.texture).toBeLessThanOrEqual(1024);
    expect(entry.committed.bytes).toBeLessThan(1_000_000);
    expect(entry.footprint).toEqual({ w: 2, d: 1 });
    const glb = readFileSync(join(dir, 'assets', 'orb.glb'));
    expect(glbStats(await (await makeIO()).readBinary(new Uint8Array(glb)))).toMatchObject({ tris: entry.committed.tris, texture: entry.committed.texture });
  }, 60_000);

  it('raises creditsSpent to the recorded credits, strips non-allowlisted task fields and rejects a bad footprint', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iso-opt-'));
    writeFileSync(join(dir, 'raw.glb'), await buildFixtureGlb({ textureSize: 64 }));
    const meta = join(dir, 'meta.json');
    const task = { ...FIXTURE_META.preview, credits: 5, model_urls: { glb: 'https://assets.example/x.glb?Signature=abc' }, thumbnail_url: 'https://assets.example/t.png' };
    writeFileSync(meta, JSON.stringify({ ...FIXTURE_META, preview: task, refine: { ...FIXTURE_META.refine, credits: 10 } }));
    const assetsDir = join(dir, 'assets');
    await expect(optimizeToManifest({ input: join(dir, 'raw.glb'), id: 'orb', footprint: '1x1x3', metaPath: meta, assetsDir })).rejects.toThrow(/footprint must look like/);
    const { entry } = await optimizeToManifest({ input: join(dir, 'raw.glb'), id: 'orb', footprint: '1x1', metaPath: meta, assetsDir });
    expect(Object.keys(entry.preview).sort()).toEqual(['credits', 'model', 'targetPolycount', 'taskId']);
    expect(readJson(join(assetsDir, 'manifest.json')).creditsSpent).toBe(15);
  }, 60_000);

  it('keeps frame and mountHeightM when an asset is optimized again without --meta', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iso-opt-'));
    const input = join(dir, 'raw.glb'), metaPath = join(dir, 'meta.json'), assetsDir = join(dir, 'assets');
    writeFileSync(input, await buildFixtureGlb({ textureSize: 64, sphereSegments: [8, 4] }));
    const kept = { frame: { w: 256, h: 448, anchorY: 384 }, mountHeightM: 1.8 };
    writeFileSync(metaPath, JSON.stringify({ ...FIXTURE_META, ...kept }));
    await optimizeToManifest({ input, id: 'orb', footprint: '1x1', metaPath, assetsDir });
    expect((await optimizeToManifest({ input, id: 'orb', assetsDir })).entry).toMatchObject(kept);
  }, 60_000);

  it('refuses a new asset without its generation record', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iso-opt-'));
    writeFileSync(join(dir, 'raw.glb'), await buildFixtureGlb({ textureSize: 64, sphereSegments: [8, 4] }));
    await expect(optimizeToManifest({ input: join(dir, 'raw.glb'), id: 'orb', footprint: '1x1', assetsDir: join(dir, 'a') })).rejects.toThrow(/would be invalid/);
  }, 60_000);
});

describe('iso:bake when the browser cannot start', () => {
  it('rejects and closes its loopback server', async () => {
    const d = copyFixture();
    const close = vi.spyOn(Server.prototype, 'close');
    const prev = process.env.CHROME_PATH;
    process.env.CHROME_PATH = '/nonexistent/chrome';
    try {
      await expect(bakeProps({ assetsDir: d.assetsDir, outDir: join(d.root, 'out'), sheetPath: null })).rejects.toThrow();
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      close.mockRestore();
      if (prev === undefined) delete process.env.CHROME_PATH; else process.env.CHROME_PATH = prev;
    }
  }, 30_000);
});

// Needs the pinned Chromium (`pnpm exec playwright install chromium`), so CI-less boxes opt in with ISO_BAKE_TESTS=1.
describe.runIf(process.env.ISO_BAKE_TESTS === '1')('iso:bake and the re-bake check (pinned Chromium)', () => {
  it('re-bakes the committed fixture byte-for-byte and passes the full check', async () => {
    const d = copyFixture();
    const r = await checkProps({ assetsDir: d.assetsDir, spritesDir: d.spritesDir, rebake: true });
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
  }, 120_000);

  it('catches a PNG edited together with its sprites.json hash (only the re-bake sees it)', async () => {
    const d = copyFixture();
    const png = join(d.spritesDir, 'fixture-orb', '0@1x.png');
    const bytes = flipByte(png);
    editJson(join(d.spritesDir, 'sprites.json'), (j) => { j.props['fixture-orb'].frames['0@1'].sha256 = sha256(bytes); });
    const r = await checkProps({ assetsDir: d.assetsDir, spritesDir: d.spritesDir, rebake: true });
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/re-bake changed fixture-orb\/0@1x\.png/);
  }, 120_000);

  it('bakes an empty manifest to an empty sprites.json and no contact sheet', async () => {
    const d = copyFixture();
    editJson(join(d.assetsDir, 'manifest.json'), (m) => { m.assets = {}; });
    const sheetPath = join(d.root, 'sheet.png');
    const s = await bakeProps({ assetsDir: d.assetsDir, outDir: join(d.root, 'out'), sheetPath });
    expect(s.props).toEqual({});
    expect(() => readFileSync(sheetPath)).toThrow(/ENOENT/);
  }, 120_000);

  it('writes 4 facings x DPR 1 and 2 at the frame size, sprites.json and an uncropped contact sheet', async () => {
    const d = copyFixture();
    const sheetPath = join(d.root, 'sheet.png');
    const out = join(d.root, 'out');
    const s = await bakeProps({ assetsDir: d.assetsDir, outDir: out, sheetPath });
    expect(Object.keys(s.props['fixture-orb'].frames).sort()).toEqual(['0@1', '0@2', '180@1', '180@2', '270@1', '270@2', '90@1', '90@2']);
    expect(s.bake.override).toBe(false);
    expect(s.props['fixture-orb'].glb).toBe(readJson(join(d.assetsDir, 'manifest.json')).assets['fixture-orb'].committed.sha256);
    const ihdr = (p) => { const b = readFileSync(p); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
    expect(ihdr(join(out, 'fixture-orb/0@1x.png'))).toEqual([256, 256]);
    expect(ihdr(join(out, 'fixture-orb/270@2x.png'))).toEqual([512, 512]);
    expect(ihdr(sheetPath)[0]).toBeGreaterThanOrEqual(4 * 256); // four whole DPR-1 frames side by side
    expect(readJson(join(out, 'sprites.json')).props['fixture-orb'].frames['0@2'].anchor).toEqual({ x: 256, y: 380 });
  }, 120_000);

  it('bakes an item with mountHeightM with its centre that far above the anchor', async () => {
    const d = copyFixture();
    const glb = await buildCubeGlb(); // 0.6 m tall, so grounded its centre is at 0.3 m
    for (const id of ['cube', 'cube-up']) writeFileSync(join(d.assetsDir, `${id}.glb`), glb);
    editJson(join(d.assetsDir, 'manifest.json'), (m) => {
      const cube = { ...m.assets['fixture-orb'], frame: { w: 256, h: 448, anchorY: 384 }, committed: { ...m.assets['fixture-orb'].committed, sha256: sha256(glb) } };
      m.assets = { cube, 'cube-up': { ...cube, mountHeightM: 1.3 } };
    });
    const out = join(d.root, 'out');
    const s = await bakeProps({ assetsDir: d.assetsDir, outDir: out, sheetPath: null });
    expect(s.props['cube-up'].mountHeightM).toBe(1.3);
    const top = async (id, key) => { const { info } = await sharp(join(out, s.props[id].frames[key].src)).trim({ threshold: 0 }).toBuffer({ resolveWithObject: true }); return -info.trimOffsetTop; };
    for (const [key, dpr] of [['0@1', 1], ['90@1', 1], ['0@2', 2]]) {
      const lift = 1.0 * Math.cos((CAMERA.elevationDeg * Math.PI) / 180) * CAMERA.pxPerMetre * dpr;
      expect(Math.abs((await top('cube', key)) - (await top('cube-up', key)) - lift), key).toBeLessThanOrEqual(1);
      expect(s.props['cube-up'].frames[key].anchor, key).toEqual(s.props.cube.frames[key].anchor);
    }
  }, 120_000);

  // Faces at facing 0: +z is the left one on screen (lit by the key), +x the right one (key-shadowed, hemisphere only).
  it('keeps a key-shadowed face at about 70% of its lit value (linear light) under the light rig and AO', async () => {
    const d = copyFixture();
    const glb = await buildCubeGlb();
    writeFileSync(join(d.assetsDir, 'cube.glb'), glb);
    editJson(join(d.assetsDir, 'manifest.json'), (m) => { m.assets = { cube: { ...m.assets['fixture-orb'], committed: { ...m.assets['fixture-orb'].committed, sha256: sha256(glb) } } }; });
    const out = join(d.root, 'out');
    await bakeProps({ assetsDir: d.assetsDir, outDir: out, sheetPath: null });
    const { data, info } = await sharp(join(out, 'cube/0@1x.png')).raw().toBuffer({ resolveWithObject: true });
    const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const { w, h, anchorY } = frameOf(readJson(join(d.assetsDir, 'manifest.json')).assets.cube);
    const cam = makeCamera({ dpr: 1, frameW: w, frameH: h, anchorY });
    cam.updateMatrixWorld();
    const at = (p) => {
      const ndc = new Vector3(...p).project(cam);
      const i = (Math.round(((1 - ndc.y) / 2) * h - 0.5) * info.width + Math.round(((ndc.x + 1) / 2) * w - 0.5)) * 4;
      return 0.2126 * lin(data[i]) + 0.7152 * lin(data[i + 1]) + 0.0722 * lin(data[i + 2]);
    };
    const lit = at([0, 0.3, 0.3]), shadowed = at([0.3, 0.3, 0]), top = at([0, 0.6, 0]);
    expect(shadowed / lit).toBeGreaterThan(0.65);
    expect(shadowed / lit).toBeLessThan(0.75);
    expect(top).toBeGreaterThan(lit);
  }, 120_000);

  it('refuses a frame the asset does not fit in, and a GLB with an external image URI', async () => {
    const d = copyFixture();
    editJson(join(d.assetsDir, 'manifest.json'), (m) => { m.assets['fixture-orb'].frame = { w: 64, h: 64, anchorY: 50 }; });
    await expect(bakeProps({ assetsDir: d.assetsDir, outDir: join(d.root, 'o1'), sheetPath: null })).rejects.toThrow(/touches the frame edge/);
    const glb = join(d.assetsDir, 'fixture-orb.glb');
    const bytes = readFileSync(glb);
    const jsonLen = bytes.readUInt32LE(12);
    const json = JSON.parse(bytes.subarray(20, 20 + jsonLen).toString());
    json.images = [{ uri: 'https://example.invalid/t.png' }];
    const text = Buffer.from(JSON.stringify(json).padEnd(Math.ceil(JSON.stringify(json).length / 4) * 4, ' '));
    const head = Buffer.alloc(20);
    bytes.copy(head, 0, 0, 20);
    head.writeUInt32LE(text.length, 12);
    const rest = bytes.subarray(20 + jsonLen);
    const out = Buffer.concat([head, text, rest]);
    out.writeUInt32LE(out.length, 8);
    writeFileSync(glb, out);
    editJson(join(d.assetsDir, 'manifest.json'), (m) => { delete m.assets['fixture-orb'].frame; });
    await expect(bakeProps({ assetsDir: d.assetsDir, outDir: join(d.root, 'o2'), sheetPath: null })).rejects.toThrow(/does not parse/);
  }, 120_000);
});
