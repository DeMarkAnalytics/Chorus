// Pixel difference of two PNG files of the same size: how many pixels, how far apart, where. usage: node diff.mjs a.png b.png [out.png]
import { chromium } from "/home/dev/worktrees/pixel-zoom-pan/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.mjs";
import { readFileSync, writeFileSync } from "node:fs";
const [, , fa, fb, out] = process.argv;
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const page = await browser.newPage();
const url = (f) => "data:image/png;base64," + readFileSync(f).toString("base64");
const r = await page.evaluate(async ([a, b]) => {
  const load = (u) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = u; });
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  const px = (i) => { const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(i, 0, 0); return x.getImageData(0, 0, i.width, i.height).data; };
  const da = px(ia), db = px(ib);
  const w = ia.width, h = ia.height;
  let n = 0, max = 0, x0 = w, y0 = h, x1 = -1, y1 = -1; const hist = {};
  const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d"); const o = x.createImageData(w, h);
  const rows = new Uint32Array(Math.ceil(h / 50)), cols = new Uint32Array(Math.ceil(w / 50));
  for (let i = 0; i < da.length; i += 4) {
    const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]), Math.abs(da[i + 3] - db[i + 3]));
    const g = (da[i] + da[i + 1] + da[i + 2]) / 6 + 120;
    o.data[i] = g; o.data[i + 1] = g; o.data[i + 2] = g; o.data[i + 3] = 255;
    if (d) { n++; if (d > max) max = d; const p = i / 4, X = p % w, Y = (p - X) / w; if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; const k = d <= 1 ? "1" : d <= 3 ? "2-3" : d <= 8 ? "4-8" : d <= 32 ? "9-32" : "33+"; hist[k] = (hist[k] ?? 0) + 1; o.data[i] = 255; o.data[i + 1] = d > 8 ? 0 : 160; o.data[i + 2] = 0; rows[Math.floor(Y / 50)]++; cols[Math.floor(X / 50)]++; }
  }
  x.putImageData(o, 0, 0);
  return { w, h, sameSize: ia.width === ib.width && ia.height === ib.height, n, share: n / (w * h), max, box: [x0, y0, x1, y1], hist, png: c.toDataURL("image/png") };
}, [url(fa), url(fb)]);
if (out) writeFileSync(out, Buffer.from(r.png.split(",")[1], "base64"));
delete r.png;
console.log(JSON.stringify(r));
await browser.close();
