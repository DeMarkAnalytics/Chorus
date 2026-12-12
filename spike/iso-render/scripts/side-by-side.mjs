// Composes runs/sprites.png and runs/live.png (written by measure.mjs) into side-by-side.png.
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { ROOT } from './serve.mjs';

const img = (n) => `data:image/png;base64,${readFileSync(`${ROOT}runs/${n}.png`).toString('base64')}`;
const html = `<body style="margin:0;font:14px sans-serif;display:flex;gap:30px;background:#fff">
<div><p style="margin:12px 10px">(a) pre-rendered sprites on canvas 2D</p><img src="${img('sprites')}" width="640"></div>
<div><p style="margin:12px 10px">(b) live three.js OrthographicCamera</p><img src="${img('live')}" width="640"></div></body>`;
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
const page = await browser.newPage({ viewport: { width: 1310, height: 420 } });
await page.setContent(html);
await page.screenshot({ path: `${ROOT}side-by-side.png` });
await browser.close();
