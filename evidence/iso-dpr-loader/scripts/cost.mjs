// Idle frame rate of the 20-agent scene at DPR 2, drawing either prop scale.
//   cold2:   opened at DPR 2; only the 2x frames are loaded, and drawn scaled down.
//   switch2: opened at DPR 1, then set to DPR 2; both scales are held and the 1x frames are drawn (what the loader
//            drew at DPR 2 before this change).
// usage: node cost.mjs <cold2|switch2> <tag>
import { launch, openWorkspace, touch, watchBlits } from "./lib.mjs";
import { writeFileSync, readFileSync } from "node:fs";

const [, , mode = "cold2", tag = "a"] = process.argv;
touch();
const { browser, ctx } = await launch({ dpr: mode === "cold2" ? 2 : 1 });
await watchBlits(ctx);
await ctx.addInitScript(() => {
  const m = (window.__fps = { on: false, stamps: [], work: [], draws: 0 });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf((t) => {
    const a = performance.now();
    try { cb(t); } finally { if (m.on) m.work.push(performance.now() - a); }
  });
  const tick = (t) => { if (m.on) m.stamps.push(t); raf(tick); };
  raf(tick);
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect = function (...a) {
    if (m.on && this.canvas?.dataset?.testid === "pixel-canvas") m.draws++;
    return clear.apply(this, a);
  };
});
const page = await ctx.newPage();
await openWorkspace(page);
await page.waitForTimeout(6000);
if (mode === "switch2") {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 2, mobile: false });
  await page.waitForTimeout(6000);
}
await page.evaluate(() => { const m = window.__fps; m.stamps = []; m.work = []; m.draws = 0; m.on = true; for (const k of Object.keys(window.__blits)) window.__blits[k] = 0; });
await page.waitForTimeout(10_000);
const r = await page.evaluate(() => {
  const m = window.__fps;
  m.on = false;
  const s = m.stamps;
  const d = s.slice(1).map((t, i) => t - s[i]).sort((a, b) => a - b);
  const q = (list, p) => list[Math.min(list.length - 1, Math.floor(p * list.length))];
  const w = [...m.work].sort((a, b) => a - b);
  const span = s[s.length - 1] - s[0];
  const c = document.querySelector('[data-testid="pixel-canvas"]');
  return {
    devicePixelRatio: window.devicePixelRatio, canvasPx: [c.width, c.height], blits: window.__blits,
    fps: +((d.length * 1000) / span).toFixed(1), frameMs: { p50: +q(d, 0.5).toFixed(1), p95: +q(d, 0.95).toFixed(1) },
    sceneDrawsPerSecond: +((m.draws * 1000) / span).toFixed(1), callbackMs: { p50: +q(w, 0.5).toFixed(2), p95: +q(w, 0.95).toFixed(2) },
  };
});
const load = readFileSync("/proc/loadavg", "utf8").split(" ")[0];
const result = { mode, tag, load: Number(load), ...r };
writeFileSync(`out/cost-${mode}-${tag}.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
await browser.close();
