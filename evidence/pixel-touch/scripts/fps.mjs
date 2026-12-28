// NFR-2: frame rate of pinching and dragging with fingers against walking agents with the whole scene showing.
// Simulated phone (390 x 844) and tablet (820 x 1180), full size, 20 agents, one browser session per device and
// pixel ratio, three repeats of each case in turn. Method and load rule of docs/pixel-view-budget.md ("Zooming and
// moving the scene"): requestAnimationFrame intervals over 10 s, a case begins at a 1-minute load of 5.5 or lower.
// usage: node fps.mjs <tag> [repeats=3] [sessions=phone@3,tablet@2,tablet@3]
import { launch, openWorkspace, sql, touch, BASE } from "./lib.mjs";
import { DEVICES } from "./touchlib.mjs";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import os from "node:os";

const [, , tag = "run", repeatsArg = "3", sessionsArg = "phone@3,tablet@2,tablet@3"] = process.argv;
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

async function session(device, dpr) {
  setStates(BASELINE);
  touch();
  const { browser, ctx } = await launch({ dpr, viewport: DEVICES[device].viewport, mobile: true, size: "full" });
  await ctx.addInitScript(() => {
    const m = (window.__fps = { on: false, stamps: [], work: [], draws: 0, input: null, n: 0 });
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((t) => { const a = performance.now(); try { cb(t); } finally { if (m.on) m.work.push(performance.now() - a); } });
    // The fingers' moves of one frame, sent before the scene's own frame callback runs, so every frame draws a new camera.
    const tick = (t) => { if (m.on) m.stamps.push(t); if (m.input) m.input(m.n++); raf(tick); };
    raf(tick);
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...a) { if (m.on && this.canvas?.dataset?.testid === "pixel-canvas") m.draws++; return clear.apply(this, a); };
    // A finger's event on the scene box, as the browser makes one of a touch.
    window.__finger = (type, id, x, y) => document.querySelector('[data-slot="pixel-scene"]').dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", isPrimary: id === 11, button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  });
  const page = await ctx.newPage();
  const { canvas } = await openWorkspace(page);
  await page.waitForTimeout(7000);
  const env = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    const box = document.querySelector('[data-slot="pixel-scene"]').getBoundingClientRect();
    return { dpr: window.devicePixelRatio, renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "n/a", ua: navigator.userAgent, box: { w: box.width, h: box.height }, coarse: matchMedia("(pointer: coarse)").matches };
  });
  const canvasWhole = await canvas.evaluate((c) => ({ w: c.width, h: c.height }));
  let canvasZoomed = null;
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
  // Fingers up, and back to the whole scene.
  const stopInput = () => page.evaluate(() => {
    const m = window.__fps; m.input = null;
    for (const id of [11, 12]) window.__finger("pointerup", id, 0, 0);
    const box = document.querySelector('[data-slot="pixel-scene"]');
    box.focus();
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }));
  });
  // To the zoom limit with two fingers, then both up.
  const toLimit = () => page.evaluate(async () => {
    const r = document.querySelector('[data-slot="pixel-scene"]').getBoundingClientRect();
    const cx = r.left + r.width * 0.5, cy = r.top + r.height * 0.5;
    window.__finger("pointerdown", 11, cx - 10, cy);
    window.__finger("pointerdown", 12, cx + 10, cy);
    for (let i = 1; i <= 30; i++) {
      window.__finger("pointermove", 11, cx - 10 - 10 * i, cy);
      window.__finger("pointermove", 12, cx + 10 + 10 * i, cy);
      await new Promise((done) => requestAnimationFrame(done));
    }
    window.__finger("pointerup", 11, cx - 310, cy);
    window.__finger("pointerup", 12, cx + 310, cy);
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
    // Two fingers that move on every frame: 45 frames apart (from 30 px to 300 px between them, which is past the
    // zoom limit from the whole scene), then 45 frames together again, and so on. One move of each finger per frame.
    pinching: async () => {
      await page.evaluate(() => {
        const m = window.__fps; m.n = 0;
        const r = document.querySelector('[data-slot="pixel-scene"]').getBoundingClientRect();
        const cx = r.left + r.width * 0.45, cy = r.top + r.height * 0.5;
        const wave = (n) => { const t = n % 90; return t <= 45 ? t : 90 - t; };
        const half = (n) => 15 * Math.pow(10, wave(n) / 45);
        window.__finger("pointerdown", 11, cx - half(0), cy);
        window.__finger("pointerdown", 12, cx + half(0), cy);
        m.input = (n) => { window.__finger("pointermove", 11, cx - half(n), cy); window.__finger("pointermove", 12, cx + half(n), cy); };
      });
      await page.waitForTimeout(500);
      const r = await measure(10_000);
      await stopInput();
      await page.waitForTimeout(1500);
      return r;
    },
    // At the zoom limit, one finger that moves 16 to 24 px on every frame, round an ellipse 240 px wide and 160 px high.
    dragging: async () => {
      await toLimit();
      await page.waitForTimeout(600);
      canvasZoomed ??= await canvas.evaluate((c) => ({ w: c.width, h: c.height }));
      await page.evaluate(() => {
        const m = window.__fps; m.n = 0;
        const r = document.querySelector('[data-slot="pixel-scene"]').getBoundingClientRect();
        const cx = r.left + r.width * 0.5, cy = r.top + r.height * 0.5;
        const at = (n) => [cx + 120 * Math.cos(n / 5), cy + 80 * Math.sin(n / 5)];
        window.__finger("pointerdown", 11, ...at(0));
        m.input = (n) => window.__finger("pointermove", 11, ...at(n));
      });
      await page.waitForTimeout(500);
      const r = await measure(10_000);
      await stopInput();
      await page.waitForTimeout(1500);
      return r;
    },
    // At the zoom limit, one finger that moves 24 px on every frame along a line, 1000 px to each side and back: past
    // the pieces that are kept around the view, so columns of pieces come into view and are drawn.
    sweeping: async () => {
      await toLimit();
      await page.waitForTimeout(600);
      await page.evaluate(() => {
        const m = window.__fps; m.n = 0;
        const r = document.querySelector('[data-slot="pixel-scene"]').getBoundingClientRect();
        const cx = r.left + r.width * 0.5, cy = r.top + r.height * 0.5;
        const span = 1000, step = 24, period = (4 * span) / step;
        const wave = (n) => { const t = ((n % period) + period) % period, q = period / 4; return t < q ? t * step : t < 3 * q ? (2 * q - t) * step : (t - 4 * q) * step; };
        window.__finger("pointerdown", 11, cx, cy);
        m.input = (n) => window.__finger("pointermove", 11, cx + wave(n), cy);
      });
      await page.waitForTimeout(500);
      const r = await measure(10_000);
      await stopInput();
      await page.waitForTimeout(1500);
      return r;
    },
  };
  // What the cases do to the scene, once, before anything is measured: a case that moved nothing would measure nothing.
  const scaleNow = () => page.evaluate(() => { const b = [...document.querySelectorAll('[data-slot="pixel-scene"] button')].map((x) => x.getAttribute("aria-disabled")); return b; });
  const sanity = {};
  console.log(`${device} dpr ${dpr}: open, box ${env.box.w}x${env.box.h}, canvas ${canvasWhole.w}x${canvasWhole.h}, load ${os.loadavg()[0].toFixed(1)}`);
  if (process.env.FPS_SANITY !== "0") {
    await toLimit();
    await page.waitForTimeout(600);
    sanity.atLimit = await scaleNow();
    await stopInput();
    await page.waitForTimeout(1200);
    sanity.wholeAgain = await scaleNow();
    console.log(`${device} dpr ${dpr}: buttons disabled at the limit ${sanity.atLimit}, back at the whole scene ${sanity.wholeAgain}`);
  }
  const rows = [], discarded = [];
  for (let repeat = 1; repeat <= Number(repeatsArg); repeat++) for (const name of (process.env.FPS_CASES ?? "walking,pinching,dragging,sweeping").split(",")) {
    // Another container's work on this host changes the result by a third or more: each case waits for a quiet host.
    const gate = Number(process.env.FPS_LOAD_GATE ?? 5.5);
    let waited = 0;
    while (os.loadavg()[0] > gate && waited < Number(process.env.FPS_GATE_WAIT_S ?? 600)) { await page.waitForTimeout(5000); waited += 5; if (waited % 60 === 0) console.log(`  waiting for a quiet host: load ${os.loadavg()[0].toFixed(1)} after ${waited} s`); }
    let loadBefore = Number(os.loadavg()[0].toFixed(1));
    // A reported activity counts for 15 minutes, and the waits for a quiet host can take longer than that.
    touch();
    let r = await cases[name]();
    // A case during which the load rose past the gate by more than 2.5 is not counted: it is printed with its rate,
    // kept in the result file under "discarded", and run again after the wait. The rule looks at the load only.
    for (let tries = 0; os.loadavg()[0] > gate + 2.5 && tries < 6; tries++) {
      const after = Number(os.loadavg()[0].toFixed(1));
      console.log(`${device} dpr ${dpr} repeat ${repeat} ${name}: DISCARDED, load ${loadBefore} before and ${after} after; it gave ${r.fps} fps`);
      discarded.push({ device, dpr, repeat, case: name, loadBefore, loadAfter: after, fps: r.fps });
      let again = 0;
      while (os.loadavg()[0] > gate && again < Number(process.env.FPS_GATE_WAIT_S ?? 600)) { await page.waitForTimeout(5000); again += 5; }
      waited += again;
      loadBefore = Number(os.loadavg()[0].toFixed(1));
      touch();
      r = await cases[name]();
    }
    rows.push({ device, dpr, repeat, case: name, loadBefore, loadAfter: Number(os.loadavg()[0].toFixed(1)), waitedS: waited, at: new Date().toISOString(), ...r });
    console.log(`${device} dpr ${dpr} repeat ${repeat} ${name}: ${r.fps} fps, draws ${r.drawsPerSecond}/s, frame p50 ${r.frameMs.p50} p95 ${r.frameMs.p95} ms, callback p50 ${r.callbackMs.p50} p95 ${r.callbackMs.p95} ms, load ${loadBefore} before, ${r.load1} during${waited ? `, waited ${waited} s` : ""}`);
  }
  await browser.close();
  return { device, dpr, env, canvasWhole, canvasZoomed, sanity, rows, discarded };
}

const out = [];
for (const [device, dprText] of sessionsArg.split(",").map((s) => s.split("@"))) {
  const s = await session(device, Number(dprText));
  out.push(s);
  // After every session, so that a stop during a later one keeps the finished ones.
  mkdirSync(new URL("./out", import.meta.url).pathname, { recursive: true });
  writeFileSync(new URL(`./out/fps-${tag}.json`, import.meta.url).pathname, JSON.stringify({ cores: os.cpus().length, sessions: out }, null, 1));
  const med = (name) => median(s.rows.filter((r) => r.case === name).map((r) => r.fps));
  const w = med("walking");
  const pct = (name) => (Number.isFinite(med(name)) ? `${med(name)} (${((med(name) / w) * 100).toFixed(0)}%)` : "not run");
  console.log(`${device} dpr ${s.dpr} box ${s.env.box.w}x${s.env.box.h} canvas ${s.canvasWhole.w}x${s.canvasWhole.h} whole, ${s.canvasZoomed?.w}x${s.canvasZoomed?.h} zoomed; sanity ${JSON.stringify(s.sanity)}: medians walking ${w}, pinching ${pct("pinching")}, dragging ${pct("dragging")}, dragging across the room ${pct("sweeping")}; ${s.env.renderer}`);
}
