// iso:characters: animated character GLBs -> characters.png, characters-mask.png and characters.json
// (tech design "Iso agent characters", Pipeline step 5 and Module contract).
//
//   pnpm iso:characters                      # reads assets/characters/render.config.json
//   pnpm iso:characters --measure            # renders into an oversized frame and prints the pose bounds (to size "frame")
//   pnpm iso:characters --config <file> --out <dir>
//
// Same environment as iso:bake: exact-pinned playwright, its bundled Chromium, SwiftShader forced, the shared camera
// and light rig from camera.mjs and the bake page's lit + GTAO pipeline. Every clip is rendered in all 5 views; the
// runtime mirrors SW/W/NW. Each frame is rendered twice: the base pass, and a mask pass that is white (alpha = clothing
// weight from clothing.mjs) where clothing shows and transparent elsewhere. Both atlases share one grid, so a frame's
// [x, y] indexes both.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { CHROME_ARGS, THREE_DIR, serveRoutes } from './bake.mjs';
import { CAMERA } from './camera.mjs';
import sharp from 'sharp';
import { parseArgs, readJson, sha256, writeJson } from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');
const require = createRequire(import.meta.url);
export const DEFAULT_CONFIG = join(REPO_ROOT, 'assets/characters/render.config.json');
export const VIEWS = ['S', 'SE', 'E', 'NE', 'N'];
export const CLIPS = ['walk', 'idle-wait', 'type', 'read', 'write', 'play', 'sit-wait'];
export const BUDGET_BYTES = 1_500_000; // NFR-2: base + mask atlas at most 1.5 MB (decimal)
const MEASURE_FRAME = { w: 480, h: 560, anchorY: 480 };

export function validateConfig(cfg) {
  const errs = [];
  const f = cfg.frame ?? {};
  if (!(Number.isInteger(f.w) && Number.isInteger(f.h) && Number.isInteger(f.anchorY) && f.w > 0 && f.h > 0 && f.anchorY > 0 && f.anchorY <= f.h)) errs.push('frame needs integer w, h and anchorY (0 < anchorY <= h)');
  if (f.w % 2) errs.push('frame.w must be even so the anchor sits on a whole pixel');
  const views = Object.keys(cfg.views ?? {});
  if (views.join() !== VIEWS.join()) errs.push(`views must be ${VIEWS.join(', ')} in that order (got ${views.join(', ')})`);
  for (const v of VIEWS) if (!Number.isFinite(cfg.views?.[v])) errs.push(`views.${v} needs a yaw in degrees`);
  if (!(Number.isInteger(cfg.maxAtlasPx) && cfg.maxAtlasPx > 0)) errs.push('maxAtlasPx must be a positive integer');
  const e = cfg.encode ?? {};
  if (!(Number.isInteger(e.baseQuality) && e.baseQuality >= 1 && e.baseQuality <= 100)) errs.push('encode.baseQuality must be 1-100');
  if (!(Number.isInteger(e.maskLevels) && e.maskLevels >= 2 && e.maskLevels <= 256)) errs.push('encode.maskLevels must be 2-256');
  const clips = Object.keys(cfg.clips ?? {});
  if (clips.join() !== CLIPS.join()) errs.push(`clips must be ${CLIPS.join(', ')} in that order (got ${clips.join(', ')})`);
  for (const [name, c] of Object.entries(cfg.clips ?? {})) {
    if (!/^[a-z0-9-]+\.glb$/.test(c.file ?? '')) errs.push(`clips.${name}.file must be a .glb name in glbDir`);
    if (!(c.start >= 0)) errs.push(`clips.${name}.start must be >= 0 s`);
    if (!(c.period > 0)) errs.push(`clips.${name}.period must be > 0 s`);
    if (!(Number.isInteger(c.frames) && c.frames >= 1 && c.frames <= 16)) errs.push(`clips.${name}.frames must be 1-16`);
    if (c.shift !== undefined && !(Array.isArray(c.shift) && c.shift.length === 2 && c.shift.every(Number.isFinite))) errs.push(`clips.${name}.shift must be [x, z] in metres`);
  }
  return errs;
}

// Sample times for one loop: `frames` evenly spaced over [start, start + period), end excluded so the loop doesn't repeat a frame.
export const sampleTimes = (c) => Array.from({ length: c.frames }, (_, i) => +(c.start + (i * c.period) / c.frames).toFixed(4));
export const clipFps = (c) => +(c.frames / c.period).toFixed(2);

// Grid with the smallest longest side (ties: smaller area); depends only on the cell count and frame size.
export function gridFor(count, frame) {
  let best;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const side = Math.max(cols * frame.w, rows * frame.h), area = cols * frame.w * rows * frame.h;
    if (!best || side < best.side || (side === best.side && area < best.area)) best = { cols, rows, side, area };
  }
  return { cols: best.cols, rows: best.rows };
}

