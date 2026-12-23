// 20-agent frame rate at today's scene size (862 px wide) and at full size 1920x1080, DPR 1 and 2, in one session.
// Same method as docs/pixel-view-budget.md: requestAnimationFrame intervals over 10 s, idle then walking.
// usage: node fps.mjs <tag> [rounds=2]
import { launch, openWorkspace, sql, touch, caption, BASE } from "./lib.mjs";
import { writeFileSync, readFileSync } from "node:fs";
import os from "node:os";

const [, , tag = "run", roundsArg = "2"] = process.argv;
const IDEA = readFileSync(new URL("./idea.txt", import.meta.url), "utf8").trim();
const STATES = ["working", "waiting", "researching", "planning", "idle"];
const BASELINE = { Atlas: "working", Bob: "working", Marvin: "working", Homer: "working", Mario: "working", Bender: "working", Nova: "waiting", Juno: "waiting", Kepler: "waiting", Vega: "waiting", Orion: "researching", Lyra: "researching", Pixel: "researching", Echo: "researching", Sol: "planning", Iris: "planning", "Wintermute-Prime": "planning", Quill: "idle", Tycho: "idle", Zed: "idle" };
function setStates(map) {
  const rows = Object.entries(map).map(([n, s]) => `('${n}','${s}')`).join(",");
  sql(`UPDATE "AgentSession" s SET "reportedActivity"=v.act, "reportedWaitingOn"=CASE WHEN v.act='waiting' THEN 'human' ELSE NULL END, "reportedActivityAt"=now(), "lastActiveAt"=now(), "updatedAt"=now()
       FROM "Agent" a, (VALUES ${rows}) v(name,act) WHERE a.uuid=s."agentUuid" AND a.name=v.name;`);
}
const rotated = (shift) => Object.fromEntries(Object.entries(BASELINE).map(([n, s]) => [n, STATES[(STATES.indexOf(s) + shift) % STATES.length]]));
async function ping(ctx) {
  const r = await ctx.request.post(`${BASE}/api/comments`, { data: { targetType: "idea", targetUuid: IDEA, content: "ping" } });
  if (!r.ok()) throw new Error(`ping ${r.status()}`);
}

// The 862 px scene is the normal window in a 1031 px wide browser: 90% of 1031 less the padding, borders and scrollbar gutters.
const CONFIGS = [
  { name: "862 px scene (today's size)", viewport: { width: 1031, height: 900 }, size: "normal" },
  { name: "full size 1920x1080", viewport: { width: 1920, height: 1080 }, size: "full" },
];

async function one(config, dpr, control = false) {
  setStates(BASELINE);
  touch();
  // Overlay scrollbars, as in the earlier runs, so the 862 px width is exact.
  const { browser, ctx } = await launch({ dpr, viewport: config.viewport, size: config.size, scrollbars: "overlay" });
  await ctx.addInitScript(() => {
    const m = (window.__fps = { on: false, stamps: [], work: [], draws: 0 });
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((t) => { const a = performance.now(); try { cb(t); } finally { if (m.on) m.work.push(performance.now() - a); } });
    const tick = (t) => { if (m.on) m.stamps.push(t); raf(tick); };
    raf(tick);
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...a) { if (m.on && this.canvas?.dataset?.testid === "pixel-canvas") m.draws++; return clear.apply(this, a); };
  });
  const page = await ctx.newPage();
  let canvasCss = null, cap = "", canvasPx = null;
  if (control) await page.goto(`${BASE}/projects`, { waitUntil: "networkidle" });
  else {
    const { dialog, canvas } = await openWorkspace(page);
    await page.waitForTimeout(7000);
    canvasCss = await canvas.boundingBox();
    canvasPx = await canvas.evaluate((c) => ({ w: c.width, h: c.height }));
    cap = await caption(dialog);
  }
  async function measure(ms) {
    await page.evaluate(() => { const m = window.__fps; m.stamps = []; m.work = []; m.draws = 0; m.on = true; });
    await page.waitForTimeout(ms);
    return page.evaluate(() => {
      const m = window.__fps; m.on = false;
      const s = m.stamps, d = s.slice(1).map((t, i) => t - s[i]).sort((a, b) => a - b);
      const q = (list, p) => list[Math.min(list.length - 1, Math.floor(p * list.length))];
      const w = [...m.work].sort((a, b) => a - b);
      const span = s[s.length - 1] - s[0];
      return { fps: +((d.length * 1000) / span).toFixed(1), frames: d.length, frameMs: { p50: +q(d, 0.5).toFixed(1), p95: +q(d, 0.95).toFixed(1), max: +d[d.length - 1].toFixed(1) }, sceneDrawsPerSecond: +((m.draws * 1000) / span).toFixed(1), callbackMs: w.length ? { p50: +q(w, 0.5).toFixed(2), p95: +q(w, 0.95).toFixed(2) } : null };
    });
  }
  const env = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return { dpr: window.devicePixelRatio, renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "n/a", ua: navigator.userAgent };
  });
  const load0 = os.loadavg()[0];
  const idle = await measure(10_000);
  let walking = null;
  if (!control) {
    let shift = 1;
    setStates(rotated(shift));
    await ping(ctx);
    await page.waitForTimeout(2000);
    const timer = setInterval(() => { shift++; setStates(rotated(shift)); void ping(ctx).catch(() => {}); }, 3500);
    walking = await measure(10_000);
    clearInterval(timer);
  }
  await browser.close();
  setStates(BASELINE);
  return { config: control ? "control: projects page, no scene" : config.name, viewport: config.viewport, dpr, env, caption: cap, canvasCss, canvasPx, load1: [+load0.toFixed(1), +os.loadavg()[0].toFixed(1)], idle, walking };
}

const rows = [];
for (let round = 1; round <= Number(roundsArg); round++) {
  for (const dpr of [1, 2]) {
    rows.push({ round, ...(await one(CONFIGS[0], dpr, true)) });
    for (const config of CONFIGS) {
      const r = { round, ...(await one(config, dpr)) };
      rows.push(r);
      console.log(`round ${round} dpr ${dpr} ${r.config}: canvas ${r.canvasCss?.width}x${r.canvasCss?.height} css, ${r.canvasPx?.w}x${r.canvasPx?.h} px; idle ${r.idle.fps} fps (draws ${r.idle.sceneDrawsPerSecond}/s), walking ${r.walking?.fps} fps (draws ${r.walking?.sceneDrawsPerSecond}/s); load ${r.load1.join("→")}`);
    }
  }
}
writeFileSync(`out/fps-${tag}.json`, JSON.stringify({ cores: os.cpus().length, rows }, null, 1));
for (const r of rows.filter((x) => x.config.startsWith("control"))) console.log(`round ${r.round} dpr ${r.dpr} control: ${r.idle.fps} fps; load ${r.load1.join("→")}`);
