import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkProps } from '../check.mjs';
import { validateManifest } from '../lib.mjs';
import { copyFixture } from './helpers.mjs';

const run = (d) => checkProps({ assetsDir: d.assetsDir, spritesDir: d.spritesDir, rebake: false });
const editJson = (path, fn) => { const j = JSON.parse(readFileSync(path, 'utf8')); fn(j); writeFileSync(path, JSON.stringify(j, null, 2)); };
const sprite = (d) => join(d.spritesDir, 'fixture-orb', '0@1x.png');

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

  it('fails a missing sprite', async () => {
    const d = copyFixture();
    rmSync(sprite(d));
    const r = await run(d);
    expect(r.ok).toBe(false);
    expect(r.errors.join('\n')).toMatch(/sprite fixture-orb\/0@1x\.png is missing/);
  });

  it('fails a changed sprite PNG byte', async () => {
    const d = copyFixture();
    const png = readFileSync(sprite(d));
    png[png.length - 20] ^= 0xff;
    writeFileSync(sprite(d), png);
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

describe('manifest validation', () => {
  it('rejects spend above the cap and below the recorded credits', () => {
    const m = JSON.parse(readFileSync(new URL('../__fixtures__/assets/manifest.json', import.meta.url), 'utf8'));
    expect(validateManifest(m)).toEqual([]);
    expect(validateManifest({ ...m, creditsSpent: 601 }).join()).toMatch(/exceeds creditCap/);
    m.assets['fixture-orb'].refine.credits = 10;
    expect(validateManifest(m).join()).toMatch(/below the 10 credits recorded/);
  });
});
