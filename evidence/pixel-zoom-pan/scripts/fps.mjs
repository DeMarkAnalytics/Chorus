// NFR-3: frame rate of zooming and dragging against walking agents with the whole scene showing.
// Full size at 1920x1080, 20 agents, DPR 1 and 2, one browser session per DPR, three repeats of each case in turn.
// Method of docs/pixel-view-budget.md: requestAnimationFrame intervals over 10 s.
// usage: node fps.mjs <tag> [repeats=3] [dprs=1,2]
import { launch, openWorkspace, sql, touch, BASE } from "./lib.mjs";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import os from "node:os";

const [, , tag = "run", repeatsArg = "3", dprArg = "1,2"] = process.argv;
const IDEA = readFileSync(new URL("./idea.txt", import.meta.url), "utf8").trim();
const STATES = ["working", "waiting", "researching", "planning", "idle"];
const BASELINE = { Tamsin: "working", Basil: "working", Juniper: "working", Marlow: "working", Lumen: "working", Atlas: "working", Quill: "working", Sable: "working", Orion: "waiting", Nova: "waiting", Hazel: "waiting", Indigo: "waiting", Wren: "researching", Fig: "researching", Clover: "researching", Vesper: "planning", Rook: "planning", Piper: "planning", Ember: "idle", Onyx: "idle" };
function setStates(map) {
  const rows = Object.entries(map).map(([n, s]) => `('${n}','${s}')`).join(",");
  sql(`UPDATE "AgentSession" s SET "reportedActivity"=v.act, "reportedWaitingOn"=CASE WHEN v.act='waiting' THEN 'human' ELSE NULL END, "reportedActivityAt"=now(), "lastActiveAt"=now(), "updatedAt"=now()
       FROM "Agent" a, (VALUES ${rows}) v(name,act) WHERE a.uuid=s."agentUuid" AND a.name=v.name;`);
}
const rotated = (shift) => Object.fromEntries(Object.entries(BASELINE).map(([n, s]) => [n, STATES[(STATES.indexOf(s) + shift) % STATES.length]]));
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

