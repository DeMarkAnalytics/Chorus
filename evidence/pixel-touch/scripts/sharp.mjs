// How long the room stays soft after a pinch stops: from the last move of a finger to the first frame that copies
// every piece of the room unscaled. While the zoom moves, and until the pieces for the new scale are all made, the
// kept pictures are copied stretched. Method of pzp sharp.mjs (the mouse build), with fingers for the wheel.
// usage: node sharp.mjs [sessions=phone@3,tablet@2,tablet@3] [repeats=3]
import { launch, openWorkspace, touch } from "./lib.mjs";
import { DEVICES } from "./touchlib.mjs";
import { writeFileSync } from "node:fs";
import os from "node:os";
const sessions = (process.argv[2] ?? "phone@3,tablet@2,tablet@3").split(",").map((s) => s.split("@")), repeats = Number(process.argv[3] ?? 3);
const out = [];
for (const [device, dprText] of sessions) {
  const dpr = Number(dprText);
  touch();
  const { browser, ctx } = await launch({ dpr, viewport: DEVICES[device].viewport, mobile: true, size: "full", reducedMotion: "reduce" });
  await ctx.addInitScript(() => {
    const m = (window.__sharp = { moveAt: 0, frames: [], now: null });
    window.addEventListener("pointermove", (e) => { if (e.pointerType === "touch") { m.moveAt = performance.now(); m.frames = []; } }, { capture: true, passive: true });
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
    // Two fingers around the middle of the scene that go from one distance to another in 12 frames, one move of
    // each per frame, and come up.
    window.__pinch = async (from, to) => {
      const box = document.querySelector('[data-slot="pixel-scene"]');
      const r = box.getBoundingClientRect();
      const cx = r.left + r.width * 0.5, cy = r.top + r.height * 0.5;
      const finger = (type, id, x) => box.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", isPrimary: id === 11, button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: cy, bubbles: true, cancelable: true }));
      finger("pointerdown", 11, cx - from / 2);
      finger("pointerdown", 12, cx + from / 2);
      for (let i = 1; i <= 12; i++) {
        const d = from * Math.pow(to / from, i / 12);
        finger("pointermove", 11, cx - d / 2);
        finger("pointermove", 12, cx + d / 2);
        await new Promise((done) => requestAnimationFrame(done));
      }
      finger("pointerup", 11, cx - to / 2);
      finger("pointerup", 12, cx + to / 2);
    };
  });
  const page = await ctx.newPage();
  await openWorkspace(page);
  await page.waitForTimeout(6000);
  // The first frame after the last move that copies pieces and stretches nothing, and how many frames came before it.
  const sharpAfter = async () => {
    await page.waitForTimeout(5000);
    return page.evaluate(() => { const m = window.__sharp; const i = m.frames.findIndex((f) => f.t > m.moveAt && f.unscaled > 0 && f.stretched === 0); return i < 0 ? { ms: null, frames: m.frames.length, last: m.frames[m.frames.length - 1] } : { ms: Math.round(m.frames[i].t - m.moveAt), softFrames: i, pieces: m.frames[i].unscaled }; });
  };
  const pinch = (from, to) => page.evaluate(([a, b]) => window.__pinch(a, b), [from, to]);
  const whole = async () => { await page.evaluate(() => { const box = document.querySelector('[data-slot="pixel-scene"]'); box.focus(); box.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true })); }); await page.waitForTimeout(3000); };
  const cases = { "from the whole scene to 3 times": [], "from 3 times to the zoom limit": [], "a little out from the limit (to 0.83 of it)": [], "out from the limit to a third of it": [] };
  for (let r = 0; r < repeats; r++) {
    // A repeat begins only when the 1-minute load is under 5.5 (10 minutes at most), like the frame rates.
    for (let waited = 0; os.loadavg()[0] > Number(process.env.FPS_LOAD_GATE ?? 5.5) && waited < 600; waited += 5) await page.waitForTimeout(5000);
    const load = () => +os.loadavg()[0].toFixed(1);
    touch();
    await pinch(40, 120); cases["from the whole scene to 3 times"].push({ ...(await sharpAfter()), load: load() });
    await pinch(20, 400); cases["from 3 times to the zoom limit"].push({ ...(await sharpAfter()), load: load() });
    await pinch(120, 100); cases["a little out from the limit (to 0.83 of it)"].push({ ...(await sharpAfter()), load: load() });
    await pinch(100, 120); await page.waitForTimeout(3000);
    await pinch(120, 40); cases["out from the limit to a third of it"].push({ ...(await sharpAfter()), load: load() });
    await whole();
  }
  for (const [name, runs] of Object.entries(cases)) {
    const ms = runs.map((x) => x.ms).sort((p, q) => p - q);
    console.log(`${device} DPR ${dpr}, ${name}: sharp ${runs.map((x) => `${x.ms} ms (${x.pieces} pieces, ${x.softFrames} soft frames, load ${x.load})`).join(", ")}; median ${ms[Math.floor(ms.length / 2)]} ms`);
    out.push({ device, dpr, case: name, runs, medianMs: ms[Math.floor(ms.length / 2)] });
  }
  await browser.close();
  writeFileSync(new URL("./out/sharp.json", import.meta.url).pathname, JSON.stringify(out, null, 1));
}
