// Renders assets/desk.glb to sprites/desk-{0..3}.png: orthographic, 30 deg elevation, 45 deg yaw, transparent, one PNG per 90 deg facing.
import { chromium } from 'playwright-core';
import { writeFileSync, statSync } from 'node:fs';
import { ROOT, serve } from './serve.mjs';
import { ELEVATION_DEG, PX_PER_M, SPRITE_ANCHOR_Y, SPRITE_SIZE, YAW_DEG } from '../src/shared.js';

const { server, port } = await serve();
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 400, height: 400 } });
page.on('pageerror', (e) => console.error('pageerror', e));
await page.goto(`http://127.0.0.1:${port}/package.json`); // any same-origin page; we only need an origin
await page.addScriptTag({ url: '/dist/render-sprites.js', type: 'module' });
await page.waitForFunction(() => typeof window.renderFacings === 'function');
const urls = await page.evaluate(() => window.renderFacings('/assets/desk.glb'));
let total = 0;
urls.forEach((u, f) => {
  const buf = Buffer.from(u.split(',')[1], 'base64');
  writeFileSync(`${ROOT}sprites/desk-${f}.png`, buf);
  total += buf.length;
  console.log(`sprites/desk-${f}.png ${buf.length} bytes`);
});
writeFileSync(`${ROOT}sprites/manifest.json`, JSON.stringify({ elevationDeg: ELEVATION_DEG, yawDeg: YAW_DEG, pxPerMeter: PX_PER_M, size: SPRITE_SIZE, anchorY: SPRITE_ANCHOR_Y, facingsDeg: [0, 90, 180, 270], totalBytes: total }, null, 2));
console.log('total', total);
await browser.close();
server.close();
