// Mouse behaviour of one build, written down so that two builds can be compared (task 840c4a4e, review loop round 2).
// 1. The cursor the pointer shows on a grid over the scene box, in four states.
// 2. What a press at one kind of place that is released at another does: who is selected, did the scene move, who got
//    the click.
// usage: PTOUCH_BASE=http://localhost:8765 node mdiff.mjs <full|normal> <out.json> [cursor] [press]
import { launch, openWorkspace, touch, PROBE2, frame, camera, selected, pick } from "./lib.mjs";
import { writeFileSync } from "node:fs";

const [, , size = "full", out = "out/mdiff.json", ...only] = process.argv;
const want = (part) => only.length === 0 || only.includes(part);
// "tall": a full-size window that is higher than the room needs, so the scene box has empty space above and below it.
const viewport = size === "full" ? { width: 1920, height: 1080 } : size === "tall" ? { width: 1000, height: 1000 } : { width: 1440, height: 900 };
const windowSize = size === "normal" ? "normal" : "full";
const near = (a, b, tol = 1.5) => Math.abs(a - b) <= tol;
const result = { base: process.env.PTOUCH_BASE ?? "http://localhost:8764", size, cursor: {}, press: {} };

async function start() {
  touch();
  const { browser, ctx } = await launch({ engine: "chromium", size: windowSize, viewport, reducedMotion: "reduce" });
  await ctx.addInitScript(PROBE2);
  const page = await ctx.newPage();
  const { dialog } = await openWorkspace(page);
  await page.waitForTimeout(3500);
  const ref = await frame(page);
  await page.evaluate(() => {
    window.__clicks = [];
    const label = (el) => el.closest?.("button")?.getAttribute("aria-label") || el.getAttribute?.("data-testid") || el.getAttribute?.("data-slot") || el.tagName;
    document.addEventListener("click", (e) => window.__clicks.push(label(e.target)), true);
  });
  return { browser, page, dialog, ref };
}

// The scene box is the canvas's parent in both builds.
const rects = (page) => page.evaluate(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
  const canvas = document.querySelector('[data-slot="dialog-content"] [data-testid="pixel-canvas"]');
  const box = canvas.parentElement;
  const col = box.querySelector('[data-testid="pixel-zoom-buttons"]');
  return {
    box: r(box), canvas: r(canvas), col: r(col),
    buttons: [...(col?.querySelectorAll("button") ?? [])].map((b) => ({ name: b.getAttribute("aria-label"), ...r(b) })),
    count: r(box.querySelector("span")), panel: r(document.querySelector('[data-slot="dialog-content"] aside')),
  };
});
const under = (page, x, y) => page.evaluate(([px, py]) => {
  const el = document.elementFromPoint(px, py);
  if (!el) return "none|";
  const canvas = document.querySelector('[data-slot="dialog-content"] [data-testid="pixel-canvas"]');
  const box = canvas.parentElement;
  const name = el === canvas ? "canvas" : el === box ? "box" : el.closest("button")?.getAttribute("aria-label") ? `button ${el.closest("button").getAttribute("aria-label")}`
    : el.getAttribute("data-testid") || (box.contains(el) ? `in-box ${el.tagName}` : "outside");
  return `${name}|${getComputedStyle(el).cursor}`;
}, [x, y]);

async function cursorMap(page) {
  const r = await rects(page);
  const points = [];
  // Rows over the box and 16 px around it, every 32 px.
  for (let y = r.box.y - 16; y <= r.box.y + r.box.h + 16; y += 32) for (let x = r.box.x - 16; x <= r.box.x + r.box.w + 16; x += 32) points.push([x, y]);
  // Every 2 px around the column of buttons, in rows and then in columns: the gaps are 6 px.
  if (r.col) {
    for (let y = r.col.y - 12; y <= r.col.y + r.col.h + 12; y += 2) for (let x = r.col.x - 12; x <= r.col.x + r.col.w + 12; x += 2) points.push([x, y]);
    for (let x = r.col.x - 12; x <= r.col.x + r.col.w + 12; x += 4) for (let y = r.col.y - 12; y <= r.col.y + r.col.h + 12; y += 2) points.push([x, y]);
  }
  const map = [];
  for (const [x, y] of points) {
    await page.mouse.move(x, y);
    map.push([Math.round(x - r.box.x), Math.round(y - r.box.y), await under(page, x, y)]);
  }
  return { rects: r, map };
}

// Agents that stand still, as box positions of a point on their body.
async function standing(page, ref) {
  const f0 = await frame(page);
  await page.waitForTimeout(600);
  const f = await frame(page);
  const c = camera(ref, f);
  const height = 50 * c.a * (ref.box.h / 686);
  const same = (s) => f0.shadows.some((q) => Math.abs(q[0] - s[0]) < 0.6 && Math.abs(q[1] - s[1]) < 0.6);
  const small = Math.min(...f.shadows.map((q) => q[2]));
  return { c, list: f.shadows.filter((s) => near(s[2], small, 0.02 * c.a + 0.02) && same(s)).map((s) => [s[0], s[1] - height * 0.45]) };
}

