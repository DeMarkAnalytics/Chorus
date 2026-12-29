// usage: node series.mjs <name> <w> <h> <fill 0|1> <dpr> <ticks> <everyMs> [selectName] [firstMs]
// Mounts the real SceneCanvas, and at each tick writes the canvas pixels (with alpha) twice: as it is
// (out/<name>-<tick>.png) and with one agent selected (out/<name>-<tick>-sel.png), without asking the roster again.
import { chromium } from "/home/dev/worktrees/pixel-place-glitches/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.mjs";
import { readFileSync, writeFileSync } from "node:fs";
const [name, w, h, fill, dpr = "1", ticks = "1", every = "5000", sel = "", first = "7000"] = process.argv.slice(2);
const PORT = process.env.PORT ?? "8813";
const agents = JSON.parse(readFileSync(new URL("./agents.json", import.meta.url)));
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const p = await b.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: Number(dpr) });
const logs = [];
p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") logs.push(m.type() + ": " + m.text()); });
p.on("pageerror", (e) => logs.push("pageerror: " + e.message));
await p.goto(`http://127.0.0.1:${PORT}/index.html`);
const placed = await p.evaluate(([a, w, h, f]) => window.mount(a, w, h, f, []), [agents, Number(w), Number(h), fill === "1"]);
const fit = await p.evaluate(([a, w, h, f]) => window.fit(a, w, f ? h : h), [agents, Number(w), Number(h), fill === "1"]);
const grab = () => p.evaluate(async () => {
  const c = document.querySelector("canvas"); const host = document.getElementById("host");
  const blob = await new Promise((r) => c.toBlob(r, "image/png"));
  const buf = new Uint8Array(await blob.arrayBuffer()); let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return { png: btoa(s), box: [host.clientWidth, host.clientHeight], canvas: [c.width, c.height], css: [c.clientWidth, c.clientHeight], top: c.style.top, dpr: devicePixelRatio, fallback: window.fallback ?? null };
});
const t0 = Date.now();
await p.waitForTimeout(Number(first));
let info;
for (let i = 0; i < Number(ticks); i++) {
  const tag = String(i).padStart(3, "0");
  info = await grab();
  writeFileSync(new URL(`./out/${name}-${tag}.png`, import.meta.url), Buffer.from(info.png, "base64"));
  const at = Date.now() - t0;
  if (sel) {
    await p.evaluate((s) => window.select([s]), sel);
    await p.waitForTimeout(400);
    const s = await grab();
    writeFileSync(new URL(`./out/${name}-${tag}-sel.png`, import.meta.url), Buffer.from(s.png, "base64"));
    await p.evaluate(() => window.select([]));
  }
  console.log(tag, "at", at, "ms");
  if (i + 1 < Number(ticks)) await p.waitForTimeout(Number(every));
}
delete info.png;
writeFileSync(new URL(`./out/${name}.json`, import.meta.url), JSON.stringify({ ...info, fit, placed }));
console.log(name, JSON.stringify({ ...info, fit }), JSON.stringify(placed), logs.slice(0, 8));
await b.close();
