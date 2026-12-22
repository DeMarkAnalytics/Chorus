// iso:bake: committed GLBs -> sprites (4 facings x DPR 1 and 2), sprites.json and contact-sheet.png (FR-6, NFR-1).
// Pinned environment: exact-version `playwright`, its bundled Chromium, SwiftShader forced. CHROME_PATH is for debugging and is recorded as bake.override.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { DEFAULT_ASSETS_DIR, DEFAULT_SPRITES_DIR, DPRS, FACINGS, capProblems, frameKey, frameOf, frameSpecs, glbStats, makeIO, parseArgs, readJson, sha256, validateManifest, writeJson } from './lib.mjs';
import { CAMERA } from './camera.mjs';
import { encodePng } from './png.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
export const THREE_DIR = dirname(dirname(fileURLToPath(import.meta.resolve('three')))); // .../three/build/three.module.js -> .../three
const TYPES = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.glb': 'model/gltf-binary' };
export const CHROME_ARGS = ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--force-color-profile=srgb', '--font-render-hinting=none'];

// Serves only the bake page, its camera and rng modules, three.js and the asset GLBs, on a random loopback port.
function serve(assetsDir) {
  return serveRoutes([
    [/^\/$/, () => join(HERE, 'bake.html')],
    [/^\/(bake-page|camera|rng)\.mjs$/, (m) => join(HERE, `${m[1]}.mjs`)],
    [/^\/vendor\/three\/(build\/three\.(module|core)\.js|examples\/jsm\/.+\.js)$/, (m) => join(THREE_DIR, m[1])],
    [/^\/glb\/([a-z0-9-]+)\.glb$/, (m) => join(assetsDir, `${m[1]}.glb`)],
  ]);
}

// Loopback-only static server (also used by render-characters.mjs): each route is [regexp, match -> file]; anything else is a 404.
export function serveRoutes(routes) {
  const server = createServer((req, res) => {
    let path;
    try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
    for (const [re, toFile] of routes) {
      const m = re.exec(path);
      if (!m || path.includes('..')) continue;
      try {
        const file = toFile(m);
        res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(readFileSync(file));
        return;
      } catch { break; }
    }
    res.writeHead(404).end();
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, port: server.address().port })));
}

// Returns the sprites.json object; PNGs go to <outDir>/<id>/, the contact sheet to `sheetPath` (skipped when null).
export async function bakeProps({ assetsDir = DEFAULT_ASSETS_DIR, outDir = DEFAULT_SPRITES_DIR, sheetPath = join(assetsDir, 'contact-sheet.png'), log = () => {} } = {}) {
  const manifest = readJson(join(assetsDir, 'manifest.json'));
  const errs = validateManifest(manifest);
  if (errs.length) throw new Error(`manifest.json is invalid:\n  ${errs.join('\n  ')}`);
  const chromePath = process.env.CHROME_PATH || null;
  const io = await makeIO();
  const { server, port } = await serve(assetsDir);
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: CHROME_ARGS, ...(chromePath ? { executablePath: chromePath } : {}) });
    const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => console.error('pageerror', e));
    page.on('console', (m) => m.type() === 'error' && console.error('browser:', m.text()));
    // A GLB may name external image/buffer URIs; the bake page may only talk to its own loopback server.
    await page.route('**/*', (r) => (r.request().url().startsWith(`http://127.0.0.1:${port}/`) ? r.continue() : r.abort()));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => window.iso);
    const info = await page.evaluate(() => window.iso.info());
    if (!chromePath && !/swiftshader/i.test(info.renderer)) throw new Error(`SwiftShader is not the GL renderer (got "${info.renderer}"); the bake would not be reproducible`);
    const sprites = {
      version: 1,
      camera: { elevation: CAMERA.elevationDeg, yaw: CAMERA.yawDeg, pxPerMetre: CAMERA.pxPerMetre },
      dprs: DPRS, facings: FACINGS, props: {},
      bake: { playwright: require('playwright/package.json').version, chromium: browser.version(), gl: info.renderer, override: Boolean(chromePath) },
    };
    mkdirSync(outDir, { recursive: true });
    for (const [id, entry] of Object.entries(manifest.assets)) {
      const frame = frameOf(entry);
      const glb = readFileSync(join(assetsDir, `${id}.glb`));
      let stats;
      try { stats = glbStats(await io.readBinary(new Uint8Array(glb))); } catch (err) { throw new Error(`${id}.glb does not parse (${err.message})`); }
      const over = capProblems({ bytes: glb.length, ...stats });
      if (over.length) throw new Error(`${id}: ${over.join('; ')}`);
      const frames = new Map((await page.evaluate((job) => window.iso.bakeAsset(job), { id, glbUrl: `/glb/${id}.glb`, frame, mountHeightM: entry.mountHeightM, facings: FACINGS, dprs: DPRS, keepForSheet: Boolean(sheetPath) })).map((f) => [frameKey(f.deg, f.dpr), f]));
      rmSync(join(outDir, id), { recursive: true, force: true });
      mkdirSync(join(outDir, id), { recursive: true });
      const out = {};
      for (const s of frameSpecs(id, frame)) {
        const f = frames.get(s.key);
        if (f.clipped) throw new Error(`${id} ${s.deg}@${s.dpr}x touches the frame edge; set "frame" larger in its manifest entry`);
        const png = encodePng(f.width, f.height, f.rgba);
        writeFileSync(join(outDir, s.src), png);
        out[s.key] = { src: s.src, w: s.w, h: s.h, anchor: s.anchor, bytes: png.length, sha256: sha256(png) };
      }
      sprites.props[id] = { footprint: entry.footprint, mountHeightM: entry.mountHeightM, glb: sha256(glb), frames: out };
      log(`${id}: ${Object.keys(out).length} sprites`);
    }
    writeJson(join(outDir, 'sprites.json'), sprites);
    if (sheetPath && Object.keys(sprites.props).length) {
      const url = await page.evaluate(() => window.iso.contactSheet());
      mkdirSync(dirname(sheetPath), { recursive: true });
      writeFileSync(sheetPath, Buffer.from(url.split(',')[1], 'base64'));
    }
    return sprites;
  } finally {
    await browser?.close();
    server.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const a = parseArgs(process.argv.slice(2));
    const assetsDir = a.assets ? resolve(a.assets) : DEFAULT_ASSETS_DIR;
    if (!existsSync(join(assetsDir, 'manifest.json'))) throw new Error(`no manifest.json in ${assetsDir}`);
    const s = await bakeProps({ assetsDir, outDir: a.out ? resolve(a.out) : DEFAULT_SPRITES_DIR, sheetPath: a.sheet ? resolve(a.sheet) : join(assetsDir, 'contact-sheet.png'), log: console.log });
    if (s.bake.override) console.warn('WARNING: baked with a CHROME_PATH override; sprites.json is marked bake.override and iso:check will refuse it.');
    const frames = Object.values(s.props).flatMap((p) => Object.values(p.frames));
    console.log(`baked ${Object.keys(s.props).length} assets, ${frames.length} sprites, ${frames.reduce((n, f) => n + f.bytes, 0)} PNG bytes (${s.bake.chromium}, ${s.bake.gl})`);
  } catch (err) {
    console.error(`iso:bake failed: ${err.message}`);
    process.exitCode = 1;
  }
}
