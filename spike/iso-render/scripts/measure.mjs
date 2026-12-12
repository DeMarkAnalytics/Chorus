// 3 cold runs per demo (fresh browser each, caching disabled server-side), same Chrome, median reported.
import { chromium } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { ROOT, serve } from './serve.mjs';

const RUNS = 3;
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const { server, port } = await serve();
// Uncapped rAF so FPS shows render cost rather than the 60 Hz vsync ceiling.
const args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-frame-rate-limit', '--disable-gpu-vsync'];
mkdirSync(`${ROOT}runs`, { recursive: true });
const all = {};
let glInfo;
let chromeVersion;
const VARIANTS = { sprites: 'demo-sprites.html', live: 'demo-live.html', 'live-noaa': 'demo-live.html?aa=0' };
for (const demo of Object.keys(VARIANTS)) {
  all[demo] = [];
  for (let run = 0; run < RUNS; run++) {
    const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    chromeVersion ??= `Google Chrome ${browser.version()}`;
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error(demo, 'pageerror', e.message));
    await page.goto(`http://127.0.0.1:${port}/${VARIANTS[demo]}`);
    await page.waitForFunction(() => window.__result, null, { timeout: 60000, polling: 250 });
    const r = await page.evaluate(() => window.__result);
    if (run === 0) {
      glInfo ??= await page.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'); const e = g.getExtension('WEBGL_debug_renderer_info'); return g.getParameter(e.UNMASKED_RENDERER_WEBGL); });
      await page.screenshot({ path: `${ROOT}runs/${demo}.png` });
    }
    all[demo].push(r);
    console.log(demo, run + 1, JSON.stringify(r));
    await browser.close();
  }
}
const med = (demo, k) => median(all[demo].map((r) => r[k]));
const summary = Object.fromEntries(Object.keys(VARIANTS).map((d) => [d, { firstPaintMs: med(d, 'firstPaintMs'), fps: med(d, 'fps'), avgDrawMs: med(d, 'avgDrawMs'), runs: all[d] }]));
writeFileSync(`${ROOT}runs/measurements.json`, JSON.stringify({ chrome: chromeVersion, renderer: glInfo, summary }, null, 2));
console.log('renderer:', glInfo);
console.table(Object.fromEntries(Object.entries(summary).map(([k, v]) => [k, { firstPaintMs: +v.firstPaintMs.toFixed(1), fps: +v.fps.toFixed(1), avgDrawMs: +v.avgDrawMs.toFixed(2) }])));
server.close();