// Clears the mask wherever the base frame is transparent, normalises it to straight white and snaps its alpha to
// `levels` evenly spaced steps (0 and 255 included), which keeps the mask atlas small without moving its edges.
export function cleanMask(base, mask, levels = 256) {
  const step = 255 / (levels - 1);
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 4) {
    const a = base[i + 3] ? Math.round(Math.round(mask[i + 3] / step) * step) : 0;
    if (a) { out[i] = out[i + 1] = out[i + 2] = 255; out[i + 3] = a; }
  }
  return out;
}

// Palette PNG via sharp (libimagequant). The base atlas is quantised at `quality` (0-100) with no dithering; the
// mask has at most `levels` colours, so its palette is exact. Pixel-identical output across machines is not promised.
export const encodeAtlas = (rgba, w, h, { quality = 100 } = {}) =>
  sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.length), { raw: { width: w, height: h, channels: 4 } })
    .png({ palette: true, quality, dither: 0, effort: 10, compressionLevel: 9 })
    .toBuffer();

// Opaque bounds of a frame, or null when empty.
export function alphaBounds(rgba, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (rgba[(y * w + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

export function buildJson(cfg, cells, grid, glbHashes) {
  const clips = {};
  for (const [name, c] of Object.entries(cfg.clips)) {
    const frames = Object.fromEntries(VIEWS.map((v) => [v, []]));
    for (const cell of cells.filter((k) => k.clip === name)) frames[cell.view][cell.i] = [cell.x, cell.y];
    clips[name] = { fps: clipFps(c), loop: true, frames };
  }
  return {
    version: 1,
    image: 'characters.png',
    mask: 'characters-mask.png',
    atlasSize: { w: grid.cols * cfg.frame.w, h: grid.rows * cfg.frame.h },
    frameSize: { w: cfg.frame.w, h: cfg.frame.h },
    anchor: { x: cfg.frame.w / 2, y: cfg.frame.anchorY },
    views: VIEWS,
    mirror: { SW: 'SE', W: 'E', NW: 'NE' },
    clips,
    substitutions: cfg.substitutions ?? {},
    render: {
      character: cfg.character,
      camera: { elevation: CAMERA.elevationDeg, yaw: CAMERA.yawDeg, pxPerMetre: CAMERA.pxPerMetre, dpr: 1 },
      viewYawDeg: cfg.views,
      encode: cfg.encode,
      sampling: Object.fromEntries(Object.entries(cfg.clips).map(([n, c]) => [n, { file: c.file, glbSha256: glbHashes[c.file], start: c.start, period: c.period, frames: c.frames, ...(c.shift ? { shift: c.shift } : {}) }])),
    },
  };
}

function blit(atlas, atlasW, rgba, frame, x, y) {
  const stride = frame.w * 4;
  for (let row = 0; row < frame.h; row++) atlas.set(rgba.subarray(row * stride, (row + 1) * stride), ((y + row) * atlasW + x) * 4);
}

export async function renderCharacters({ configPath = DEFAULT_CONFIG, outDir, measure = false, log = () => {} } = {}) {
  const cfg = readJson(configPath);
  const errs = validateConfig(cfg);
  if (errs.length) throw new Error(`${relative(REPO_ROOT, configPath)} is invalid:\n  ${errs.join('\n  ')}`);
  const glbDir = resolve(REPO_ROOT, cfg.glbDir);
  outDir = outDir ?? resolve(REPO_ROOT, cfg.outDir);
  const frame = measure ? MEASURE_FRAME : cfg.frame;
  const glbHashes = Object.fromEntries(Object.values(cfg.clips).map((c) => [c.file, sha256(readFileSync(join(glbDir, c.file)))]));
  const chromePath = process.env.CHROME_PATH || null;
  const { server, port } = await serveRoutes([
    [/^\/$/, () => join(HERE, 'render-characters.html')],
    [/^\/(render-characters-page|bake-page|camera|rng|clothing)\.mjs$/, (m) => join(HERE, `${m[1]}.mjs`)],
    [/^\/vendor\/three\/(build\/three\.(module|core)\.js|examples\/jsm\/.+\.js)$/, (m) => join(THREE_DIR, m[1])],
    [/^\/glb\/([a-z0-9-]+\.glb)$/, (m) => join(glbDir, m[1])],
  ]);
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: CHROME_ARGS, ...(chromePath ? { executablePath: chromePath } : {}) });
    const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => console.error('pageerror', e));
    page.on('console', (m) => m.type() === 'error' && console.error('browser:', m.text()));
    await page.route('**/*', (r) => (r.request().url().startsWith(`http://127.0.0.1:${port}/`) ? r.continue() : r.abort()));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => window.chars);
    const info = await page.evaluate(() => window.chars.info());
    if (!chromePath && !/swiftshader/i.test(info.renderer)) throw new Error(`SwiftShader is not the GL renderer (got "${info.renderer}")`);
    const views = VIEWS.map((name) => ({ name, deg: cfg.views[name] }));
    const rendered = [];
    const bounds = {};
    const centres = new Set();
    for (const [clip, c] of Object.entries(cfg.clips)) {
      const r = await page.evaluate((job) => window.chars.renderClip(job), { glbUrl: `/glb/${c.file}`, frame, views, times: sampleTimes(c), shift: c.shift ?? [0, 0] });
      centres.add(r.centre.join(','));
      for (const f of r.frames) {
        const base = Uint8Array.from(f.base);
        const mask = cleanMask(base, Uint8Array.from(f.mask), cfg.encode.maskLevels);
        if (base.length !== f.width * f.height * 4) throw new Error(`${clip} ${f.view} #${f.i}: got ${base.length} bytes from the page`);
        const b = alphaBounds(base, f.width, f.height);
        if (!b) throw new Error(`${clip} ${f.view} #${f.i} rendered empty`);
        if (b.x0 === 0 || b.y0 === 0 || b.x1 === f.width - 1 || b.y1 === f.height - 1) throw new Error(`${clip} ${f.view} #${f.i} touches the frame edge; enlarge "frame" in the config (run --measure)`);
        const rel = { left: frame.w / 2 - b.x0, right: b.x1 + 1 - frame.w / 2, up: frame.anchorY - b.y0, down: b.y1 + 1 - frame.anchorY };
        const u = (bounds[clip] ??= { left: 0, right: 0, up: 0, down: 0 });
        for (const k of Object.keys(u)) u[k] = Math.max(u[k], rel[k]);
        rendered.push({ clip, view: f.view, i: f.i, base, mask });
      }
      log(`${clip}: ${r.frames.length} frames (${c.frames} x ${VIEWS.length} views)`);
    }
    if (centres.size !== 1) log(`WARNING: rest-pose centres differ between clips: ${[...centres].join(' | ')}`);
    const all = Object.values(bounds).reduce((a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, Math.max(a[k], b[k])])), { left: 0, right: 0, up: 0, down: 0 });
    if (measure) return { measure: { frame, bounds, all, centre: [...centres] } };

    const grid = gridFor(rendered.length, frame);
    const atlasW = grid.cols * frame.w, atlasH = grid.rows * frame.h;
    if (Math.max(atlasW, atlasH) > cfg.maxAtlasPx) throw new Error(`atlas ${atlasW}x${atlasH} exceeds maxAtlasPx ${cfg.maxAtlasPx}; cut frames or tighten "frame" (run --measure)`);
    const baseAtlas = new Uint8Array(atlasW * atlasH * 4);
    const maskAtlas = new Uint8Array(atlasW * atlasH * 4);
    const cells = rendered.map((f, n) => {
      const x = (n % grid.cols) * frame.w, y = Math.floor(n / grid.cols) * frame.h;
      blit(baseAtlas, atlasW, f.base, frame, x, y);
      blit(maskAtlas, atlasW, f.mask, frame, x, y);
      return { clip: f.clip, view: f.view, i: f.i, x, y };
    });
    const basePng = await encodeAtlas(baseAtlas, atlasW, atlasH, { quality: cfg.encode.baseQuality });
    const maskPng = await encodeAtlas(maskAtlas, atlasW, atlasH);
    const json = buildJson(cfg, cells, grid, glbHashes);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'characters.png'), basePng);
    writeFileSync(join(outDir, 'characters-mask.png'), maskPng);
    writeJson(join(outDir, 'characters.json'), json);
    return {
      json,
      bounds: all,
      bytes: { base: basePng.length, mask: maskPng.length, total: basePng.length + maskPng.length, budget: BUDGET_BYTES },
      bake: { playwright: require('playwright/package.json').version, chromium: browser.version(), gl: info.renderer, override: Boolean(chromePath) },
    };
  } finally {
    await browser?.close();
    server.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const a = parseArgs(process.argv.slice(2), ['measure']);
    const r = await renderCharacters({ configPath: a.config ? resolve(a.config) : DEFAULT_CONFIG, outDir: a.out ? resolve(a.out) : undefined, measure: Boolean(a.measure), log: console.log });
    if (r.measure) {
      console.log(JSON.stringify(r.measure, null, 2));
    } else {
      const { json, bytes } = r;
      console.log(`atlas ${json.atlasSize.w}x${json.atlasSize.h}, ${json.frameSize.w}x${json.frameSize.h} frames; pose bounds from anchor ${JSON.stringify(r.bounds)}`);
      console.log(`characters.png ${bytes.base} B + characters-mask.png ${bytes.mask} B = ${bytes.total} B (budget ${bytes.budget} B)`);
      if (r.bake.override) console.warn('WARNING: rendered with a CHROME_PATH override.');
      if (bytes.total > bytes.budget) { console.error(`over the ${bytes.budget} B atlas budget (NFR-2): cut frames first, then resolution`); process.exitCode = 1; }
    }
  } catch (err) {
    console.error(`iso:characters failed: ${err.message}`);
    process.exitCode = 1;
  }
}
