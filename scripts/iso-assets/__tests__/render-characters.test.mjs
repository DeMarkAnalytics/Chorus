import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { sha256 } from '../lib.mjs';
import { greyWeight } from '../clothing.mjs';
import { BUDGET_BYTES, CLIPS, DEFAULT_CONFIG, VIEWS, alphaBounds, cleanMask, clipFps, gridFor, renderCharacters, sampleTimes, validateConfig } from '../render-characters.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const OUT = join(ROOT, 'public/iso/characters');
const cfg = JSON.parse(readFileSync(DEFAULT_CONFIG, 'utf8'));
const json = JSON.parse(readFileSync(join(OUT, 'characters.json'), 'utf8'));

describe('render-characters helpers', () => {
  it('accepts the committed config and names what is wrong with a broken one', () => {
    expect(validateConfig(cfg)).toEqual([]);
    const bad = structuredClone(cfg);
    bad.frame.w = 225;
    delete bad.views.N;
    bad.clips.walk.frames = 0;
    bad.encode.maskLevels = 1;
    const errs = validateConfig(bad).join('\n');
    expect(errs).toMatch(/frame.w must be even/);
    expect(errs).toMatch(/views must be S, SE, E, NE, N/);
    expect(errs).toMatch(/clips.walk.frames must be 1-16/);
    expect(errs).toMatch(/maskLevels/);
  });

  it('takes a clip shift of two numbers, and nothing else', () => {
    expect(cfg.clips['sit-wait'].shift).toHaveLength(2);
    for (const shift of [[0.1], [0.1, 0.2, 0.3], [0.1, 'x'], [0.1, NaN], 0.1, null]) {
      const bad = structuredClone(cfg);
      bad.clips.read.shift = shift;
      expect(validateConfig(bad), JSON.stringify(shift)).toEqual(['clips.read.shift must be [x, z] in metres']);
    }
  });

  it('records a clip shift with the sampling, and only for a clip that has one', () => {
    for (const [name, c] of Object.entries(cfg.clips)) {
      expect(json.render.sampling[name].shift, name).toEqual(c.shift);
      expect('shift' in json.render.sampling[name], name).toBe(c.shift !== undefined);
    }
    expect(json.render.sampling['sit-wait'].shift).toEqual(cfg.clips['sit-wait'].shift);
  });

  it('samples one loop without repeating its first frame, and derives fps from it', () => {
    expect(sampleTimes({ start: 0.5, period: 1, frames: 4 })).toEqual([0.5, 0.75, 1, 1.25]);
    expect(clipFps({ period: 1.4, frames: 8 })).toBe(5.71);
  });

  it('packs the grid with the smallest longest side', () => {
    expect(gridFor(195, { w: 224, h: 354 })).toEqual({ cols: 18, rows: 11 });
    expect(gridFor(1, { w: 10, h: 20 })).toEqual({ cols: 1, rows: 1 });
  });

  it('clears the mask outside the base, whitens it and snaps alpha to the levels', () => {
    const base = Uint8Array.from([9, 9, 9, 255, 9, 9, 9, 0, 9, 9, 9, 255, 9, 9, 9, 255]);
    const mask = Uint8Array.from([1, 2, 3, 200, 255, 255, 255, 255, 0, 0, 0, 40, 0, 0, 0, 0]);
    expect([...cleanMask(base, mask, 4)]).toEqual([255, 255, 255, 170, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('finds opaque bounds', () => {
    const px = new Uint8Array(4 * 4 * 4);
    px[(1 * 4 + 2) * 4 + 3] = 255;
    px[(3 * 4 + 1) * 4 + 3] = 1;
    expect(alphaBounds(px, 4, 4)).toEqual({ x0: 1, y0: 1, x1: 2, y1: 3 });
    expect(alphaBounds(new Uint8Array(16), 2, 2)).toBeNull();
  });

  it('classifies light-grey clothing as mask and skin, hair and shoes as not', () => {
    expect(greyWeight(216, 216, 216)).toBe(1);
    expect(greyWeight(248, 176, 136)).toBe(0);
    expect(greyWeight(16, 16, 16)).toBe(0);
  });
});

describe('committed characters.json and atlases (tech design module contract)', () => {
  it('has every clip in all 5 views, on the grid, inside the atlas, with no shared cells', () => {
    expect(json.version).toBe(1);
    expect(json.views).toEqual(VIEWS);
    expect(json.mirror).toEqual({ SW: 'SE', W: 'E', NW: 'NE' });
    expect(json.frameSize).toEqual({ w: cfg.frame.w, h: cfg.frame.h });
    expect(json.anchor).toEqual({ x: cfg.frame.w / 2, y: cfg.frame.anchorY });
    expect(Object.keys(json.clips)).toEqual(CLIPS);
    const seen = new Set();
    for (const clip of CLIPS) {
      const c = json.clips[clip];
      expect(c.loop).toBe(true);
      expect(c.fps).toBe(clipFps(cfg.clips[clip]));
      expect(Object.keys(c.frames)).toEqual(VIEWS);
      for (const v of VIEWS) {
        expect(c.frames[v], `${clip} ${v}`).toHaveLength(cfg.clips[clip].frames);
        for (const [x, y] of c.frames[v]) {
          expect(x % json.frameSize.w).toBe(0);
          expect(y % json.frameSize.h).toBe(0);
          expect(x + json.frameSize.w).toBeLessThanOrEqual(json.atlasSize.w);
          expect(y + json.frameSize.h).toBeLessThanOrEqual(json.atlasSize.h);
          expect(seen.has(`${x},${y}`)).toBe(false);
          seen.add(`${x},${y}`);
        }
      }
    }
    expect(Math.max(json.atlasSize.w, json.atlasSize.h)).toBeLessThanOrEqual(cfg.maxAtlasPx);
  });

  it('was rendered from the committed GLBs', () => {
    for (const s of Object.values(json.render.sampling)) expect(sha256(readFileSync(join(ROOT, cfg.glbDir, s.file)))).toBe(s.glbSha256);
  });

  it('has pixel-aligned atlases of the stated size within the 1.5 MB budget, mask only where the base is opaque', async () => {
    const files = [json.image, json.mask].map((f) => join(OUT, f));
    expect(files.reduce((n, f) => n + statSync(f).size, 0)).toBeLessThanOrEqual(BUDGET_BYTES);
    const [base, mask] = await Promise.all(files.map((f) => sharp(f).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
    for (const r of [base, mask]) expect([r.info.width, r.info.height]).toEqual([json.atlasSize.w, json.atlasSize.h]);
    let strays = 0, maskPx = 0;
    for (let i = 3; i < mask.data.length; i += 4) {
      if (!mask.data[i]) continue;
      maskPx++;
      if (!base.data[i]) strays++;
      if (mask.data[i - 1] !== 255 || mask.data[i - 2] !== 255 || mask.data[i - 3] !== 255) strays++;
    }
    expect(strays).toBe(0);
    expect(maskPx).toBeGreaterThan(0);
  }, 60_000);
});

// Needs the pinned Chromium (`pnpm exec playwright install chromium`), so CI-less boxes opt in with ISO_BAKE_TESTS=1.
describe.runIf(process.env.ISO_BAKE_TESTS === '1')('iso:characters re-render (pinned Chromium)', () => {
  it('regenerates an identical characters.json and same-size atlases', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'iso-characters-'));
    const r = await renderCharacters({ outDir });
    expect(readFileSync(join(outDir, 'characters.json'), 'utf8')).toBe(readFileSync(join(OUT, 'characters.json'), 'utf8'));
    for (const f of [json.image, json.mask]) {
      const m = await sharp(join(outDir, f)).metadata();
      expect([m.width, m.height]).toEqual([json.atlasSize.w, json.atlasSize.h]);
    }
    expect(r.bytes.total).toBeLessThanOrEqual(BUDGET_BYTES);
  }, 300_000);
});
