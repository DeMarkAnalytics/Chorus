// Zoom and pan in the built app (task a9bdd335): FR-1 to FR-10, the slide, touch and the sharper furniture.
// usage: node checks.mjs <chromium|firefox> <normal|full> [section...]
import { launch, openWorkspace, state, touch, PROBE2, frame, camera, selected, pick, watchConsole, sql, BASE } from "./lib.mjs";
import { writeFileSync, mkdirSync } from "node:fs";

const [, , engine = "chromium", size = "normal", ...only] = process.argv;
const viewport = size === "full" ? { width: 1920, height: 1080 } : { width: 1440, height: 900 };
const results = [];
let section = "";
function check(name, ok, detail = "") {
  results.push({ engine, size, section, name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} [${engine} ${size} ${section}] ${name}${detail ? ` — ${detail}` : ""}`);
}
const near = (a, b, tol = 1.5) => Math.abs(a - b) <= tol;
const j = (x) => JSON.stringify(x);

async function start(options = {}) {
  touch();
  const { browser, ctx } = await launch({ engine, size, viewport, ...options });
  await ctx.addInitScript(PROBE2);
  const page = await ctx.newPage();
  const log = watchConsole(page);
  const { dialog } = await openWorkspace(page);
  await page.waitForTimeout(3500);
  const ref = await frame(page);
  return { browser, ctx, page, dialog, ref, log };
}
const run = async (name, fn) => {
  if (only.length && !only.includes(name)) return;
  section = name;
  let s;
  try {
    s = await fn();
  } catch (e) {
    check("section ran without an error", false, String(e.stack ?? e).slice(0, 600));
  }
  for (const b of browsers.splice(0)) await b.close().catch(() => {});
};
const browsers = [];
const open = async (options) => {
  const s = await start(options);
  browsers.push(s.browser);
  return s;
};

// A point of the scene box as a page position; the box moves when the window scrolls.
const boxAt = async (page, x, y) => {
  const b = await page.evaluate(() => { const r = document.querySelector('[data-slot="dialog-content"] [data-slot="pixel-scene"]').getBoundingClientRect(); return [r.left, r.top]; });
  return [b[0] + x, b[1] + y];
};
const moveTo = async (page, x, y) => page.mouse.move(...(await boxAt(page, x, y)));
async function wheel(page, notches, { gap = 70, dx = 0 } = {}) {
  for (let i = 0; i < Math.abs(notches); i++) { await page.mouse.wheel(dx, notches > 0 ? -100 : 100); await page.waitForTimeout(gap); }
}
async function drag(page, from, by, { button = "left", steps = 6, up = true } = {}) {
  const [x, y] = await boxAt(page, from[0], from[1]);
  await page.mouse.move(x, y);
  await page.mouse.down({ button });
  await page.mouse.move(x + by[0], y + by[1], { steps });
  if (up) await page.mouse.up({ button });
}
const cam = async (page, ref, opts) => camera(ref, await frame(page, opts));
const events = (page, type) => page.evaluate((t) => window.__ev.filter((e) => e.type === t), type);
const clearEvents = (page) => page.evaluate(() => { window.__ev.length = 0; });
const scroll = async (page) => { const s = await state(page); return [s.dialogScrollTop, ...s.pageScroll, s.zoom, s.dpr]; };
const buttonStates = async (page) => Object.fromEntries((await state(page)).buttons.map((b) => [b.name, b.disabled]));
// Agents as drawn: the small shadows. Their bodies are above the shadow.
const agentsIn = (f, c) => f.shadows.filter((s) => near(s[2], Math.min(...f.shadows.map((q) => q[2])), 0.02 * c.a + 0.02));

await run("wheel", async () => {
  const { page, dialog, ref, log } = await open();
  const W = ref.box.w, H = ref.box.h;
  const s0 = await state(page);
  check("opens with the whole scene: Zoom out and Show whole scene are disabled, Zoom in is not", j(await buttonStates(page)) === j({ "Zoom in": "false", "Zoom out": "true", "Show whole scene": "true" }), j(await buttonStates(page)));
  check("the scene has keyboard focus when the view opens", s0.focus === "Workspace scene", s0.focus);
  await moveTo(page, W * 0.5, H * 0.5);
  await wheel(page, 1);
  const c1 = await cam(page, ref);
  check("one wheel notch zooms in by about 1.2 times", near(c1.a, 1.2, 0.01), j(c1));
  await wheel(page, 3);
  const ca = await cam(page, ref);
  // The point under the pointer stays: zoom at another point, where no edge is near.
  const Q = [W * 0.35, H * 0.6];
  await moveTo(page, Q[0], Q[1]);
  const wq = [(Q[0] - ca.bx) / ca.a, (Q[1] - ca.by) / ca.a];
  await wheel(page, 2);
  const cb = await cam(page, ref);
  // The scene is drawn on a whole device pixel: each camera read here is up to half a device pixel from the exact one,
  // and the point was worked out from such a camera at a smaller scale.
  const dprNow = (await state(page)).dpr;
  const snap = (now) => (0.5 / dprNow) * (1 + now.a / ca.a) + 0.1;
  check("the point under the pointer stays where it is while zooming in", near(cb.a * wq[0] + cb.bx, Q[0], snap(cb)) && near(cb.a * wq[1] + cb.by, Q[1], snap(cb)) && cb.a > ca.a * 1.3, `before ${j(ca)} after ${j(cb)} drift ${(cb.a * wq[0] + cb.bx - Q[0]).toFixed(2)},${(cb.a * wq[1] + cb.by - Q[1]).toFixed(2)}`);
  await wheel(page, -1);
  const cc = await cam(page, ref);
  check("and while zooming out", near(cc.a * wq[0] + cc.bx, Q[0], snap(cc)) && near(cc.a * wq[1] + cc.by, Q[1], snap(cc)) && cc.a < cb.a, `allowed ${snap(cc).toFixed(2)} px for whole device pixels; drift ${(cc.a * wq[0] + cc.bx - Q[0]).toFixed(2)},${(cc.a * wq[1] + cc.by - Q[1]).toFixed(2)}`);
  // Sideways only: nothing.
  await clearEvents(page);
  await page.mouse.wheel(100, 0);
  const cs = await cam(page, ref);
  check("a sideways-only wheel movement does not zoom and is still cancelled", j([cs.a, cs.bx, cs.by]) === j([cc.a, cc.bx, cc.by]) && (await events(page, "wheel")).every((e) => e.prevented), j(await events(page, "wheel")));
  // Trackpad pinch: wheel with Ctrl.
  const before = await scroll(page);
  await clearEvents(page);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -30);
  await page.keyboard.up("Control");
  const cp = await cam(page, ref);
  const pinch = await events(page, "wheel");
  check("a pinch (wheel with Ctrl) zooms the scene, not the page", cp.a > cc.a * 1.1 && pinch.length === 1 && pinch[0].ctrl && pinch[0].prevented && j(await scroll(page)) === j(before), `scale ${cc.a} → ${cp.a}; ${j(pinch)}; page ${j(await scroll(page))}`);
  // Upper limit.
  await moveTo(page, W * 0.5, H * 0.5);
  await wheel(page, 22, { gap: 40 });
  const fmax = await frame(page);
  const cmax = camera(ref, fmax);
  await clearEvents(page);
  await wheel(page, 2);
  const cmax2 = await cam(page, ref);
  const atMax = await events(page, "wheel");
  check("zooming in stops with the art at its own size: a character is drawn 1:1 from its 224 px wide frame (an agent about 280 px tall)", near(fmax.tallest, 1, 0.002) && fmax.frameW === 224, `drawn at ${fmax.tallest} of the art, frame ${fmax.frameW} px wide; ${cmax.a} times the whole scene`);
  check("more wheel at the limit changes nothing and is still cancelled", cmax2.a === cmax.a && cmax2.bx === cmax.bx && atMax.length === 2 && atMax.every((e) => e.prevented) && j(await scroll(page)) === j(before), j(atMax));
  check("Zoom in is disabled at the limit", (await buttonStates(page))["Zoom in"] === "true", j(await buttonStates(page)));
  await page.screenshot({ path: `out/${engine}-${size}-max.png` });
  // Lower limit.
  await wheel(page, -24, { gap: 40 });
  const fmin = await frame(page);
  const cmin = camera(ref, fmin);
  await clearEvents(page);
  await wheel(page, -2);
  const atMin = await events(page, "wheel");
  check("zooming out stops at the whole scene, drawn where it was at first", cmin.a === 1 && near(cmin.bx, 0, 0.01) && near(cmin.by, 0, 0.01) && j(fmin.canvas) === j(ref.canvas), `${j(cmin)} canvas ${j(fmin.canvas)}`);
  check("more wheel at the whole scene is still cancelled and scrolls nothing", atMin.length === 2 && atMin.every((e) => e.prevented) && j(await scroll(page)) === j(before), j(await scroll(page)));
  check("the buttons are back at their first state", j(await buttonStates(page)) === j({ "Zoom in": "false", "Zoom out": "true", "Show whole scene": "true" }));
  // With details open. At normal size they are below the scene and the window can scroll.
  await pick(page, dialog, "Juniper");
  await page.waitForTimeout(900);
  const s1 = await state(page);
  const b1 = await scroll(page);
  await moveTo(page, W * 0.5, H * 0.5);
  await clearEvents(page);
  await wheel(page, -3);
  await wheel(page, 4);
  await wheel(page, -6);
  const w2 = await events(page, "wheel");
  check(`with the details open (${size === "normal" ? `the window can scroll: ${s1.dialogScrolls}` : "panel on the right"}) the wheel over the scene scrolls nothing, in and out and at the limit`, j(await scroll(page)) === j(b1) && w2.length === 13 && w2.every((e) => e.prevented), `scroll ${j(b1)} → ${j(await scroll(page))}`);
  if (size === "normal") {
    // Outside the scene the wheel scrolls as today.
    const region = dialog.getByRole("region", { name: "Agent activity" }).first();
    const rb = await region.boundingBox();
    await page.mouse.move(rb.x + 40, rb.y + 10);
    await page.mouse.wheel(0, -60);
    await page.waitForTimeout(400);
    const up = (await state(page)).dialogScrollTop;
    await page.mouse.wheel(0, 60);
    await page.waitForTimeout(400);
    check("over the details the wheel still scrolls the window", s1.dialogScrolls && up < s1.dialogScrollTop && (await state(page)).dialogScrollTop > up, `scrollTop ${s1.dialogScrollTop} → ${up} → ${(await state(page)).dialogScrollTop}`);
  }
  check("no console errors or warnings", log.length === 0, j(log.slice(0, 3)));
});

await run("drag", async () => {
  const { page, dialog, ref, log } = await open();
  const W = ref.box.w, H = ref.box.h;
  await moveTo(page, W * 0.5, H * 0.5);
  await wheel(page, 6);
  let c0 = await cam(page, ref);
  for (const button of ["left", "right"]) {
    await drag(page, [W * 0.5, H * 0.5], [37, -21], { button, up: false });
    const mid = await cam(page, ref, { settle: 150 });
    const cursorMid = (await state(page)).cursor;
    await page.mouse.up({ button });
    const end = await cam(page, ref);
    check(`dragging with the ${button} button moves the scene with the pointer`, near(mid.bx - c0.bx, 37, 0.6) && near(mid.by - c0.by, -21, 0.6) && mid.a === c0.a && end.bx === mid.bx && end.by === mid.by, `moved ${(mid.bx - c0.bx).toFixed(2)},${(mid.by - c0.by).toFixed(2)} for 37,-21`);
    check(`the cursor is "grabbing" during the ${button} drag and "grab" after it`, cursorMid === "grabbing" && ["grab", "pointer"].includes((await state(page)).cursor), `${cursorMid} → ${(await state(page)).cursor}`);
    c0 = end;
  }
  // The drag goes on outside the scene and ends there.
  await drag(page, [W * 0.5, H * 0.5], [0, -(H * 0.5 + 60)], { up: false, steps: 10 });
  const out = await cam(page, ref, { settle: 150 });
  await page.mouse.up();
  await page.mouse.move(...(await boxAt(page, W * 0.3, H * 0.3)), { steps: 4 });
  const after = await cam(page, ref);
  check("a drag goes on when the pointer leaves the scene, and ends when the button comes up there", near(out.by - c0.by, -(H * 0.5 + 60), 0.6) && after.by === out.by && after.bx === out.bx, `moved ${(out.by - c0.by).toFixed(2)} for ${-(H * 0.5 + 60)}`);
  check("nothing is selected by the drags", (await selected(dialog)).length === 0);
  // Clicks and drags on an agent.
  const f = await frame(page);
  const c = camera(ref, f);
  const height = 50 * c.a * (ref.box.h / 686);
  const inside = agentsIn(f, c).filter((s) => s[0] > 220 && s[0] < W - 120 && s[1] - height > 60 && s[1] < H - 40);
  check("an agent is in view for the click checks", inside.length > 0, `${inside.length} of ${agentsIn(f, c).length}`);
  const a = inside[0];
  const body = [a[0], a[1] - height * 0.45];
  await drag(page, body, [70, 30]);
  const d1 = await cam(page, ref);
  check("a left drag that starts on an agent moves the scene and selects nobody", near(d1.bx - c.bx, 70, 0.6) && (await selected(dialog)).length === 0, `${j(await selected(dialog))}`);
  const body2 = [body[0] + 70, body[1] + 30];
  await drag(page, body2, [2, 2], { button: "right", steps: 2 });
  const d2 = await cam(page, ref);
  check("a right press that moves less than 4 px does nothing", d2.bx === d1.bx && d2.by === d1.by && (await selected(dialog)).length === 0);
  await drag(page, body2, [2, 2], { steps: 2 });
  await page.waitForTimeout(700);
  const names = await selected(dialog);
  const d3 = await frame(page, { settle: 500 });
  check("a left press that moves less than 4 px is a click and selects the agent", names.length >= 1 && d3.rings.length >= 1, `${j(names)} rings ${d3.rings.length}`);
  check("no console errors or warnings", log.length === 0, j(log.slice(0, 3)));
});

// Decision of 2026-12-27: where the scene cannot move on either axis, no drag starts and the press selects as before.
await run("whole", async () => {
  const { page, dialog, ref, log } = await open({ reducedMotion: "reduce" });
  const W = ref.box.w, H = ref.box.h;
  const c0 = await cam(page, ref);
  await clearEvents(page);
  await drag(page, [W * 0.5, H * 0.5], [40, 25], { button: "right", up: false });
  const midR = await cam(page, ref, { settle: 150 });
  const cursorR = (await state(page)).cursor;
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(300);
  const menu = await events(page, "contextmenu");
  check('with the whole scene showing, a right press that moves 47 px moves nothing and shows no "grabbing" cursor', midR.a === c0.a && midR.bx === c0.bx && midR.by === c0.by && cursorR !== "grabbing", `cursor ${cursorR}; camera ${j([midR.a, midR.bx, midR.by])} from ${j([c0.a, c0.bx, c0.by])}`);
  check("and the browser's menu stays closed: every menu event is cancelled, and nobody is selected", menu.length >= 1 && menu.every((e) => e.prevented) && (await selected(dialog)).length === 0, j(menu));
  // An agent that stands still in two looks.
  const stillIn = async () => {
    const f0 = await frame(page);
    await page.waitForTimeout(600);
    const f = await frame(page);
    const c = camera(ref, f);
    const height = 50 * c.a * (ref.box.h / 686);
    const same = (s) => f0.shadows.some((q) => Math.abs(q[0] - s[0]) < 0.6 && Math.abs(q[1] - s[1]) < 0.6);
    return { c, height, list: agentsIn(f, c).filter((s) => s[0] > 220 && s[0] < W - 120 && s[1] - height > 60 && s[1] < H - 40 && same(s)) };
  };
  const one = await stillIn();
  check("an agent is in view for the press", one.list.length > 0, `${one.list.length}`);
  const a = one.list[0];
  await drag(page, [a[0], a[1] - one.height * 0.45], [5, 3], { up: false, steps: 3 });
  const mid = await cam(page, ref, { settle: 150 });
  const cursor = (await state(page)).cursor;
  await page.mouse.up();
  await page.waitForTimeout(900);
  const names = await selected(dialog);
  check('a left press on an agent that moves 5.8 px selects the agent: nothing is dragged, and the cursor is not "grabbing"', names.length >= 1 && mid.a === c0.a && mid.bx === c0.bx && mid.by === c0.by && cursor !== "grabbing", `selected ${j(names)}; cursor ${cursor}`);
  // Full size: the details are open now and cover the right part of the scene, so the scene can move, and the same
  // press is a drag. Normal size: the details are below the scene and cover nothing, so the press still selects.
  const two = await stillIn();
  const b = two.list.filter((s) => s[0] < W * 0.5 && s[1] < H * 0.55 && Math.hypot(s[0] - a[0], s[1] - a[1]) > 80)[0];
  check("another agent is in view for the second press", Boolean(b), `${two.list.length}`);
  if (b) {
    const before = await cam(page, ref);
    await drag(page, [b[0], b[1] - two.height * 0.45], [5, 3], { up: false, steps: 3 });
    const mid2 = await cam(page, ref, { settle: 150 });
    const cursor2 = (await state(page)).cursor;
    await page.mouse.up();
    await page.waitForTimeout(900);
    const names2 = await selected(dialog);
    const detail = `selected ${j(names2)}, before ${j(names)}; cursor ${cursor2}; moved ${(mid2.bx - before.bx).toFixed(2)},${(mid2.by - before.by).toFixed(2)}`;
    if (size === "full") check('once the details cover part of the scene it can move: the same press on another agent is a drag, shows "grabbing" and selects nobody new', j(names2) === j(names) && cursor2 === "grabbing" && mid2.a === before.a, detail);
    else check('with the details below the scene nothing can move: the same press on another agent selects that agent, with no "grabbing" cursor', names2.length >= 1 && j(names2) !== j(names) && cursor2 !== "grabbing" && mid2.bx === before.bx && mid2.by === before.by, detail);
  }
  check("no console errors or warnings", log.length === 0, j(log.slice(0, 3)));
});

// A press on a zoom button that is released over an agent (touch build, local review): the browser sends the click to
// the nearest element that holds both places, which is the scene box. It must select nobody.
await run("press", async () => {
  const { page, dialog, ref, log } = await open({ reducedMotion: "reduce" });
  const W = ref.box.w, H = ref.box.h;
  const f0 = await frame(page);
  await page.waitForTimeout(600);
  const f = await frame(page);
  const c = camera(ref, f);
  const height = 50 * c.a * (ref.box.h / 686);
  const same = (s) => f0.shadows.some((q) => Math.abs(q[0] - s[0]) < 0.6 && Math.abs(q[1] - s[1]) < 0.6);
  const list = agentsIn(f, c).filter((s) => s[0] > 220 && s[0] < W - 120 && s[1] - height > 20 && s[1] < H - 20 && same(s));
  check("an agent that stands still is in view for the press", list.length > 0, `${list.length}`);
  const a = list[0];
  const body = await boxAt(page, a[0], a[1] - height * 0.45);
  const zin = (await state(page)).buttons.find((b) => b.name === "Zoom in").box;
  await page.evaluate(() => { window.__clicks = []; document.addEventListener("click", (e) => window.__clicks.push(e.target.getAttribute("data-slot") || e.target.getAttribute("data-testid") || e.target.tagName), true); });
  await page.mouse.move(zin.x + zin.w / 2, zin.y + zin.h / 2);
  await page.mouse.down();
  await page.mouse.move(...body, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(700);
  const clicks = await page.evaluate(() => window.__clicks.splice(0));
  const c1 = await cam(page, ref);
  const names1 = await selected(dialog);
  check("the browser sends the click of that press to the scene box", clicks.length === 1 && clicks[0] === "pixel-scene", j(clicks));
  check("a press on a zoom button that is released over an agent selects nobody and zooms nothing", names1.length === 0 && c1.a === c.a, `selected ${j(names1)}; scale ${c.a} → ${c1.a}`);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(800);
  const names2 = await selected(dialog);
  check("the next click on that agent selects it", names2.length >= 1, j(names2));
  // The other way round: a press on the scene that is released over a zoom button. The click goes to the scene box
  // too, with the place of the release, which is on the button.
  const zout = (await state(page)).buttons.find((b) => b.name === "Zoom out").box;
  const c2 = await cam(page, ref);
  await page.evaluate(() => window.__clicks.splice(0));
  await page.mouse.move(...(await boxAt(page, W * 0.5, 30)));
  await page.mouse.down();
  await page.mouse.move(zout.x + zout.w / 2, zout.y + zout.h / 2, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(700);
  const clicks2 = await page.evaluate(() => window.__clicks.splice(0));
  const c3 = await cam(page, ref);
  const names3 = await selected(dialog);
  check("the browser sends the click of a press on the scene that is released over a button to the scene box", clicks2.length === 1 && clicks2[0] === "pixel-scene", j(clicks2));
  check("that click changes neither the selection nor the zoom", j(names3) === j(names2) && c3.a === c2.a, `selected ${j(names2)} → ${j(names3)}; scale ${c2.a} → ${c3.a}`);
  check("no console errors or warnings", log.length === 0, j(log.slice(0, 3)));
});

// A plain mouse click on a zoom button, then a click on an agent (Copilot on #315: would the scene skip that click?).
// Every press on the scene clears the skip, so the click selects.
await run("afterbutton", async () => {
  const { page, dialog, ref, log } = await open({ reducedMotion: "reduce" });
  const W = ref.box.w, H = ref.box.h;
  const buttons = (await state(page)).buttons;
  const center = (name) => { const b = buttons.find((q) => q.name === name).box; return [b.x + b.w / 2, b.y + b.h / 2]; };
  const c0 = await cam(page, ref);
  await page.mouse.click(...center("Zoom in"));
  await page.waitForTimeout(500);
  const c1 = await cam(page, ref);
  check("a mouse click on Zoom in zooms", c1.a > c0.a, `${c0.a} → ${c1.a}`);
  await page.mouse.click(...center("Show whole scene"));
  await page.waitForTimeout(700);
  const c2 = await cam(page, ref);
  check("a mouse click on Show whole scene shows the whole scene again", near(c2.a, c0.a, 0.001), `${c2.a}`);
  check("nobody is selected by the two clicks", (await selected(dialog)).length === 0);
  const f0 = await frame(page);
  await page.waitForTimeout(600);
  const f = await frame(page);
  const c = camera(ref, f);
  const height = 50 * c.a * (ref.box.h / 686);
  const same = (s) => f0.shadows.some((q) => Math.abs(q[0] - s[0]) < 0.6 && Math.abs(q[1] - s[1]) < 0.6);
  const list = agentsIn(f, c).filter((s) => s[0] > 220 && s[0] < W - 120 && s[1] - height > 20 && s[1] < H - 20 && same(s));
  check("an agent that stands still is in view", list.length > 0, `${list.length}`);
  const a = list[0];
  await page.mouse.click(...(await boxAt(page, a[0], a[1] - height * 0.45)));
  await page.waitForTimeout(800);
  const names = await selected(dialog);
  check("the first click on an agent after the button clicks selects it", names.length >= 1, j(names));
  check("no console errors or warnings", log.length === 0, j(log.slice(0, 3)));
});

// The cursor in the 6 px gaps between the zoom buttons (review loop on #315): the scene box sets the scene's cursor,
// and the buttons' container must not inherit it.
await run("gapcursor", async () => {
  const { page, ref, log } = await open({ reducedMotion: "reduce" });
  const under = (x, y) => page.evaluate(([px, py]) => { const el = document.elementFromPoint(px, py); return [el?.getAttribute("data-testid") ?? el?.tagName, el ? getComputedStyle(el).cursor : ""]; }, [x, y]);
  const gap = async () => { const b = (await state(page)).buttons; const zin = b.find((q) => q.name === "Zoom in").box, zout = b.find((q) => q.name === "Zoom out").box; return [zin.x + zin.w / 2, (zin.y + zin.h + zout.y) / 2]; };
  await moveTo(page, ref.box.w / 2, ref.box.h / 2);
  await wheel(page, 4);
  await page.waitForTimeout(600);
  const g = await gap();
  // From the room, where the cursor is the grab hand, straight into the gap.
  await page.mouse.move(g[0] + 120, g[1]);
  const room = await under(g[0] + 120, g[1]);
  await page.mouse.move(g[0], g[1], { steps: 8 });
  const inGap = await under(g[0], g[1]);
  check("zoomed in, the room next to the buttons shows the grab hand", room[0] === "pixel-canvas" && room[1] === "grab", j(room));
  check("the gap between Zoom in and Zoom out shows the arrow, not the scene's cursor", inGap[0] === "pixel-zoom-buttons" && inGap[1] === "default", j(inGap));
  await page.mouse.move(g[0], g[1] - 30);
  const onButton = await under(g[0], g[1] - 30);
  check("a button that can be used shows the pointing hand", onButton[1] === "pointer", j(onButton));
  check("no console errors or warnings", log.length === 0, j(log.slice(0, 3)));
});

// Two buttons at once. The browser sends no pointerup until the last button comes up: the release of the first arrives
// as a move, followed by its click.
await run("chord", async () => {
  const { page, dialog, ref, log } = await open({ reducedMotion: "reduce" });
  const W = ref.box.w, H = ref.box.h;
  await moveTo(page, W * 0.45, H * 0.5);
  await wheel(page, 3);
  await page.waitForTimeout(600);
  const f0 = await frame(page);
  await page.waitForTimeout(600);
  const f = await frame(page);
  const c = camera(ref, f);
  const height = 50 * c.a * (ref.box.h / 686);
  const same = (s) => f0.shadows.some((q) => Math.abs(q[0] - s[0]) < 0.6 && Math.abs(q[1] - s[1]) < 0.6);
  const inside = agentsIn(f, c).filter((s) => s[0] > 260 && s[0] < W - 260 && s[1] - height > 80 && s[1] < H - 120 && same(s));
  check("an agent is in view for the presses", inside.length > 0, `${inside.length}`);
  if (!inside.length) return;
  const a = inside[0];
  // The press is on the agent's body, and a drag keeps the same point of the scene under the pointer.
  const body = [a[0], a[1] - height * 0.45];
  const [x, y] = await boxAt(page, body[0], body[1]);
  // A left drag; the right button goes down; the left button comes up over the agent.
  await clearEvents(page);
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "left" });
  await page.mouse.move(x + 40, y + 20, { steps: 5 });
  const dragged = await cam(page, ref, { settle: 150 });
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "left" });
  await page.waitForTimeout(500);
  const names1 = await selected(dialog);
  const cursor1 = (await state(page)).cursor;
  await page.mouse.move(x + 120, y + 20, { steps: 4 });
  const after = await cam(page, ref, { settle: 150 });
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(400);
  const menu1 = await events(page, "contextmenu");
  check("a left drag moved the scene before the second button", near(dragged.bx - c.bx, 40, 0.6) && near(dragged.by - c.by, 20, 0.6), `${(dragged.bx - c.bx).toFixed(2)},${(dragged.by - c.by).toFixed(2)}`);
  check("left drag, right button down, left button up over an agent: nobody is selected", names1.length === 0, j(names1));
  check('and the drag is over: the cursor is not "grabbing", and the scene does not follow the pointer with the right button still down', cursor1 !== "grabbing" && after.bx === dragged.bx && after.by === dragged.by, `cursor ${cursor1}; moved ${(after.bx - dragged.bx).toFixed(2)},${(after.by - dragged.by).toFixed(2)}`);
  check("the browser's menu stays closed through it", menu1.every((e) => e.prevented) && (await selected(dialog)).length === 0, j(menu1));
  // A right drag on the same agent; the left button is clicked in the middle of it.
  await clearEvents(page);
  const [x2, y2] = [x + 40, y + 20];
  await page.mouse.move(x2, y2);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(x2 + 30, y2 + 10, { steps: 5 });
  const mid = await cam(page, ref, { settle: 150 });
  await page.mouse.down({ button: "left" });
  await page.mouse.up({ button: "left" });
  await page.waitForTimeout(500);
  const names2 = await selected(dialog);
  const cursor2 = (await state(page)).cursor;
  await page.mouse.move(x2 + 60, y2 + 10, { steps: 4 });
  const on = await cam(page, ref, { settle: 150 });
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(400);
  const menu2 = await events(page, "contextmenu");
  check("right drag, left click over an agent in the middle of it: nobody is selected", names2.length === 0 && near(mid.bx - dragged.bx, 30, 0.6), j(names2));
  check('and the drag goes on: the cursor is "grabbing", and the scene follows the pointer', cursor2 === "grabbing" && near(on.bx - mid.bx, 30, 0.6), `cursor ${cursor2}; moved ${(on.bx - mid.bx).toFixed(2)}`);
  check("the browser's menu stays closed after the right drag", menu2.length >= 1 && menu2.every((e) => e.prevented) && (await selected(dialog)).length === 0, j(menu2));
  // A right drag on the same agent; the left button goes down during it; the right button comes up first; the left
  // button comes up over the agent.
  await clearEvents(page);
  const [x3, y3] = [x2 + 60, y2 + 10];
  await page.mouse.move(x3, y3);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(x3 + 30, y3 + 10, { steps: 5 });
  await page.mouse.down({ button: "left" });
  await page.mouse.move(x3 + 50, y3 + 10, { steps: 4 });
  const mid3 = await cam(page, ref, { settle: 150 });
  await page.mouse.up({ button: "right" });
  await page.waitForTimeout(300);
  const cursor3 = (await state(page)).cursor;
  await page.mouse.move(x3 + 50, y3 + 14, { steps: 2 });
  const held3 = await cam(page, ref, { settle: 150 });
  await page.mouse.up({ button: "left" });
  await page.waitForTimeout(500);
  const names3 = await selected(dialog);
  const menu3 = await events(page, "contextmenu");
  check("right drag with the left button down too: the scene follows the pointer", near(mid3.bx - on.bx, 50, 0.6) && near(mid3.by - on.by, 10, 0.6), `${(mid3.bx - on.bx).toFixed(2)},${(mid3.by - on.by).toFixed(2)}`);
  check("right button up first, then the left button up over the agent: nobody is selected", names3.length === 0, j(names3));
  check('and the drag ended with the right button: the cursor is not "grabbing", and the scene does not follow the left button', cursor3 !== "grabbing" && held3.bx === mid3.bx && held3.by === mid3.by, `cursor ${cursor3}; moved ${(held3.bx - mid3.bx).toFixed(2)},${(held3.by - mid3.by).toFixed(2)}`);
  check("the browser's menu stays closed through it", menu3.every((e) => e.prevented) && (await selected(dialog)).length === 0, j(menu3));
  // The same agent is selected by a plain click afterwards: the presses above were on it.
  await page.mouse.click(x3 + 50, y3 + 14);
  await page.waitForTimeout(700);
  check("a plain click at the same place selects the agent", (await selected(dialog)).length >= 1, j(await selected(dialog)));
  check("no console errors or warnings", log.length === 0, j(log.slice(0, 3)));
});

await run("menu", async () => {
  const { page, dialog, ref } = await open();
  const W = ref.box.w, H = ref.box.h;
  await moveTo(page, W * 0.5, H * 0.5);
  await wheel(page, 5);
  await clearEvents(page);
  await page.mouse.click(...(await boxAt(page, W * 0.5, H * 0.5)), { button: "right" });
  await page.waitForTimeout(200);
  const m1 = await events(page, "contextmenu");
  check("a right-click on the scene raises the menu event and the scene cancels it", m1.length === 1 && m1[0].prevented, j(m1));
  await clearEvents(page);
  await drag(page, [W * 0.5, H * 0.5], [0, -(H * 0.5 + 60)], { button: "right", steps: 8 });
  await page.waitForTimeout(700);
  const m2 = await events(page, "contextmenu");
  check("a right-drag that ends outside the scene opens no menu: every menu event of it is cancelled", m2.length >= 1 && m2.every((e) => e.prevented), j(m2));
  // On the zoom buttons too: they are inside the scene.
  await clearEvents(page);
  const zb = await dialog.getByRole("button", { name: "Zoom out" }).boundingBox();
  await page.mouse.click(zb.x + 16, zb.y + 16, { button: "right" });
  const m3 = await events(page, "contextmenu");
  check("nor over the zoom buttons", m3.length === 1 && m3[0].prevented, j(m3));
  // Elsewhere the menu is the browser's as before.
  await clearEvents(page);
  const title = await dialog.getByRole("heading", { level: 2 }).first().boundingBox();
  await page.mouse.click(title.x + 10, title.y + 8, { button: "right" });
  await page.waitForTimeout(200);
  const m4 = await events(page, "contextmenu");
  check("outside the scene the menu is left to the browser, also right after a right-drag", m4.length === 1 && !m4[0].prevented, j(m4));
  await page.keyboard.press("Escape").catch(() => {});
});

await run("edges", async () => {
  const { page, dialog, ref } = await open();
  const W = ref.box.w, H = ref.box.h;
  const far = async (dx, dy) => { for (let i = 0; i < 12; i++) await drag(page, [W * 0.5, H * 0.5], [dx * W * 0.45, dy * H * 0.45], { steps: 3 }); return cam(page, ref); };
  const extents = [];
  for (const notches of [4, 8]) {
    await moveTo(page, W * 0.5, H * 0.5);
    await wheel(page, notches - (extents.length ? 4 : 0));
    const right = await far(1, 0), left = await far(-1, 0), down = await far(0, 1), up = await far(0, -1);
    const a = up.a;
    // Between the stops lies the scene at this zoom plus its 12 px margin on each side, which is not zoomed.
    const Ex = (right.bx - left.bx + W - 24) / a, Ey = (down.by - up.by + H - 24) / a;
    extents.push({ a, Ex, Ey, sumX: right.bx + left.bx - W * (1 - a), sumY: down.by + up.by - H * (1 - a), right, left, down, up });
  }
  const [e1, e2] = extents;
  check("dragging stops at the same scene edges at two zoom levels, 12 px outside the floor", near(e1.Ex, e2.Ex, 0.6) && near(e1.Ey, e2.Ey, 0.6), `scene ${e1.Ex.toFixed(1)}x${e1.Ey.toFixed(1)} and ${e2.Ex.toFixed(1)}x${e2.Ey.toFixed(1)} (px of the whole-scene view) at ${e1.a} and ${e2.a} times`);
  check("those edges are the fitted scene's: with its margin it fills the box on one axis when the whole scene shows", near(Math.max((e2.Ex + 24) / W, (e2.Ey + 24) / H), 1, 0.002) && e2.Ex + 24 <= W + 1 && e2.Ey + 24 <= H + 1, `scene ${(e2.Ex + 24).toFixed(1)}x${(e2.Ey + 24).toFixed(1)} with margin in a ${W}x${H} box`);
  check("the stops are the same distance from the middle on both sides", [e1, e2].every((e) => near(e.sumX, 0, 1.5) && near(e.sumY, 0, 1.5)), `${e1.sumX.toFixed(2)},${e1.sumY.toFixed(2)} ${e2.sumX.toFixed(2)},${e2.sumY.toFixed(2)}`);
  await page.screenshot({ path: `out/${engine}-${size}-edge.png` });
  // An axis where all of the scene fits stays centred.
  await page.keyboard.press("0").catch(() => {});
  await dialog.locator('[data-slot="pixel-scene"]').focus();
  await page.keyboard.press("0");
  await page.waitForTimeout(500);
  const narrow = (e2.Ex + 24) / W < (e2.Ey + 24) / H ? "x" : "y";
  const room = narrow === "x" ? (W - 24) / e2.Ex : (H - 24) / e2.Ey;
  if (room > 1.12) {
    await moveTo(page, W * 0.3, H * 0.3);
    await page.mouse.wheel(0, -100 * Math.min(1, Math.log(Math.min(1.2, (1 + room) / 2)) / Math.log(1.2)) * 0.5);
    const c = await cam(page, ref);
    await drag(page, [W * 0.5, H * 0.5], narrow === "x" ? [200, 0] : [0, 200]);
    const d = await cam(page, ref);
    const centred = narrow === "x" ? near(d.bx, (W * (1 - d.a)) / 2, 1) : near(d.by, (H * (1 - d.a)) / 2, 1);
    check(`on the axis where all of the scene fits (${narrow}) it stays centred, also when zoomed off-centre and dragged`, c.a > 1 && c.a < room && centred && (narrow === "x" ? d.bx === c.bx : d.by === c.by), `${j(c)} → ${j(d)}`);
    const lim = await state(page);
    check("the cursor shows \"grab\" there, because the other axis can move", lim.cursor === "grab", lim.cursor);
  } else check("on the axis where all of the scene fits it stays centred", true, `skipped: the scene fills both axes within ${(room * 100 - 100).toFixed(1)}%`);
  if (size === "full") {
    // The details panel covers the right side.
    await page.keyboard.press("0");
    await page.waitForTimeout(400);
    await moveTo(page, W * 0.5, H * 0.5);
    await wheel(page, 8);
    await pick(page, dialog, "Juniper");
    await page.waitForTimeout(900);
    const st = await state(page);
    const P = st.panel.w;
    const leftP = await far(-1, 0);
    check("with the details panel open the scene moves left until its right edge meets the panel", near(e2.left.bx - leftP.bx, P, 1) && leftP.a === e2.a, `panel ${P} px wide; stop moved by ${(e2.left.bx - leftP.bx).toFixed(2)}`);
    await page.screenshot({ path: `out/${engine}-${size}-edge-panel.png` });
    const rightP = await far(1, 0);
    check("the left edge keeps its stop with the panel open", near(rightP.bx, e2.right.bx, 0.6), `${rightP.bx} and ${e2.right.bx}`);
    await far(-1, 0);
    await dialog.getByRole("button", { name: "Close details" }).click();
    const closed = await cam(page, ref, { settle: 500 });
    check("closing the panel brings the scene back within its normal limits", near(closed.bx, e2.left.bx, 0.6), `${closed.bx} and ${e2.left.bx}`);
    // At the fitted scale the panel can still move the scene: the two buttons differ. In a narrower window, where
    // the scene fills the width and its right part lies under the panel.
    await dialog.locator('[data-slot="pixel-scene"]').focus();
    await page.keyboard.press("0");
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.waitForTimeout(1200);
    const ref2 = await frame(page);
    const W2 = ref2.box.w;
    const rightmost = [...ref2.chars].sort((p, q) => q[2] - p[2])[0];
    await page.mouse.click(...(await boxAt(page, (rightmost[0] + rightmost[2]) / 2, (rightmost[1] + rightmost[3]) / 2)));
    await page.waitForTimeout(900);
    const moved = await frame(page);
    const cm = camera(ref2, moved);
    const bs = await buttonStates(page);
    const P2 = (await state(page)).panel.w;
    const under = rightmost[2] > W2 - P2;
    check("in a 1280 px wide window an agent picked under where the panel opens is moved out from under it, at the same zoom", under && cm.a === 1 && cm.bx < -1 && moved.rings.length >= 1 && moved.rings[0][0] + moved.rings[0][2] < W2 - P2, `agent drawn to x ${rightmost[2].toFixed(0)}, panel from ${W2 - P2}; camera ${j(cm)}; ring ${j(moved.rings[0])}`);
    check("the scene is then moved but not zoomed: Zoom out is disabled, Show whole scene is not", bs["Zoom out"] === "true" && bs["Show whole scene"] === "false" && bs["Zoom in"] === "false", j(bs));
    await page.screenshot({ path: `out/${engine}-${size}-fitted-moved.png` });
    await dialog.getByRole("button", { name: "Close details" }).click();
    const back = await cam(page, ref2, { settle: 500 });
    check("closing the panel shows the whole scene again", back.a === 1 && near(back.bx, 0, 0.01) && j(await buttonStates(page)) === j({ "Zoom in": "false", "Zoom out": "true", "Show whole scene": "true" }), `${j(back)} ${j(await buttonStates(page))}`);
  }
});

await run("buttons", async () => {
  const { page, dialog, ref, log } = await open();
  const W = ref.box.w, H = ref.box.h;
  const s = await state(page);
  const [zi, zo, ws] = s.buttons;
  check("three buttons in one column at the bottom left: 32 px, 6 px apart, 8 px from the left and the bottom", s.buttons.length === 3 && j(s.buttons.map((b) => b.name)) === j(["Zoom in", "Zoom out", "Show whole scene"]) && s.buttons.every((b) => b.box.w === 32 && b.box.h === 32 && b.box.x - s.box.x === 8) && zo.box.y - zi.box.y === 38 && ws.box.y - zo.box.y === 38 && s.box.y + s.box.h - (ws.box.y + 32) === 8, j(s.buttons.map((b) => b.box)));
  const btn = (name) => dialog.getByRole("button", { name, exact: true });
  await btn("Zoom in").click();
  const c1 = await cam(page, ref, { settle: 500 });
  check("Zoom in zooms by 1.5 times", near(c1.a, 1.5, 0.002), j(c1));
  // The second step, where no edge is near and the limit is not reached at either window size.
  const c3 = c1;
  const M = [W / 2, H / 2];
  const wm = [(M[0] - c3.bx) / c3.a, (M[1] - c3.by) / c3.a];
  await btn("Zoom in").click();
  const c4 = await cam(page, ref, { settle: 500 });
  check("the zoom buttons zoom at the middle of the scene", near(c4.a * wm[0] + c4.bx, M[0], 1) && near(c4.a * wm[1] + c4.by, M[1], 1) && near(c4.a / c3.a, 1.5, 0.01), `drift ${(c4.a * wm[0] + c4.bx - M[0]).toFixed(2)},${(c4.a * wm[1] + c4.by - M[1]).toFixed(2)}`);
  await btn("Zoom out").click();
  const c5 = await cam(page, ref, { settle: 500 });
  check("Zoom out goes back the same step", near(c5.a, c3.a, 0.002) && near(c5.bx, c3.bx, 1) && near(c5.by, c3.by, 1), `${j(c3)} and ${j(c5)}`);
  // Two fast clicks count from the target of the running slide.
  await btn("Show whole scene").click();
  await page.waitForTimeout(500);
  const zib = await btn("Zoom in").boundingBox();
  await page.mouse.move(zib.x + 16, zib.y + 16);
  await page.mouse.down(); await page.mouse.up(); await page.mouse.down(); await page.mouse.up();
  const fast = await cam(page, ref, { settle: 600 });
  check("two fast clicks on Zoom in zoom as far as two slow ones", near(fast.a, 2.25, 0.004), j(fast));
  // Tooltip on hover, with the key.
  await page.mouse.move(zib.x + 300, zib.y - 200);
  await page.waitForTimeout(300);
  await page.mouse.move(zib.x + 16, zib.y + 16, { steps: 4 });
  await page.waitForTimeout(1100);
  const tip = page.getByRole("tooltip");
  const tipText = (await tip.count()) ? (await tip.first().innerText()).replace(/\s+/g, " ").trim() : "";
  const tipBox = (await tip.count()) ? await page.locator('[data-slot="tooltip-content"]').first().boundingBox() : null;
  check("the tooltip shows on hover with the name and the key, to the right of the button", tipText.startsWith("Zoom in") && tipText.includes("+") && tipBox && tipBox.x >= zib.x + 32, `"${tipText}" at x ${tipBox?.x} (button ends at ${zib.x + 32})`);
  await page.screenshot({ path: `out/${engine}-${size}-tooltip.png` });
  // To the limit: the button is disabled, keeps focus, and does nothing more.
  await btn("Zoom in").focus();
  for (let i = 0; i < 6; i++) { await page.keyboard.press("Enter"); await page.waitForTimeout(260); }
  const top = await frame(page);
  const st = await state(page);
  check("at the limit Zoom in is aria-disabled and still has keyboard focus", (await buttonStates(page))["Zoom in"] === "true" && st.focus === "Zoom in" && near(top.tallest, 1, 0.002), `focus on "${st.focus}", characters drawn at ${top.tallest} of the art`);
  const ctop = camera(ref, top);
  await page.keyboard.press("Enter");
  await btn("Zoom in").click({ force: true });
  const still = await cam(page, ref, { settle: 400 });
  check("a disabled button does nothing when pressed", still.a === ctop.a && still.bx === ctop.bx);
  const kb = page.getByRole("tooltip");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(500);
  const tabbed = await state(page);
  const tip2 = (await kb.count()) ? (await kb.first().innerText()).replace(/\s+/g, " ").trim() : "";
  check("Tab goes on to Zoom out, and its tooltip shows on keyboard focus", tabbed.focus === "Zoom out" && tip2.startsWith("Zoom out"), `focus "${tabbed.focus}" tooltip "${tip2}"`);
  const ring = await btn("Zoom out").evaluate((b) => { const c = getComputedStyle(b); return { shadow: c.boxShadow, bg: c.backgroundColor }; });
  check("the focused button has a ring and a solid surface", ring.shadow !== "none" && !/rgba\([^)]*,\s*0(\.\d+)?\)/.test(ring.bg) && ring.bg !== "transparent", j(ring));
  await page.screenshot({ path: `out/${engine}-${size}-focus.png` });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const whole = await cam(page, ref, { settle: 500 });
  const end = await state(page);
  check("Show whole scene shows the whole scene, and keeps focus when it becomes disabled", whole.a === 1 && near(whole.bx, 0, 0.01) && end.focus === "Show whole scene" && (await buttonStates(page))["Show whole scene"] === "true", `${j(whole)} focus "${end.focus}"`);
  if (size === "full") {
    await pick(page, dialog, "Juniper");
    await page.waitForTimeout(900);
    const P = (await state(page)).panel.w;
    await btn("Zoom in").click();
    const p3 = await cam(page, ref, { settle: 600 });
    const Mp = [(W - P) / 2, H / 2];
    const wp = [(Mp[0] - p3.bx) / p3.a, (Mp[1] - p3.by) / p3.a];
    await btn("Zoom in").click();
    const p4 = await cam(page, ref, { settle: 600 });
    check("with the details panel open the buttons zoom at the middle of the part that is not covered", near(p4.a * wp[0] + p4.bx, Mp[0], 1) && near(p4.a * wp[1] + p4.by, Mp[1], 1) && p4.a > p3.a, `middle ${Mp[0]},${Mp[1]}; drift ${(p4.a * wp[0] + p4.bx - Mp[0]).toFixed(2)},${(p4.a * wp[1] + p4.by - Mp[1]).toFixed(2)}`);
  }
  check("no console errors or warnings", log.length === 0, j(log.slice(0, 3)));
});

await run("keys", async () => {
  const { page, dialog, ref } = await open();
  const W = ref.box.w, H = ref.box.h;
  const press = async (key, wait = 420) => { await page.keyboard.press(key); return cam(page, ref, { settle: wait }); };
  const scales = [];
  for (const key of ["+", "=", "-", "_"]) scales.push((await press(key)).a);
  check("+ and = zoom in, - and _ zoom out, with the scene focused", near(scales[0], 1.5, 0.003) && near(scales[1], 2.25, 0.004) && near(scales[2], 1.5, 0.003) && scales[3] === 1, j(scales));
  await press("+"); await press("+"); await press("+");
  const c0 = await press("+");
  const moves = {};
  let prev = c0;
  for (const key of ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"]) { const c = await press(key, 200); moves[key] = [+(c.bx - prev.bx).toFixed(1), +(c.by - prev.by).toFixed(1)]; prev = c; }
  check("the arrow keys move the view 80 px in their direction (the scene the other way)", j(moves) === j({ ArrowRight: [-80, 0], ArrowDown: [0, -80], ArrowLeft: [80, 0], ArrowUp: [0, 80] }), j(moves));
  await clearEvents(page);
  await page.keyboard.press("Control+Equal");
  await page.keyboard.press("Control+Minus");
  await page.keyboard.press("Control+0");
  await page.keyboard.press("Alt+ArrowLeft").catch(() => {});
  const ctrl = (await events(page, "keydown")).filter((e) => !["Control", "Alt"].includes(e.key));
  const c1 = await cam(page, ref);
  check("with Ctrl (and Alt) the keys are left to the browser", ctrl.length >= 3 && ctrl.every((e) => !e.prevented) && c1.a === prev.a && c1.bx === prev.bx, j(ctrl));
  const np = [];
  for (const key of ["NumpadSubtract", "NumpadAdd"]) np.push((await press(key)).a);
  // With NumLock on the pad's 0 has the key "0" and the code "Numpad0"; the test keyboard has no NumLock, so that event is made by hand.
  await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "0", code: "Numpad0", bubbles: true, cancelable: true })));
  const zero = await cam(page, ref, { settle: 420 });
  check("the number pad's + - and 0 work too", np[0] < prev.a && near(np[1], prev.a, 0.004) && zero.a === 1, `${j(np)} then ${zero.a}`);
  // With a button focused.
  await dialog.getByRole("button", { name: "Zoom in", exact: true }).focus();
  const b1 = await press("+");
  const b2 = await press("ArrowRight", 200);
  const b3 = await press("0");
  check("the keys work with a zoom button focused", near(b1.a, 1.5, 0.003) && (b2.bx - b1.bx <= 0) && b3.a === 1 && (await state(page)).focus === "Zoom in", `${b1.a}, ${(b2.bx - b1.bx).toFixed(1)}, ${b3.a}`);
  // Whole scene: nothing can move, so arrows are the browser's.
  await clearEvents(page);
  await dialog.locator('[data-slot="pixel-scene"]').focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  const free = await events(page, "keydown");
  check("with the whole scene showing the arrow keys are left to the browser", free.length === 2 && free.every((e) => !e.prevented), j(free));
  // Not from other controls.
  await dialog.getByRole("combobox", { name: "Inspect agent" }).focus();
  await page.keyboard.press("+");
  const other = await cam(page, ref);
  check("the keys do nothing from the agent list", other.a === 1);
  void W; void H;
});

await run("keep", async () => {
  const { page, dialog, ref } = await open();
  const W = ref.box.w, H = ref.box.h;
  await moveTo(page, W * 0.42, H * 0.55);
  await wheel(page, 7);
  await drag(page, [W * 0.5, H * 0.5], [-60, 40]);
  const f0 = await frame(page);
  const c0 = camera(ref, f0);
  const mid = (f, c) => [(f.box.w / 2 - c.bx) / c.a, (f.box.h / 2 - c.by) / c.a];
  const m0 = mid(f0, c0);
  // A smaller browser window.
  await page.setViewportSize({ width: viewport.width - 180, height: viewport.height - 110 });
  const f1 = await frame(page, { settle: 900 });
  const c1 = camera(ref, f1);
  const m1 = mid(f1, c1);
  check("a resize keeps the zoom and what was in the middle", c1.a === c0.a && near(m1[0], m0[0], 1) && near(m1[1], m0[1], 1) && (f1.box.w !== f0.box.w || f1.box.h !== f0.box.h), `box ${f0.box.w}x${f0.box.h} → ${f1.box.w}x${f1.box.h}; middle ${m0.map((v) => v.toFixed(1))} → ${m1.map((v) => v.toFixed(1))}; scale ${c0.a} → ${c1.a}`);
  await page.setViewportSize(viewport);
  await page.waitForTimeout(600);
  // The other window size.
  await dialog.getByRole("button", { name: size === "full" ? "Normal size" : "Full size" }).click();
  const f2 = await frame(page, { settle: 1200 });
  const c2 = camera(ref, f2);
  const m2 = mid(f2, c2);
  check("switching the window size keeps the zoom and what was in the middle", c2.a === c0.a && near(m2[0], m0[0], 1.5) && near(m2[1], m0[1], 1.5) && f2.box.w !== f0.box.w, `box ${f0.box.w}x${f0.box.h} → ${f2.box.w}x${f2.box.h}; middle ${m0.map((v) => v.toFixed(1))} → ${m2.map((v) => v.toFixed(1))}; scale ${c2.a}`);
  await dialog.getByRole("button", { name: size === "full" ? "Full size" : "Normal size" }).click();
  const f3 = await frame(page, { settle: 1200 });
  const c3 = camera(ref, f3);
  check("and back", c3.a === c0.a && near(c3.bx, c0.bx, 1.5) && near(c3.by, c0.by, 1.5), `${j(c0)} and ${j(c3)}`);
  // A refresh of the agents: every 30 s, and one now from a changed activity.
  sql(`UPDATE "AgentSession" s SET "reportedActivityReason"='Wiring the import button', "reportedActivityAt"=now(), "updatedAt"=now() FROM "Agent" a WHERE a.uuid=s."agentUuid" AND a.name='Tamsin';`);
  const frames0 = f3.frames;
  await page.waitForTimeout(32_000);
  const f4 = await frame(page);
  const c4 = camera(ref, f4);
  check("a refresh of the agents keeps zoom and position", c4.a === c3.a && c4.bx === c3.bx && c4.by === c3.by && f4.frames > frames0, `${j(c3)} and ${j(c4)}`);
  sql(`UPDATE "AgentSession" s SET "reportedActivityReason"='Wiring the export button' FROM "Agent" a WHERE a.uuid=s."agentUuid" AND a.name='Tamsin';`);
  // A scope switch shows the whole scene.
  await dialog.getByRole("combobox", { name: "Workspace scope" }).click();
  await page.getByRole("option", { name: "Orchard" }).click();
  await page.waitForTimeout(1500);
  const b1 = await buttonStates(page);
  await dialog.getByRole("combobox", { name: "Workspace scope" }).click();
  await page.getByRole("option").first().click();
  await page.waitForTimeout(2500);
  const f5 = await frame(page);
  const c5 = camera(ref, f5);
  check("switching the scope shows the whole scene", b1["Zoom out"] === "true" && b1["Show whole scene"] === "true" && c5.a === 1 && near(c5.bx, 0, 0.01) && near(c5.by, 0, 0.01), `${j(b1)} then back on all projects ${j(c5)}`);
  // Closing and opening again.
  await moveTo(page, W * 0.5, H * 0.5);
  await wheel(page, 5);
  await page.keyboard.press("Escape");
  await page.locator('[data-slot="dialog-content"]').waitFor({ state: "detached" });
  await openWorkspace(page, { goto: false });
  await page.waitForTimeout(3000);
  const f6 = await frame(page);
  const c6 = camera(ref, f6);
  check("opening the view again shows the whole scene", c6.a === 1 && near(c6.bx, 0, 0.01) && near(c6.by, 0, 0.01) && j(await buttonStates(page)) === j({ "Zoom in": "false", "Zoom out": "true", "Show whole scene": "true" }), j(c6));
});

await run("pick", async () => {
  const { page, dialog, ref, log } = await open();
  const W = ref.box.w, H = ref.box.h;
  // Who is where: click each agent with the whole scene showing.
  const where = {};
  for (const s of agentsIn(ref, { a: 1 })) {
    await page.evaluate(() => { document.querySelector('[data-slot="dialog-content"]').scrollTop = 0; });
    await page.mouse.click(...(await boxAt(page, s[0], s[1] - 24 * (H / 686))));
    await page.waitForTimeout(250);
    const names = await selected(dialog);
    // Where the selected agent stands is where its ring is drawn, whichever body the click met first.
    const ring = (await frame(page, { settle: 0 })).rings;
    if (names.length === 1 && ring.length === 1 && !where[names[0]]) where[names[0]] = [ring[0][0], ring[0][1]];
  }
  const known = Object.keys(where);
  check("most agents can be told apart by a click with the whole scene showing", known.length >= 12, `${known.length}: ${known.join(", ")}`);
  if (size === "full") await dialog.getByRole("button", { name: "Close details" }).click();
  await page.evaluate(() => { document.querySelector('[data-slot="dialog-content"]').scrollTop = 0; });
  // Zoom in on the agent furthest left, then pick the one furthest right.
  const byX = known.sort((p, q) => where[p][0] - where[q][0]);
  const leftName = byX[0], rightName = byX[byX.length - 1];
  await moveTo(page, where[leftName][0], where[leftName][1] - 20);
  await wheel(page, 7);
  const c0 = await cam(page, ref);
  const P = async () => (await state(page)).panel?.w ?? 0;
  const ringOf = async () => (await frame(page, { settle: 700 })).rings[0];
  // The agent's body, about 40 px to each side of its feet, is in the part of the scene that is not covered. The ring
  // is wider than the body and may be cut where the scene's own edge stops the move.
  const inView = async (ring) => ring && ring[0] - 40 >= 0 && ring[0] + 40 <= W - (await P()) && ring[1] <= H && ring[1] - 30 >= 0;
  await pick(page, dialog, rightName);
  const r1 = await ringOf();
  const c1 = await cam(page, ref, { settle: 0 });
  const expect1 = [c1.a * where[rightName][0] + c1.bx, c1.a * where[rightName][1] + c1.by];
  check(`picking an agent outside the view in the list (${rightName}) brings it into view at the same zoom`, (await inView(r1)) && c1.a === c0.a && (c1.bx !== c0.bx || c1.by !== c0.by) && near(r1[0], expect1[0], 2) && near(r1[1], expect1[1], 2), `camera ${j(c0)} → ${j(c1)}; ring ${j(r1)}; panel ${await P()}`);
  await page.screenshot({ path: `out/${engine}-${size}-picked.png` });
  // Just enough: it lies at the side it came from, not in the middle.
  check("the scene moved just enough: the agent is near the edge it came in from", r1[0] > (W - (await P())) / 2, `ring at x ${r1[0]} of ${W - (await P())}`);
  // Picking it again when it is in view changes nothing.
  const again = async (how) => {
    const trigger = dialog.getByRole("combobox", { name: "Inspect agent" });
    if (how === "mouse") { await trigger.click(); await page.getByRole("option", { name: rightName, exact: true }).click(); }
    else { await trigger.focus(); await page.keyboard.press("Enter"); await page.waitForTimeout(300); await page.keyboard.press(how); }
    await page.waitForTimeout(700);
  };
  await again("mouse");
  const c2 = await cam(page, ref);
  check("picking it again while it is in view moves nothing", c2.bx === c1.bx && c2.by === c1.by, `${j(c1)} and ${j(c2)}`);
  // Out of view, then again from the list: by mouse, Enter and Space.
  for (const how of ["mouse", "Enter", " "]) {
    await page.evaluate(() => { document.querySelector('[data-slot="dialog-content"]').scrollTop = 0; });
    for (let i = 0; i < 3; i++) await drag(page, [W * 0.3, H * 0.5], [W * 0.3, 0], { steps: 3 });
    const away = await frame(page);
    const gone = !(await inView(away.rings[0]));
    // Opening the list is not a choice: the press that opens it ends on the selected item.
    const trigger = dialog.getByRole("combobox", { name: "Inspect agent" });
    const tb = await trigger.boundingBox();
    await page.mouse.move(tb.x + 30, tb.y + tb.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(250);
    await page.mouse.up();
    await page.waitForTimeout(600);
    const opened = await page.getByRole("option", { name: rightName, exact: true }).count();
    const cOpen = await cam(page, ref);
    const cAway = camera(ref, away);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    const cEsc = await cam(page, ref);
    check(`opening the list with a click and closing it with Esc does not move the scene (before ${how === " " ? "Space" : how})`, gone && opened === 1 && cOpen.bx === cAway.bx && cEsc.bx === cAway.bx, `out of view ${gone}; list open ${opened}; ${cAway.bx} ${cOpen.bx} ${cEsc.bx}`);
    await again(how);
    const r = await ringOf();
    check(`picking the selected agent again in the list by ${how === " " ? "Space" : how} brings it back into view`, await inView(r), `ring ${j(r)}`);
  }
  // A click on an agent that is half outside.
  await page.evaluate(() => { document.querySelector('[data-slot="dialog-content"]').scrollTop = 0; });
  const fNow = await frame(page);
  const cNow = camera(ref, fNow);
  // Not a waiting agent: it walks its round, so it may have left the place that was looked up for it.
  const other = known.map((n) => [n, cNow.a * where[n][0] + cNow.bx, cNow.a * where[n][1] + cNow.by])
    .filter(([n]) => !["Orion", "Nova", "Hazel", "Indigo"].includes(n))
    .filter(([n, x, y]) => n !== rightName && x > 150 && x < W - (fNow.box.w - W) - 60 && y > 120 && y < H - 30);
  if (other.length) {
    const [name, x, y] = other[0];
    // Put it at the left edge, half outside.
    await drag(page, [Math.max(x, 200), H * 0.5], [-(x - 20), 0], { steps: 5 });
    const f = await frame(page);
    const c = camera(ref, f);
    const px = c.a * where[name][0] + c.bx, py = c.a * where[name][1] + c.by;
    await page.mouse.click(...(await boxAt(page, Math.max(6, px + 4), py - 24 * c.a * (H / 686))));
    const r = await ringOf();
    const names = await selected(dialog);
    check(`a click on an agent half outside the view (${name}) selects it and brings it into view`, names.includes(name) && (await inView(r)), `at x ${px.toFixed(0)}; selected ${j(names)}; ring ${j(r)}`);
  } else check("a click on an agent half outside the view selects it and brings it into view", false, "no second agent in view");
  check("no console errors or warnings", log.length === 0, j(log.slice(0, 3)));
});

await run("click", async () => {
  const { page, dialog, ref } = await open();
  const W = ref.box.w, H = ref.box.h;
  const top = () => page.evaluate(() => { document.querySelector('[data-slot="dialog-content"]').scrollTop = 0; });
  const mid = (r) => [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];
  // Who stands where: click the middle of each drawn character with the whole scene showing; the ring shows its place.
  const where = {};
  for (const r of ref.chars) {
    await top();
    await page.mouse.click(...(await boxAt(page, ...mid(r))));
    await page.waitForTimeout(250);
    const names = await selected(dialog);
    const rings = (await frame(page, { settle: 0 })).rings;
    if (names.length === 1 && rings.length === 1 && !where[names[0]]) where[names[0]] = [rings[0][0], rings[0][1]];
  }
  check("every agent can be told apart by a click on its body with the whole scene showing", Object.keys(where).length >= 16, `${Object.keys(where).length} of ${ref.chars.length} drawn: ${Object.keys(where).join(", ")}`);
  // The character drawn for an agent: the one whose frame stands on the agent's place.
  const drawnFor = (f, g) => f.chars.filter((r) => g[0] >= r[0] && g[0] <= r[2] && g[1] >= (r[1] + r[3]) / 2 && g[1] <= r[3] + 24).sort((p, q) => Math.abs(mid(p)[0] - g[0]) - Math.abs(mid(q)[0] - g[0]))[0];
  let tried = 0, right = 0, tagsTried = 0, tagsRight = 0;
  const wrong = [], passing = [], tagNotes = [];
  let tagsBelow = 0;
  const spots = [[0.3, 0.4, 4, [-45, 30]], [0.6, 0.5, 7, [60, -40]], [0.5, 0.6, 12, [-30, -50]], [0.75, 0.35, 12, [20, 20]]];
  for (const [fx, fy, notches, by] of spots) {
    await dialog.locator('[data-slot="pixel-scene"]').focus();
    await page.keyboard.press("0");
    await page.waitForTimeout(450);
    await top();
    await moveTo(page, W * fx, H * fy);
    await wheel(page, notches, { gap: 50 });
    await drag(page, [W * 0.5, H * 0.5], by);
    for (const name of Object.keys(where)) {
      await top();
      const f = await frame(page, { settle: 300 });
      const c = camera(ref, f);
      const P = (await state(page)).panel?.w ?? 0;
      const g = [c.a * where[name][0] + c.bx, c.a * where[name][1] + c.by];
      const r = drawnFor(f, g);
      if (!r) continue;
      // Not a character that walks: it is somewhere else by the time the click arrives.
      if (!(await frame(page, { settle: 150 })).chars.some((q) => q.every((v, k) => Math.abs(v - r[k]) < 0.6))) continue;
      const [x, y] = mid(r);
      // Only where the middle of the body is in the open part of the scene, clear of the buttons and the count.
      if (x < 8 || x > W - P - 8 || y < 40 || y > H - 8 || (x < 160 && y > H - 140)) continue;
      // Not where another agent's name tag lies over it: the tag is on top and selects its own agent.
      if (f.nameTags.some((t) => x >= t[0] - 2 && x <= t[2] + 2 && y >= t[1] - 2 && y <= t[3] + 2)) continue;
      await page.mouse.click(...(await boxAt(page, x, y)));
      await page.waitForTimeout(450);
      const names = await selected(dialog);
      tried++;
      if (names.includes(name)) right++;
      else {
        // Waiting agents walk their rounds: the character drawn at this agent's seat can be another one passing. Then
        // the ring must be at the feet of the character that was clicked, at the camera the click was made in.
        const after = await frame(page, { settle: 0 });
        const moved = camera(ref, after);
        const ring = moved && after.rings[0] ? [((after.rings[0][0] - moved.bx) / moved.a) * c.a + c.bx, ((after.rings[0][1] - moved.by) / moved.a) * c.a + c.by] : null;
        if (names.length === 1 && ring && Math.abs(ring[0] - x) <= 150 && Math.abs(ring[1] - r[3]) <= 150) { right++; passing.push(`${names[0]} at the seat of ${name}, ring ${ring.map((v) => v.toFixed(0))} for a click at ${x.toFixed(0)},${y.toFixed(0)} on a body down to ${r[3].toFixed(0)}`); }
        else wrong.push(`${name} at ${c.a} times, click ${x.toFixed(0)},${y.toFixed(0)}: got ${j(names)}, ring ${j(ring)}`);
      }
    }
    // Name tags: a click on one selects the agent below it.
    for (let i = 0; i < 3; i++) {
      await top();
      const f0 = await frame(page, { settle: 300 });
      const f = await frame(page, { settle: 300 });
      const P = (await state(page)).panel?.w ?? 0;
      // Only tags that stand still: a waiting agent on its round takes its tag and its ring along, and the ring is
      // looked for under the place of the tag that was clicked.
      const still = (t) => f0.nameTags.some((q) => q.every((v, k) => Math.abs(v - t[k]) < 0.6));
      const open = f.nameTags.filter((t) => t[0] > 60 && t[2] < W - P - 8 && t[1] > 40 && t[3] < H - 8 && !(t[0] < 160 && t[3] > H - 140) && still(t));
      const t = open[i * 2];
      if (!t) break;
      const written = f.tagNames[f.nameTags.indexOf(t)];
      await page.mouse.click(...(await boxAt(page, ...mid(t))));
      await page.waitForTimeout(450);
      const chosen = await selected(dialog);
      const after = await frame(page, { settle: 300 });
      const moved = camera(ref, after), was = camera(ref, f);
      // The ring of the selected agent, at the camera the click was made in.
      const rings = after.rings.map((q) => [q[0] - moved.bx + was.bx, q[1] - moved.by + was.by]);
      tagsTried++;
      const frameH = 310 * (f.frameW ?? 224) / 224;
      const below = rings.some((q) => Math.abs(q[0] - mid(t)[0]) <= Math.max(60, (t[2] - t[0]) / 2 + 40) && q[1] > t[3] && q[1] - t[3] < frameH + 110);
      // The agent whose name is written on the tag is the one selected. Its ring is below the tag, unless it is a
      // waiting agent that set off on its round after the click.
      // A click selects every agent under the pointer, as it did before this change: where the tag lies over another
      // agent's body, that agent is selected too. Its ring is then below the click, no further than a body is high.
      const at = mid(t);
      const under = rings.filter((q) => Math.abs(q[0] - at[0]) <= frameH / 2 && q[1] > at[1] && q[1] - at[1] < frameH + 20).length;
      if (written && chosen.length === 1 && chosen[0] === written) { tagsRight++; if (below) tagsBelow++; else tagNotes.push(`${written} walked on after the click`); }
      else if (written && chosen.includes(written) && under >= chosen.length) { tagsRight++; if (below) tagsBelow++; tagNotes.push(`the tag "${written}" lay over the body of ${chosen.filter((n) => n !== written).join(", ")}, so the click selected both (rings ${j(rings.map((q) => q.map(Math.round)))}, click at ${at.map((v) => v.toFixed(0))})`); }
      else {
        // Does the ring move? Then the agent walks, and it set off after the tag was seen standing.
        const later = await frame(page, { settle: 400 });
        tagNotes.push(`tag "${written}" at ${mid(t).map((v) => v.toFixed(0))}: selected ${j(await selected(dialog))}, ring ${j(rings.map((q) => q.map(Math.round)))}, 400 ms later ${j(later.rings.map((q) => [Math.round(q[0] - moved.bx + was.bx), Math.round(q[1] - moved.by + was.by)]))}`);
      }
    }
  }
  check("after zooming and moving, a click on an agent's body selects that agent", tried >= 12 && right === tried, `${right} of ${tried} clicks at four positions${passing.length ? `; ${passing.length} selected the agent that stood there and not the one whose seat it is: ${passing.join("; ")}` : ""}${wrong.length ? `; ${wrong.slice(0, 5).join("; ")}` : ""}`);
  check("and a click on a name tag selects the agent below it", tagsTried >= 4 && tagsRight === tagsTried && tagsBelow >= tagsRight - 2, `${tagsRight} of ${tagsTried} selected the agent whose name is on the tag; the ring was below the tag in ${tagsBelow}${tagNotes.length ? `; ${tagNotes.join("; ")}` : ""}`);
});

await run("slide", async () => {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const { page, dialog, ref } = await open({ reducedMotion });
    const W = ref.box.w, H = ref.box.h;
    // The frames in which the scene moved after an action: from the first changed frame to the last.
    const moved = async (action, wait = 600) => {
      await page.waitForTimeout(250);
      const t0 = await page.evaluate(() => { const m = window.__pzp; m.hist.length = 0; if (m.last) m.hist.push(m.last); return performance.now(); });
      await action();
      await page.waitForTimeout(wait);
      return page.evaluate((start) => {
        // Where the room labels are: they are drawn onto the scene in every frame, whichever pictures it is copied from.
        const key = (f) => f.tags.filter((t) => t[0] === t[0].toUpperCase()).map((t) => `${t[1]},${t[2]}`).join(";");
        const h = window.__pzp.hist.map((f) => [f.t, key(f)]);
        const changes = [];
        let gap = 0;
        for (let i = 1; i < h.length; i++) if (h[i][1] !== h[i - 1][1]) { changes.push(h[i][0]); gap = Math.max(gap, h[i][0] - h[i - 1][0]); }
        return changes.length ? { n: changes.length, ms: +(changes[changes.length - 1] - changes[0]).toFixed(1), fromInput: +(changes[changes.length - 1] - start).toFixed(1), longestFrame: +gap.toFixed(1) } : { n: 0, ms: 0 };
      }, t0);
    };
    const slides = reducedMotion === "no-preference";
    // The last frame of a slide is the first one drawn 200 ms after it began, so the frame time is allowed on top.
    const ok = (m) => (slides ? m.n >= 2 && m.ms <= 200 + m.longestFrame && m.ms >= 100 : m.n === 1);
    const label = slides ? "slides for at most 200 ms" : "moves at once with \"reduce motion\" on";
    const zi = await moved(() => dialog.getByRole("button", { name: "Zoom in", exact: true }).click());
    check(`Zoom in ${label}`, ok(zi), j(zi));
    await dialog.locator('[data-slot="pixel-scene"]').focus();
    const kp = await moved(() => page.keyboard.press("+"));
    check(`the + key ${label}`, ok(kp), j(kp));
    const km = await moved(() => page.keyboard.press("-"));
    check(`the - key ${label}`, ok(km), j(km));
    const zo = await moved(() => dialog.getByRole("button", { name: "Zoom out", exact: true }).click());
    check(`Zoom out ${label}`, ok(zo), j(zo));
    await page.keyboard.press("+"); await page.keyboard.press("+"); await page.keyboard.press("+");
    await page.waitForTimeout(500);
    const ar = await moved(() => page.keyboard.press("ArrowRight"), 400);
    check("an arrow key moves at once", ar.n === 1, j(ar));
    await moveTo(page, W * 0.5, H * 0.5);
    const wh = await moved(() => page.mouse.wheel(0, -100), 400);
    check("the wheel moves at once", wh.n === 1, j(wh));
    // Pick an agent that is outside the view.
    await moveTo(page, W * 0.15, H * 0.5);
    await wheel(page, 4);
    for (let i = 0; i < 4; i++) await drag(page, [W * 0.3, H * 0.5], [W * 0.3, 0], { steps: 3 });
    const before = await cam(page, ref);
    let pk = null, who = "";
    for (const name of ["Onyx", "Ember", "Piper", "Rook", "Vesper", "Hazel", "Nova"]) {
      pk = await moved(async () => { await dialog.getByRole("combobox", { name: "Inspect agent" }).click(); await page.getByRole("option", { name, exact: true }).click(); }, 900);
      who = name;
      if (pk.n > 0) break;
    }
    const after = await cam(page, ref);
    check(`picking an agent outside the view (${who}) ${label}`, ok(pk) && (after.bx !== before.bx || after.by !== before.by), j(pk));
    await page.evaluate(() => { document.querySelector('[data-slot="dialog-content"]').scrollTop = 0; });
    await dialog.locator('[data-slot="pixel-scene"]').focus();
    const z0 = await moved(() => page.keyboard.press("0"));
    check(`the 0 key (whole scene) ${label}`, ok(z0), j(z0));
    await page.keyboard.press("+"); await page.keyboard.press("+");
    await page.waitForTimeout(500);
    const wsb = await moved(() => dialog.getByRole("button", { name: "Show whole scene", exact: true }).click());
    check(`Show whole scene ${label}`, ok(wsb), j(wsb));
    await browsers.pop().close();
  }
});

mkdirSync("out", { recursive: true });
const file = `out/mouse-${engine}-${size}${only.length ? `-${only.join("+")}` : ""}.json`;
writeFileSync(file, JSON.stringify(results, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} passed (${engine}, ${size})${failed.length ? `; failed: ${failed.map((r) => `[${r.section}] ${r.name}`).join(" | ")}` : ""}`);
