// How long the room stays soft after a zoom stops: from the last wheel step to the first frame that copies every
// piece of the room unscaled. While the zoom moves, and until the pieces for the new scale are all made, the kept
// pictures are copied stretched. usage: PZP_BASE=... node sharp.mjs [dprs=1,2] [repeats=3]
import { launch, openWorkspace } from "./lib.mjs";
import { writeFileSync } from "node:fs";
import os from "node:os";
const dprs = (process.argv[2] ?? "1,2").split(",").map(Number), repeats = Number(process.argv[3] ?? 3);
const viewport = { width: 1920, height: 1080 };
const out = [];
for (const dpr of dprs) {
  const { browser, ctx } = await launch({ dpr, viewport, size: "full", reducedMotion: "reduce" });
  await ctx.addInitScript(() => {
    const m = (window.__sharp = { wheelAt: 0, frames: [], now: null });
    window.addEventListener("wheel", () => { m.wheelAt = performance.now(); m.frames = []; }, { capture: true, passive: true });
    const isMain = (c) => c.isConnected && c.dataset.testid === "pixel-canvas";
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (x, y, w) {
      if (isMain(this.canvas) && x === 0 && y === 0 && w >= this.canvas.width / (window.devicePixelRatio || 1) - 1) { m.now = { t: performance.now(), unscaled: 0, stretched: 0 }; m.frames.push(m.now); }
      return clear.apply(this, arguments);
    };
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (src, ...a) {
      // A kept picture of the room: a canvas that is not in the page, copied as it is (two numbers) or stretched (four).
      if (m.now && isMain(this.canvas) && src instanceof HTMLCanvasElement && !src.isConnected && src.width === src.height) { if (a.length === 2) m.now.unscaled++; else m.now.stretched++; }
      if (m.now && isMain(this.canvas) && src instanceof HTMLCanvasElement && !src.isConnected && src.width !== src.height && a.length === 4) m.now.stretched++;
      return draw.call(this, src, ...a);
    };
  });
  const page = await ctx.newPage();
  const { box } = await openWorkspace(page);
  await page.waitForTimeout(6000);
  const b = await box.boundingBox();
  const wheel = async (notches) => { for (let i = 0; i < Math.abs(notches); i++) { await page.mouse.wheel(0, notches < 0 ? -100 : 100); await page.waitForTimeout(30); } };
  // The first frame after the last wheel step that copies pieces and stretches nothing, and how many frames came before it.
  const sharpAfter = async () => {
    await page.waitForTimeout(4000);
    return page.evaluate(() => { const m = window.__sharp; const i = m.frames.findIndex((f) => f.t > m.wheelAt && f.unscaled > 0 && f.stretched === 0); return i < 0 ? null : { ms: Math.round(m.frames[i].t - m.wheelAt), softFrames: i, pieces: m.frames[i].unscaled }; });
  };
  await page.mouse.move(b.x + b.width * 0.45, b.y + b.height * 0.5);
  const cases = { "whole scene to 3 times (6 notches)": [], "3 times to the zoom limit (12 notches)": [], "one notch out from the limit": [], "six notches out from the limit": [] };
  for (let r = 0; r < repeats; r++) {
    // A repeat begins only when the 1-minute load is under 5.5 (10 minutes at most), like the frame rates.
    for (let waited = 0; os.loadavg()[0] > Number(process.env.FPS_LOAD_GATE ?? 5.5) && waited < 600; waited += 5) await page.waitForTimeout(5000);
    const load = +os.loadavg()[0].toFixed(1);
    await wheel(-6); cases["whole scene to 3 times (6 notches)"].push({ ...(await sharpAfter()), load });
    await wheel(-12); cases["3 times to the zoom limit (12 notches)"].push({ ...(await sharpAfter()), load: +os.loadavg()[0].toFixed(1) });
    await wheel(1); cases["one notch out from the limit"].push({ ...(await sharpAfter()), load: +os.loadavg()[0].toFixed(1) });
    await wheel(-1); await page.waitForTimeout(3000);
    await wheel(6); cases["six notches out from the limit"].push({ ...(await sharpAfter()), load: +os.loadavg()[0].toFixed(1) });
    await wheel(40); await page.waitForTimeout(3000);
  }
  for (const [name, runs] of Object.entries(cases)) {
    const ms = runs.map((x) => x.ms).sort((p, q) => p - q);
    console.log(`DPR ${dpr}, ${name}: sharp ${runs.map((x) => `${x.ms} ms (${x.pieces} pieces, load ${x.load})`).join(", ")}; median ${ms[Math.floor(ms.length / 2)]} ms`);
    out.push({ dpr, case: name, runs, medianMs: ms[Math.floor(ms.length / 2)] });
  }
  await browser.close();
}
writeFileSync("out/sharp.json", JSON.stringify(out, null, 1));
