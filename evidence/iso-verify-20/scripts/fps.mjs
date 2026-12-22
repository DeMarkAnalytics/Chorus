// FPS over 10 s with 20 agents: idle (activity loops only) and walking (all 20 changing zone).
// usage: node fps.mjs <dpr> [headed] [uncapped]
import { launch, openWorkspace, watchConsole, caption, touch, setStates, ping, BASELINE, rotated } from "./lib.mjs";
import { writeFileSync } from "node:fs";

const [, , dprArg = "1", ...flags] = process.argv;
const dpr = Number(dprArg);
const headed = flags.includes("headed");
const uncapped = flags.includes("uncapped");
const args = [...(uncapped ? ["--disable-frame-rate-limit", "--disable-gpu-vsync"] : []), ...(process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(" ") : [])];
setStates(BASELINE);
touch();
const { browser, ctx } = await launch({ dpr, headless: !headed, args });
await ctx.addInitScript(() => {
  // Frame times from requestAnimationFrame, the time spent inside its callbacks, and scene draws (one clearRect each).
  const m = (window.__fps = { on: false, stamps: [], work: [], draws: 0 });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf((t) => {
    const a = performance.now();
    try { cb(t); } finally { if (m.on) { m.work.push(performance.now() - a); } }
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
const log = watchConsole(page);
const { dialog, canvas } = await openWorkspace(page);
await page.waitForTimeout(7000);

async function measure(ms) {
  await page.evaluate(() => { const m = window.__fps; m.stamps = []; m.work = []; m.draws = 0; m.on = true; });
  await page.waitForTimeout(ms);
  return page.evaluate(() => {
    const m = window.__fps;
    m.on = false;
    const s = m.stamps;
    const d = s.slice(1).map((t, i) => t - s[i]).sort((a, b) => a - b);
    const q = (list, p) => list[Math.min(list.length - 1, Math.floor(p * list.length))];
    const w = [...m.work].sort((a, b) => a - b);
    const span = s[s.length - 1] - s[0];
    return {
      seconds: +(span / 1000).toFixed(2),
      frames: d.length,
      fps: +((d.length * 1000) / span).toFixed(1),
      frameMs: { p50: +q(d, 0.5).toFixed(1), p95: +q(d, 0.95).toFixed(1), p99: +q(d, 0.99).toFixed(1), max: +d[d.length - 1].toFixed(1) },
      over20ms: d.filter((x) => x > 20).length,
      over33ms: d.filter((x) => x > 33.4).length,
      sceneDraws: m.draws,
      drawsPerSecond: +((m.draws * 1000) / span).toFixed(1),
      callbackMs: { p50: +q(w, 0.5).toFixed(2), p95: +q(w, 0.95).toFixed(2), max: +w[w.length - 1].toFixed(2), total: +w.reduce((a, b) => a + b, 0).toFixed(0) },
    };
  });
}

const env = await page.evaluate(() => {
  const gl = document.createElement("canvas").getContext("webgl");
  const ext = gl?.getExtension("WEBGL_debug_renderer_info");
  return { dpr: window.devicePixelRatio, renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "n/a", ua: navigator.userAgent, cores: navigator.hardwareConcurrency };
});
const box = await canvas.boundingBox();

const idle = await measure(10_000);

// Walking: all 20 agents change zone; another change every 3.5 s keeps them walking through the window.
let shift = 1;
setStates(rotated(shift));
await ping(ctx);
await page.waitForTimeout(2000);
const timer = setInterval(() => { shift++; setStates(rotated(shift)); void ping(ctx); }, 3500);
const walking = await measure(10_000);
clearInterval(timer);

const result = { mode: `${headed ? "headed" : "headless"}${uncapped ? " uncapped" : ""}`, env, canvasCss: box, caption: await caption(dialog), idle, walking, console: log };
writeFileSync(`out/fps-${dpr}x-${headed ? "headed" : "headless"}${uncapped ? "-uncapped" : ""}${process.env.RUN_TAG ?? ""}.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 1));
await browser.close();
setStates(BASELINE);