const STATES = {
  whole: async () => {},
  details: async ({ page, dialog }) => { await pick(page, dialog, "Wren"); await page.waitForTimeout(900); },
  zoomed: async ({ page }) => {
    const r = await rects(page);
    await page.mouse.move(r.box.x + r.box.w / 2, r.box.y + r.box.h / 2);
    for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(90); }
    await page.waitForTimeout(600);
  },
  zoomedDetails: async (s) => { await STATES.zoomed(s); await STATES.details(s); },
};

if (want("cursor")) {
  for (const name of Object.keys(STATES)) {
    const s = await start();
    await STATES[name](s);
    result.cursor[name] = await cursorMap(s.page);
    console.log(`cursor ${name}: ${result.cursor[name].map.length} points`);
    await s.browser.close();
  }
}

// The places of a press and of a release, as page positions, for the state the page is in.
async function places(s) {
  const r = await rects(s.page);
  const { list } = await standing(s.page, s.ref);
  const inside = (p) => p[0] > 260 && p[0] < r.box.w - (r.panel && r.panel.x < r.box.x + r.box.w ? r.panel.w + 40 : 120) && p[1] > r.canvas.y - r.box.y + 30 && p[1] < r.box.h - 60;
  const agents = list.filter(inside).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const p = {};
  if (agents[0]) p.agent = [r.box.x + agents[0][0], r.box.y + agents[0][1]];
  if (agents.length > 1) p.agent2 = [r.box.x + agents[agents.length - 1][0], r.box.y + agents[agents.length - 1][1]];
  // A place on the canvas where no agent or name tag is: the cursor there is not the pointing hand.
  for (let x = r.box.x + r.box.w * 0.5; x < r.box.x + r.box.w * 0.8 && !p.floor; x += 23) {
    for (let y = r.canvas.y + r.canvas.h * 0.3; y < r.canvas.y + r.canvas.h * 0.8; y += 19) {
      await s.page.mouse.move(x, y);
      const u = await under(s.page, x, y);
      if (u.startsWith("canvas|") && !u.endsWith("pointer")) { p.floor = [x, y]; break; }
    }
  }
  if (r.canvas.y - r.box.y > 40) p.above = [r.box.x + r.box.w * 0.45, r.box.y + 18];
  if (r.box.y + r.box.h - (r.canvas.y + r.canvas.h) > 40) p.below = [r.box.x + r.box.w * 0.45, r.box.y + r.box.h - 18];
  const zin = r.buttons.find((b) => b.name === "Zoom in"), zout = r.buttons.find((b) => b.name === "Zoom out");
  if (zin) p.button = [zin.x + zin.w / 2, zin.y + zin.h / 2];
  if (zin && zout) p.gap = [zin.x + zin.w / 2, (zin.y + zin.h + zout.y) / 2];
  if (r.count) p.count = [r.count.x + r.count.w / 2, r.count.y + r.count.h / 2];
  p.outside = [r.box.x + r.box.w * 0.45, r.box.y - 14];
  if (r.panel) p.panel = [r.panel.x + r.panel.w / 2, r.panel.y + r.panel.h * 0.7];
  return p;
}
const snap = async (s) => {
  const c = camera(s.ref, await frame(s.page));
  return { names: (await selected(s.dialog)).join(","), a: +c.a.toFixed(3), bx: Math.round(c.bx), by: Math.round(c.by) };
};

if (want("press")) {
  for (const name of ["whole", "details", "zoomed"]) {
    let s = await start();
    await STATES[name](s);
    let p = await places(s);
    const kinds = Object.keys(p);
    result.press[name] = { kinds, trials: {} };
    for (const from of kinds) {
      for (const to of kinds) {
        const before = await snap(s);
        await s.page.evaluate(() => window.__clicks.splice(0));
        await s.page.mouse.move(...p[from]);
        await s.page.mouse.down();
        if (from !== to) await s.page.mouse.move(...p[to], { steps: 6 });
        await s.page.mouse.up();
        await s.page.waitForTimeout(700);
        const after = await snap(s);
        const clicks = await s.page.evaluate(() => window.__clicks.splice(0));
        const moved = after.a !== before.a || Math.abs(after.bx - before.bx) > 1 || Math.abs(after.by - before.by) > 1;
        const what = { selected: after.names === before.names ? "same" : after.names === "" ? "nobody" : `new:${after.names.split(",").length}`, moved, zoomed: after.a !== before.a, clicks: clicks.join(",") };
        result.press[name].trials[`${from}>${to}`] = what;
        console.log(`press ${name} ${from}>${to}: ${JSON.stringify(what)}`);
        // Anything that changed the page is undone by a fresh page.
        if (after.names !== before.names || moved) {
          await s.browser.close();
          s = await start();
          await STATES[name](s);
          p = await places(s);
        }
      }
    }
    await s.browser.close();
  }
}
writeFileSync(out, JSON.stringify(result));
console.log(`written ${out}`);
