import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bakeProps } from '../bake.mjs';
import { checkProps } from '../check.mjs';
import { FIXTURE_META, buildFixtureGlb } from '../make-fixture.mjs';
import { glbStats, makeIO } from '../lib.mjs';
import { optimizeToManifest } from '../optimize.mjs';
import { copyFixture } from './helpers.mjs';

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

  it('refuses a new asset without its generation record', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iso-opt-'));
    writeFileSync(join(dir, 'raw.glb'), await buildFixtureGlb({ textureSize: 64, sphereSegments: [8, 4] }));
    await expect(optimizeToManifest({ input: join(dir, 'raw.glb'), id: 'orb', footprint: '1x1', assetsDir: join(dir, 'a') })).rejects.toThrow(/incomplete/);
  }, 60_000);
});

// Needs the pinned Chromium (`pnpm exec playwright install chromium`), so CI-less boxes opt in with ISO_BAKE_TESTS=1.
describe.runIf(process.env.ISO_BAKE_TESTS === '1')('iso:bake and the re-bake check (pinned Chromium)', () => {
  it('re-bakes the committed fixture byte-for-byte and passes the full check', async () => {
    const d = copyFixture();
    const r = await checkProps({ assetsDir: d.assetsDir, spritesDir: d.spritesDir, rebake: true });
    expect(r.errors.filter((m) => !m.startsWith('note:'))).toEqual([]);
    expect(r.ok).toBe(true);
  }, 120_000);

  it('catches a PNG edited together with its sprites.json hash (only the re-bake sees it)', async () => {
    const d = copyFixture();
    const png = join(d.spritesDir, 'fixture-orb', '0@1x.png');
    const bytes = readFileSync(png);
    bytes[bytes.length - 20] ^= 0xff;
    writeFileSync(png, bytes);
    const sj = join(d.spritesDir, 'sprites.json');
    const j = JSON.parse(readFileSync(sj, 'utf8'));
    j.props['fixture-orb'].frames['0@1'].sha256 = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(sj, JSON.stringify(j));
    const r = await checkProps({ assetsDir: d.assetsDir, spritesDir: d.spritesDir, rebake: true });
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/re-bake changed fixture-orb\/0@1x\.png/);
  }, 120_000);

  it('writes 4 facings x DPR 1 and 2, sprites.json and an uncropped contact sheet', async () => {
    const d = copyFixture();
    const sheetPath = join(d.root, 'sheet.png');
    const s = await bakeProps({ assetsDir: d.assetsDir, outDir: join(d.root, 'out'), sheetPath });
    expect(Object.keys(s.props['fixture-orb'].frames).sort()).toEqual(['0@1', '0@2', '180@1', '180@2', '270@1', '270@2', '90@1', '90@2']);
    expect(s.bake.override).toBe(false);
    expect(readFileSync(sheetPath).subarray(1, 4).toString()).toBe('PNG');
  }, 120_000);
});
