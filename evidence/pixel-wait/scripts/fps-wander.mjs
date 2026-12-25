// Frame rate with waiting agents that wander: 20 agents, 9 of them waiting, normal size (862 px scene) and full size
// (1920x1080), DPR 1 and 2. Same counting as docs/pixel-view-budget.md: requestAnimationFrame intervals.
// "seated" is 10 s in which nobody has got up yet; "wandering" is the two minutes after the first 20 s.
// usage: node fps-wander.mjs <out.json> [wanderSeconds=120]
import { writeFileSync } from "node:fs";
import os from "node:os";
import { launch, openWorkspace, refresh } from "./lib.mjs";

const [, , out = "out/fps-wander.json", wanderArg = "120"] = process.argv;
const WANDER_MS = Number(wanderArg) * 1000;
const CONFIGS = [
  { name: "862 px scene", viewport: { width: 1031, height: 900 }, full: false },
  { name: "full size", viewport: { width: 1920, height: 1080 }, full: true },
];

async function one(config, dpr) {
  refresh();
  const { browser, ctx } = await launch({ dpr, viewport: config.viewport });
  await ctx.addInitScript(() => {
    const m = (window.__fps = { on: false, stamps: [], work: [], draws: [] });
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((t) => { const a = performance.now(); try { cb(t); } finally { if (m.on) m.work.push(performance.now() - a); } });
    const tick = (t) => { if (m.on) m.stamps.push(t); raf(tick); };
    raf(tick);
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...a) { if (m.on && this.canvas?.dataset?.testid === "pixel-canvas") m.draws.push(performance.now()); return clear.apply(this, a); };
  });
  const page = await ctx.newPage();
  const { dialog, canvas } = await openWorkspace(page);
  const opened = Date.now();
  if (config.full) {
    await dialog.getByRole("button", { name: "Full size" }).click();
    await dialog.getByRole("button", { name: "Normal size" }).waitFor();
  }
  await page.mouse.move(5, 5);
  await page.waitForTimeout(4000);
  const canvasPx = await canvas.evaluate((c) => ({ w: c.width, h: c.height }));
  const canvasCss = await canvas.boundingBox();
  async function measure(ms) {
    await page.evaluate(() => { const m = window.__fps; m.stamps = []; m.work = []; m.draws = []; m.on = true; });
    await page.waitForTimeout(ms);
    return page.evaluate(() => {
      const m = window.__fps; m.on = false;
      const s = m.stamps, d = s.slice(1).map((t, i) => t - s[i]).sort((a, b) => a - b);
      const q = (list, p) => list[Math.min(list.length - 1, Math.floor(p * list.length))];
      const w = [...m.work].sort((a, b) => a - b);
      const span = s[s.length - 1] - s[0];
      // Seconds in which the scene drew more than 20 times: somebody walked.
      const perSecond = new Map();
      for (const t of m.draws) perSecond.set(Math.floor(t / 1000), (perSecond.get(Math.floor(t / 1000)) ?? 0) + 1);
      const busy = [...perSecond.values()].filter((n) => n > 20);
      return {
        seconds: +(span / 1000).toFixed(1),
        fps: +((d.length * 1000) / span).toFixed(1),
        frameMs: { p50: +q(d, 0.5).toFixed(1), p95: +q(d, 0.95).toFixed(1), max: +d[d.length - 1].toFixed(1) },
        sceneDrawsPerSecond: +((m.draws.length * 1000) / span).toFixed(1),
        secondsWithWalking: busy.length,
        drawsPerSecondWhileWalking: busy.length ? +(busy.reduce((a, b) => a + b, 0) / busy.length).toFixed(1) : null,
        callbackMs: { p50: +q(w, 0.5).toFixed(2), p95: +q(w, 0.95).toFixed(2), max: +w[w.length - 1].toFixed(2) },
      };
    });
  }
  const load0 = os.loadavg()[0];
  const seated = await measure(10_000);
  const sinceOpen = Date.now() - opened;
  if (sinceOpen < 20_000) await page.waitForTimeout(20_000 - sinceOpen);
  const wandering = await measure(WANDER_MS);
  const env = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return { dpr: window.devicePixelRatio, renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "n/a", ua: navigator.userAgent };
  });
  await browser.close();
  return { config: config.name, viewport: config.viewport, dpr, env, canvasCss, canvasPx, load1: [+load0.toFixed(1), +os.loadavg()[0].toFixed(1)], seated, wandering };
}

const rows = [];
for (const dpr of [1, 2]) {
  for (const config of CONFIGS) {
    const r = await one(config, dpr);
    rows.push(r);
    console.log(`dpr ${dpr} ${r.config}: canvas ${r.canvasPx.w}x${r.canvasPx.h} px; seated ${r.seated.fps} fps (draws ${r.seated.sceneDrawsPerSecond}/s); wandering ${r.wandering.fps} fps over ${r.wandering.seconds} s (draws ${r.wandering.sceneDrawsPerSecond}/s, ${r.wandering.secondsWithWalking} s with walking at ${r.wandering.drawsPerSecondWhileWalking}/s, callback p50 ${r.wandering.callbackMs.p50} p95 ${r.wandering.callbackMs.p95} ms); load ${r.load1.join("→")}`);
  }
}
writeFileSync(out, JSON.stringify({ cores: os.cpus().length, rows }, null, 1));
