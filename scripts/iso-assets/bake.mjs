// iso:bake: committed GLBs -> sprites (4 facings x DPR 1 and 2), sprites.json and contact-sheet.png (FR-6, NFR-1).
// Pinned environment: exact-version `playwright`, its bundled Chromium, SwiftShader forced. CHROME_PATH is for debugging and is recorded as bake.override.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { DEFAULT_ASSETS_DIR, DEFAULT_SPRITES_DIR, DPRS, FACINGS, frameKey, framePath, frameOf, parseArgs, readJson, sha256, validateManifest } from './lib.mjs';
import { CAMERA } from './camera.mjs';
import { encodePng } from './png.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const THREE_DIR = dirname(dirname(fileURLToPath(import.meta.resolve('three')))); // .../three/build/three.module.js -> .../three
const TYPES = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.glb': 'model/gltf-binary' };
export const CHROME_ARGS = ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--force-color-profile=srgb', '--font-render-hinting=none'];

// Serves only the bake page, camera module, three.js and the asset GLBs, on a random loopback port.
function serve(assetsDir) {
  const routes = [
    [/^\/$/, () => join(HERE, 'bake.html')],
    [/^\/(bake-page|camera)\.mjs$/, (m) => join(HERE, `${m[1]}.mjs`)],
    [/^\/vendor\/three\/(build\/three\.(module|core)\.js|examples\/jsm\/.+\.js)$/, (m) => join(THREE_DIR, m[1])],
    [/^\/glb\/([a-z0-9-]+)\.glb$/, (m) => join(assetsDir, `${m[1]}.glb`)],
  ];
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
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
export async function bakeProps({ assetsDir = DEFAULT_ASSETS_DIR, outDir = DEFAULT_SPRITES_DIR, sheetPath = join(assetsDir, 'contact-sheet.png'), allowClip = false, log = () => {} } = {}) {
  const manifest = readJson(join(assetsDir, 'manifest.json'));
  const errs = validateManifest(manifest);
  if (errs.length) throw new Error(`manifest.json is invalid:\n  ${errs.join('\n  ')}`);
  const chromePath = process.env.CHROME_PATH || null;
  const { server, port } = await serve(assetsDir);
  const browser = await chromium.launch({ headless: true, args: CHROME_ARGS, ...(chromePath ? { executablePath: chromePath } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => console.error('pageerror', e));
    page.on('console', (m) => m.type() === 'error' && console.error('browser:', m.text()));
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
      const { frames } = await page.evaluate((job) => window.iso.bakeAsset(job), { id, glbUrl: `/glb/${id}.glb`, frame, facings: FACINGS, dprs: DPRS });
      rmSync(join(outDir, id), { recursive: true, force: true });
      mkdirSync(join(outDir, id), { recursive: true });
      const out = {};
      for (const dpr of DPRS) {
        for (const deg of FACINGS) {
          const f = frames[frameKey(deg, dpr)];
          if (f.clipped && !allowClip) throw new Error(`${id} ${deg}@${dpr}x touches the frame edge; set "frame" larger in its manifest entry (or --allow-clip)`);
          const png = encodePng(f.width, f.height, Buffer.from(f.rgba, 'base64'));
          writeFileSync(join(outDir, framePath(id, deg, dpr)), png);
          out[frameKey(deg, dpr)] = { src: framePath(id, deg, dpr), w: f.width, h: f.height, anchor: { x: (frame.w / 2) * dpr, y: frame.anchorY * dpr }, bytes: png.length, sha256: sha256(png) };
        }
      }
      sprites.props[id] = { footprint: entry.footprint, frames: out };
      log(`${id}: ${Object.keys(out).length} sprites`);
    }
    writeFileSync(join(outDir, 'sprites.json'), `${JSON.stringify(sprites, null, 2)}\n`);
    if (sheetPath) {
      const url = await page.evaluate(() => window.iso.contactSheet());
      mkdirSync(dirname(sheetPath), { recursive: true });
      writeFileSync(sheetPath, Buffer.from(url.split(',')[1], 'base64'));
    }
    return sprites;
  } finally {
    await browser.close();
    server.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const a = parseArgs(process.argv.slice(2), ['allow-clip']);
    const assetsDir = a.assets ? resolve(a.assets) : DEFAULT_ASSETS_DIR;
    if (!existsSync(join(assetsDir, 'manifest.json'))) throw new Error(`no manifest.json in ${assetsDir}`);
    const s = await bakeProps({ assetsDir, outDir: a.out ? resolve(a.out) : DEFAULT_SPRITES_DIR, sheetPath: a.sheet ? resolve(a.sheet) : join(assetsDir, 'contact-sheet.png'), allowClip: a['allow-clip'], log: console.log });
    if (s.bake.override) console.warn('WARNING: baked with a CHROME_PATH override; sprites.json is marked bake.override and iso:check will refuse it.');
    const frames = Object.values(s.props).flatMap((p) => Object.values(p.frames));
    console.log(`baked ${Object.keys(s.props).length} assets, ${frames.length} sprites, ${frames.reduce((n, f) => n + f.bytes, 0)} PNG bytes (${s.bake.chromium}, ${s.bake.gl})`);
  } catch (err) {
    console.error(`iso:bake failed: ${err.message}`);
    process.exitCode = 1;
  }
}
