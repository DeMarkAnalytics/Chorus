// Real multi-touch input for the Pixel View touch checks (task 840c4a4e): Chromium's Input.dispatchTouchEvent, which
// goes through the browser's own gesture handling (touch-action, scrolling, page zoom, the click after a tap).
import { launch, openWorkspace, PROBE2, frame, camera, state, touch as freshen, watchConsole } from "./lib.mjs";

export const DEVICES = {
  // Viewports of the acceptance criteria. DPR 3 and 2 are what such devices have.
  phone: { viewport: { width: 390, height: 844 }, dpr: 3 },
  sideways: { viewport: { width: 844, height: 390 }, dpr: 3 },
  tablet: { viewport: { width: 820, height: 1180 }, dpr: 2 },
  tabletWide: { viewport: { width: 1180, height: 820 }, dpr: 2 },
};

/** What the page saw: pointer events and clicks on the scene box, in order. */
const EVENTS = () => {
  window.__touch = { log: [], on: true };
  const note = (e) => {
    if (!window.__touch.on) return;
    const box = document.querySelector('[data-slot="pixel-scene"]');
    if (!box || !(e.target instanceof Node) || !box.contains(e.target)) return;
    const t = e.target;
    window.__touch.log.push({
      type: e.type, id: e.pointerId, pt: e.pointerType, primary: e.isPrimary, x: Math.round(e.clientX), y: Math.round(e.clientY),
      target: t.getAttribute?.("data-testid") || t.getAttribute?.("data-slot") || t.getAttribute?.("aria-label") || t.tagName,
      cancelable: e.cancelable, detail: e.detail,
    });
  };
  for (const type of ["pointerdown", "pointerup", "pointercancel", "lostpointercapture", "gotpointercapture", "click", "contextmenu"]) window.addEventListener(type, note, true);
  // Moves only as a count, per pointer.
  window.__touch.moves = {};
  window.addEventListener("pointermove", (e) => { if (window.__touch.on && e.pointerType === "touch") window.__touch.moves[e.pointerId] = (window.__touch.moves[e.pointerId] ?? 0) + 1; }, true);
};

export async function open(device, { size = "normal", theme = "light", dpr, extra = () => {} } = {}) {
  const d = DEVICES[device];
  freshen();
  const { browser, ctx } = await launch({ dpr: dpr ?? d.dpr, viewport: d.viewport, mobile: true, size, theme });
  await ctx.addInitScript(PROBE2);
  await ctx.addInitScript(EVENTS);
  await extra(ctx);
  const page = await ctx.newPage();
  const errors = watchConsole(page);
  const cdp = await ctx.newCDPSession(page);
  const scene = await openWorkspace(page);
  await page.waitForTimeout(2500);
  return { browser, ctx, page, cdp, errors, ...scene };
}

const pt = (p, id) => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100, id, radiusX: 6, radiusY: 6, force: 1 });
export const send = (cdp, type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, i) => pt(p, p.id ?? i)) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

export async function tap(cdp, p) {
  await send(cdp, "touchStart", [p]);
  await wait(40);
  await send(cdp, "touchEnd", []);
  await wait(350);
}

/** One finger from a to b. `hold` keeps it down. */
export async function drag(cdp, a, b, { steps = 12, hold = false, stepMs = 16 } = {}) {
  await send(cdp, "touchStart", [a]);
  for (let i = 1; i <= steps; i++) { await wait(stepMs); await send(cdp, "touchMove", [lerp(a, b, i / steps)]); }
  if (!hold) { await wait(30); await send(cdp, "touchEnd", []); }
  await wait(120);
}

/** Two fingers, from (a0, b0) to (a1, b1). `then`: "up" lifts both, "hold" keeps both, "lift1" lifts the first only. */
export async function two(cdp, a0, b0, a1, b1, { steps = 14, then = "up", stepMs = 16 } = {}) {
  await send(cdp, "touchStart", [{ ...a0, id: 0 }]);
  await wait(20);
  await send(cdp, "touchStart", [{ ...a0, id: 0 }, { ...b0, id: 1 }]);
  for (let i = 1; i <= steps; i++) { await wait(stepMs); await send(cdp, "touchMove", [{ ...lerp(a0, a1, i / steps), id: 0 }, { ...lerp(b0, b1, i / steps), id: 1 }]); }
  await wait(30);
  if (then === "up") await send(cdp, "touchEnd", []);
  else if (then === "lift1") await send(cdp, "touchEnd", [{ ...b1, id: 1 }]);
  await wait(120);
}

/** A pinch around a middle that stays: the fingers go from distance d0 to d1 along a line at `angle` (0 is level). */
export const pinch = (cdp, mid, d0, d1, opts = {}) => {
  const a = opts.angle ?? 0, ux = Math.cos(a), uy = Math.sin(a);
  const at = (d, s) => ({ x: mid.x + (s * d * ux) / 2, y: mid.y + (s * d * uy) / 2 });
  return two(cdp, at(d0, -1), at(d0, 1), at(d1, -1), at(d1, 1), opts);
};

export const events = (page) => page.evaluate(() => { const t = window.__touch; const out = { log: t.log, moves: t.moves }; t.log = []; t.moves = {}; return out; });
export const pageState = (page) => page.evaluate(() => {
  const dialog = document.querySelector('[data-slot="dialog-content"]');
  const box = dialog?.querySelector('[data-slot="pixel-scene"]');
  const canvas = dialog?.querySelector('[data-testid="pixel-canvas"]');
  return {
    vv: { scale: +window.visualViewport.scale.toFixed(3), x: +window.visualViewport.offsetLeft.toFixed(1), y: +window.visualViewport.offsetTop.toFixed(1) },
    scroll: [window.scrollX, window.scrollY], dialogScroll: dialog?.scrollTop, dialogScrolls: dialog ? dialog.scrollHeight - dialog.clientHeight : null,
    touchAction: [box && getComputedStyle(box).touchAction, canvas && getComputedStyle(canvas).touchAction],
    tooltips: [...document.querySelectorAll('[role="tooltip"]')].map((t) => t.textContent),
  };
});
export { frame, camera, state };