async function session(dpr) {
  setStates(BASELINE);
  touch();
  const { browser, ctx } = await launch({ dpr, viewport: { width: 1920, height: 1080 }, size: "full" });
  await ctx.addInitScript(() => {
    const m = (window.__fps = { on: false, stamps: [], work: [], draws: 0, input: null, n: 0 });
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((t) => { const a = performance.now(); try { cb(t); } finally { if (m.on) m.work.push(performance.now() - a); } });
    // One input per frame, sent before the scene's own frame callback runs, so every frame draws a new camera.
    const tick = (t) => { if (m.on) m.stamps.push(t); if (m.input) m.input(m.n++); raf(tick); };
    raf(tick);
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...a) { if (m.on && this.canvas?.dataset?.testid === "pixel-canvas") m.draws++; return clear.apply(this, a); };
  });
  const page = await ctx.newPage();
  const { canvas } = await openWorkspace(page);
  await page.waitForTimeout(7000);
  const env = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return { dpr: window.devicePixelRatio, renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "n/a", ua: navigator.userAgent };
  });
  const canvasPx = await canvas.evaluate((c) => ({ w: c.width, h: c.height }));
  async function measure(ms) {
    await page.evaluate(() => { const m = window.__fps; m.stamps = []; m.work = []; m.draws = 0; m.on = true; });
    const load0 = os.loadavg()[0];
    await page.waitForTimeout(ms);
    const r = await page.evaluate(() => {
      const m = window.__fps; m.on = false;
      const s = m.stamps, d = s.slice(1).map((t, i) => t - s[i]).sort((a, b) => a - b);
      const q = (list, p) => list[Math.min(list.length - 1, Math.floor(p * list.length))];
      const w = [...m.work].sort((a, b) => a - b);
      const span = s[s.length - 1] - s[0];
      return { fps: +((d.length * 1000) / span).toFixed(1), frameMs: { p50: +q(d, 0.5).toFixed(1), p95: +q(d, 0.95).toFixed(1), max: +d[d.length - 1].toFixed(1) }, drawsPerSecond: +((m.draws * 1000) / span).toFixed(1), callbackMs: { p50: +q(w, 0.5).toFixed(2), p95: +q(w, 0.95).toFixed(2) } };
    });
    return { ...r, load1: +((load0 + os.loadavg()[0]) / 2).toFixed(1) };
  }
  const stopInput = () => page.evaluate(() => {
    const m = window.__fps; m.input = null;
    const c = document.querySelector('[data-testid="pixel-canvas"]');
    c.dispatchEvent(new PointerEvent("pointerup", { pointerId: 7, pointerType: "mouse", button: 0, clientX: 800, clientY: 500, bubbles: true }));
    const box = document.querySelector('[data-slot="pixel-scene"]');
    box.focus();
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }));
  });
  const cases = {
    // Agents change zones every 3.5 s, so somebody walks all the time and the scene draws every frame.
    walking: async () => {
      let shift = 1;
      setStates(rotated(shift));
      await ctx.request.post(`${BASE}/api/comments`, { data: { targetType: "idea", targetUuid: IDEA, content: "ping" } });
      await page.waitForTimeout(2000);
      const timer = setInterval(() => { shift++; setStates(rotated(shift)); void ctx.request.post(`${BASE}/api/comments`, { data: { targetType: "idea", targetUuid: IDEA, content: "ping" } }).catch(() => {}); }, 3500);
      const r = await measure(10_000);
      clearInterval(timer);
      setStates(BASELINE);
      await ctx.request.post(`${BASE}/api/comments`, { data: { targetType: "idea", targetUuid: IDEA, content: "ping" } });
      await page.waitForTimeout(6000);
      return r;
    },
    // A wheel movement on every frame: 45 frames in (whole scene to the limit), 45 frames out.
    zooming: async () => {
      await page.evaluate(() => {
        const m = window.__fps; m.n = 0;
        const box = document.querySelector('[data-slot="pixel-scene"]');
        const r = box.getBoundingClientRect();
        m.input = (n) => box.dispatchEvent(new WheelEvent("wheel", { deltaY: Math.floor(n / 45) % 2 === 0 ? -11 : 11, clientX: r.left + r.width * 0.45, clientY: r.top + r.height * 0.5, bubbles: true, cancelable: true }));
      });
      await page.waitForTimeout(500);
      const r = await measure(10_000);
      await stopInput();
      await page.waitForTimeout(1500);
      return r;
    },
    // At the zoom limit, a pressed pointer that moves 24 px on every frame, round a circle.
    dragging: async () => {
      await page.evaluate(() => {
        const m = window.__fps; m.n = 0;
        const box = document.querySelector('[data-slot="pixel-scene"]');
        const c = document.querySelector('[data-testid="pixel-canvas"]');
        const r = box.getBoundingClientRect();
        const cx = r.left + r.width * 0.45, cy = r.top + r.height * 0.5;
        for (let i = 0; i < 40; i++) box.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, clientX: cx, clientY: cy, bubbles: true, cancelable: true }));
        const at = (n) => ({ pointerId: 7, pointerType: "mouse", button: 0, buttons: 1, clientX: cx + 240 * Math.cos(n / 10), clientY: cy + 160 * Math.sin(n / 10), bubbles: true });
        c.dispatchEvent(new PointerEvent("pointerdown", at(0)));
        m.input = (n) => c.dispatchEvent(new PointerEvent("pointermove", at(n)));
      });
      await page.waitForTimeout(500);
      const r = await measure(10_000);
      await stopInput();
      await page.waitForTimeout(1500);
      return r;
    },
    // At the zoom limit, a pressed pointer that moves 24 px on every frame along a line, 1000 px to each side and back.
    // The circle above stays within the pieces that are kept around the view, so after its first round it only copies.
    // This one goes past them: every 256 px a column of pieces comes into view and is drawn, and those left far
    // behind are let go and drawn again on the way back.
    sweeping: async () => {
      await page.evaluate(() => {
        const m = window.__fps; m.n = 0;
        const box = document.querySelector('[data-slot="pixel-scene"]');
        const c = document.querySelector('[data-testid="pixel-canvas"]');
        const r = box.getBoundingClientRect();
        const cx = r.left + r.width * 0.45, cy = r.top + r.height * 0.5;
        for (let i = 0; i < 40; i++) box.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, clientX: cx, clientY: cy, bubbles: true, cancelable: true }));
        // A triangle wave: 0 -> 1000 -> -1000 -> 0, 24 px a frame.
        const span = 1000, step = 24, period = (4 * span) / step;
        const wave = (n) => { const t = ((n % period) + period) % period, q = period / 4; return t < q ? t * step : t < 3 * q ? (2 * q - t) * step : (t - 4 * q) * step; };
        const at = (n) => ({ pointerId: 7, pointerType: "mouse", button: 0, buttons: 1, clientX: cx + wave(n), clientY: cy, bubbles: true });
        c.dispatchEvent(new PointerEvent("pointerdown", at(0)));
        m.input = (n) => c.dispatchEvent(new PointerEvent("pointermove", at(n)));
      });
      await page.waitForTimeout(500);
      const r = await measure(10_000);
      await stopInput();
      await page.waitForTimeout(1500);
      return r;
    },
  };
  const rows = [], discarded = [];
  for (let repeat = 1; repeat <= Number(repeatsArg); repeat++) for (const name of (process.env.FPS_CASES ?? "walking,zooming,dragging,sweeping").split(",")) {
    // Another container's work on this host changes the result by a third or more: each case waits for a quiet host.
    const gate = Number(process.env.FPS_LOAD_GATE ?? 5.5);
    let waited = 0;
    while (os.loadavg()[0] > gate && waited < Number(process.env.FPS_GATE_WAIT_S ?? 600)) { await page.waitForTimeout(5000); waited += 5; }
    let loadBefore = Number(os.loadavg()[0].toFixed(1));
    // A reported activity counts for 15 minutes, and the waits for a quiet host can take longer than that.
    touch();
    let r = await cases[name]();
    // A case during which the load rose past the gate by more than 2.5 is not counted: it is printed with its rate,
    // kept in the result file under "discarded", and run again after the wait. The rule looks at the load only.
    for (let tries = 0; os.loadavg()[0] > gate + 2.5 && tries < 6; tries++) {
      const after = Number(os.loadavg()[0].toFixed(1));
      console.log(`dpr ${dpr} repeat ${repeat} ${name}: DISCARDED, load ${loadBefore} before and ${after} after; it gave ${r.fps} fps`);
      discarded.push({ dpr, repeat, case: name, loadBefore, loadAfter: after, fps: r.fps });
      let again = 0;
      while (os.loadavg()[0] > gate && again < Number(process.env.FPS_GATE_WAIT_S ?? 600)) { await page.waitForTimeout(5000); again += 5; }
      waited += again;
      loadBefore = Number(os.loadavg()[0].toFixed(1));
      touch();
      r = await cases[name]();
    }
    rows.push({ dpr, repeat, case: name, loadBefore, loadAfter: Number(os.loadavg()[0].toFixed(1)), waitedS: waited, ...r });
    console.log(`dpr ${dpr} repeat ${repeat} ${name}: ${r.fps} fps, draws ${r.drawsPerSecond}/s, frame p50 ${r.frameMs.p50} p95 ${r.frameMs.p95} ms, callback p50 ${r.callbackMs.p50} p95 ${r.callbackMs.p95} ms, load ${loadBefore} before, ${r.load1} during${waited ? `, waited ${waited} s` : ""}`);
  }
  await browser.close();
  return { dpr, env, canvasPx, rows, discarded };
}

const out = [];
for (const dpr of dprArg.split(",").map(Number)) {
  const s = await session(dpr);
  out.push(s);
  // After every session, so that a stop during a later one keeps the finished ones.
  mkdirSync("out", { recursive: true });
  writeFileSync(`out/fps-${tag}.json`, JSON.stringify({ cores: os.cpus().length, sessions: out }, null, 1));
  const med = (name) => median(s.rows.filter((r) => r.case === name).map((r) => r.fps));
  const w = med("walking");
  console.log(`dpr ${dpr} canvas ${s.canvasPx.w}x${s.canvasPx.h}: medians walking ${w}, zooming ${med("zooming")} (${((med("zooming") / w) * 100).toFixed(0)}%), dragging ${med("dragging")} (${((med("dragging") / w) * 100).toFixed(0)}%), dragging across the room ${med("sweeping")} (${((med("sweeping") / w) * 100).toFixed(0)}%); ${s.env.renderer}`);
}

