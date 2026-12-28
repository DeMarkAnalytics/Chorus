// Acceptance checks of the touch build in the built app, with real multi-touch input (Chromium, touch emulation).
// usage: node checks.mjs <phone|sideways|tabletFull|tabletNormal|low> [outfile]
import { open, tap, drag, pinch, two, events, pageState, frame, camera, state, send, DEVICES } from "./touchlib.mjs";
import { selected, sql } from "./lib.mjs";

// The agents that wait: they get up and walk on their own time, so a check that an agent or its tag stays where it is
// is made with the others. (The scene shows a selected agent once, and does not follow it.)
const WALKERS = new Set(sql(`select a.name from "AgentSession" s join "Agent" a on a.uuid = s."agentUuid" where s."reportedActivity" = 'waiting';`).split("\n").filter(Boolean));
import { writeFileSync } from "node:fs";

const [, , which = "phone", outfile = `out/checks-${which}.json`] = process.argv;
const results = [];
let worst = { scale: 1, scroll: 0 };
function check(name, ok, detail = {}) {
  results.push({ name, ok: !!ok, detail });
  console.log(ok ? "PASS" : "FAIL", name, JSON.stringify(detail));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
const realTags = (f) => f.nameTags.map((r, i) => ({ r, name: f.tagNames[i] })).filter((t) => t.name);
const tagMid = (t) => ({ x: (t.r[0] + t.r[2]) / 2, y: (t.r[1] + t.r[3]) / 2 });
const touches = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

async function session(device, size) {
  const s = await open(device, { size });
  const { page, cdp, dialog } = s;
  // Any tooltip that ever shows, however briefly.
  await page.evaluate(() => {
    window.__tips = [];
    new MutationObserver(() => { for (const t of document.querySelectorAll('[role="tooltip"]')) window.__tips.push(t.textContent); }).observe(document.body, { childList: true, subtree: true });
  });
  const st0 = await state(page);
  const ref = await frame(page);
  const api = {
    ...s, ref,
    st: () => state(page),
    cam: async (settle = 350) => camera(ref, await frame(page, { settle })),
    fr: (settle = 350) => frame(page, { settle }),
    /** Client position of a point given in box px. */
    client: async (p) => { const b = (await state(page)).box; return { x: b.x + p.x, y: b.y + p.y }; },
    /** After every gesture: the page itself must not have zoomed or scrolled. */
    still: async () => { const p = await pageState(page); worst.scale = Math.max(worst.scale, p.vv.scale); worst.scroll = Math.max(worst.scroll, Math.abs(p.scroll[0]), Math.abs(p.scroll[1]), Math.abs(p.vv.x), Math.abs(p.vv.y)); return p; },
    names: () => selected(dialog).catch(() => []),
    closeDetails: async () => {
      const close = page.getByRole("button", { name: "Close details" });
      if (await close.count()) { await close.click(); await wait(350); return; }
      // At normal size the details are under the scene and have no close button: pick nobody by reopening the view.
    },
    wholeScene: async () => {
      const b = (await state(page)).buttons.find((x) => x.name === "Show whole scene");
      if (b && b.disabled !== "true") { await tap(cdp, { x: b.box.x + b.box.w / 2, y: b.box.y + b.box.h / 2 }); await wait(500); }
    },
  };
  return { api, st0 };
}

/** Pinch and limits (FR-1, FR-2), in any box. `mid` in box px. */
async function pinchAndLimits(a, label, { centred = false } = {}) {
  const { cdp, page } = a;
  await a.wholeScene();
  const st = await a.st();
  const b = st.box;
  const c0 = await a.cam();
  check(`${label}: starts with the whole scene`, near(c0.a, 1, 0.001) && near(c0.bx, 0) && near(c0.by, 0), c0);
  // In, well past the point where the room is taller than its space.
  const m = { x: b.x + b.w * 0.55, y: b.y + b.h * 0.5 };
  await pinch(cdp, m, 60, 300);
  const c1 = await a.cam();
  await a.still();
  // The point between the fingers stays: a pinch off the middle, at a zoom where the scene is larger than the box.
  const P = { x: b.w * 0.4, y: b.h * 0.42 };
  const Pc = { x: b.x + P.x, y: b.y + P.y };
  await pinch(cdp, Pc, 90, 150, { angle: 0.5 });
  const c2 = await a.cam();
  const q = { x: (P.x - c1.bx) / c1.a, y: (P.y - c1.by) / c1.a };
  const now = { x: c2.a * q.x + c2.bx, y: c2.a * q.y + c2.by };
  check(`${label}: the point between the fingers stays in place`, near(now.x, P.x, 1.5) && near(now.y, P.y, 1.5) && c2.a > c1.a * 1.5, { from: c1, to: c2, point: P, lands: now });
  // Both fingers together move the scene.
  const g0 = { x: Pc.x - 50, y: Pc.y }, g1 = { x: Pc.x + 50, y: Pc.y };
  await two(cdp, g0, g1, { x: g0.x - 40, y: g0.y + 30 }, { x: g1.x - 40, y: g1.y + 30 });
  const c3 = await a.cam();
  check(`${label}: both fingers moving together move the scene`, near(c3.a, c2.a, 0.01) && near(c3.bx - c2.bx, -40, 1.5) && near(c3.by - c2.by, 30, 1.5), { from: c2, to: c3 });
  // The inner limit.
  for (let i = 0; i < 4; i++) await pinch(cdp, m, 60, 320);
  const c4 = await a.cam();
  await pinch(cdp, m, 60, 320);
  const c5 = await a.cam();
  const f = await a.fr();
  const tallest = Math.max(0, ...f.chars.map((r) => r[3] - r[1]));
  const zin = (await a.st()).buttons.find((x) => x.name === "Zoom in");
  check(`${label}: pinching in stops at the limit of the mouse build`, near(c5.a, c4.a, 0.001) && zin?.disabled === "true", { scale: c5.a, tallestAgentPx: +tallest.toFixed(1), zoomIn: zin?.disabled });
  await a.still();
  // The outer limit: the whole scene in its normal position.
  for (let i = 0; i < 6; i++) await pinch(cdp, m, 320, 40);
  const c6 = await a.cam();
  const st6 = await a.st();
  check(`${label}: pinching out stops at the whole scene in its normal position`, near(c6.a, 1, 0.001) && near(c6.bx, 0, 0.5) && near(c6.by, 0, 0.5) && near(st6.canvas.h, st.canvas.h, 0.5) && near(st6.canvas.y, st.canvas.y, 0.5)
    && st6.buttons.find((x) => x.name === "Zoom out")?.disabled === "true" && st6.buttons.find((x) => x.name === "Show whole scene")?.disabled === "true", { cam: c6, canvas: st6.canvas, was: st.canvas });
  if (centred) {
    // While the room is lower than its space it stays centred from top to bottom, wherever the fingers are.
    await pinch(cdp, { x: b.x + b.w * 0.5, y: b.y + 60 }, 80, 160);
    const c7 = await a.cam();
    const midY = c7.a * (b.h / 2) + c7.by;
    check(`${label}: a room lower than its space stays centred from top to bottom`, c7.a > 1.9 && near(midY, b.h / 2, 1.5), { cam: c7, middleOfRoomAt: +midY.toFixed(2), middleOfBox: b.h / 2 });
    await a.wholeScene();
  }
  await a.still();
}

/** Drag, edges, and from pinch to drag (FR-3). */
async function dragChecks(a, label) {
  const { cdp } = a;
  const b = (await a.st()).box;
  await a.wholeScene();
  const m = { x: b.x + b.w * 0.55, y: b.y + b.h * 0.5 };
  await pinch(cdp, m, 60, 360);
  // Away from the top edge first, so the drag that is measured has room both ways.
  await drag(cdp, m, { x: m.x, y: m.y - 80 });
  const c0 = await a.cam();
  await events(a.page);
  await drag(cdp, m, { x: m.x - 70, y: m.y + 50 });
  const c1 = await a.cam();
  check(`${label}: one finger moves the zoomed scene with it`, near(c1.a, c0.a, 0.001) && near(c1.bx - c0.bx, -70, 1.5) && near(c1.by - c0.by, 50, 1.5), { from: c0, to: c1 });
  const ev = await events(a.page);
  check(`${label}: no click follows a drag`, !ev.log.some((e) => e.type === "click"), { types: ev.log.map((e) => e.type) });
  // The scene stops at its own edge.
  for (let i = 0; i < 12; i++) await drag(cdp, { x: b.x + b.w * 0.3, y: m.y }, { x: b.x + b.w * 0.95, y: m.y }, { steps: 6 });
  const e1 = await a.cam();
  await drag(cdp, { x: b.x + b.w * 0.3, y: m.y }, { x: b.x + b.w * 0.95, y: m.y }, { steps: 6 });
  const e2 = await a.cam();
  // The left edge of the scene (with its margin of 16 px) is at the box's left edge: the whole scene's left edge was at ref x.
  check(`${label}: the scene stops at its own edge`, near(e2.bx, e1.bx, 0.01) && e2.bx <= 0.5, { atEdge: e1, again: e2 });
  await drag(cdp, m, { x: m.x - 60, y: m.y });
  const e3 = await a.cam();
  check(`${label}: a drag back from the edge moves at once`, near(e3.bx - e2.bx, -60, 1.5), { from: e2, to: e3 });
  // From pinch to drag: one finger lifts, the other goes on without a jump.
  const p0 = { x: m.x - 45, y: m.y, id: 0 }, p1 = { x: m.x + 45, y: m.y, id: 1 };
  await drag(cdp, m, { x: m.x - 150, y: m.y - 80 });
  await send(cdp, "touchStart", [p0]); await wait(20);
  await send(cdp, "touchStart", [p0, p1]);
  for (let i = 1; i <= 8; i++) { await wait(16); await send(cdp, "touchMove", [p0, { ...p1, x: p1.x + 5 * i }]); }
  const held = { ...p1, x: p1.x + 40 };
  const before = await a.cam(250);
  // The protocol's touchEnd names the fingers that come up.
  await send(cdp, "touchEnd", [p0]);
  const lifted = await a.cam(250);
  for (let i = 1; i <= 8; i++) { await wait(16); await send(cdp, "touchMove", [{ ...held, x: held.x - 4 * i, y: held.y + 3 * i }]); }
  const dragged = await a.cam(250);
  await send(cdp, "touchEnd", []);
  await wait(150);
  check(`${label}: lifting one finger of a pinch moves nothing`, near(lifted.a, before.a, 0.001) && near(lifted.bx, before.bx, 0.5) && near(lifted.by, before.by, 0.5), { before, lifted });
  check(`${label}: the other finger goes on as a drag, without a jump`, near(dragged.a, lifted.a, 0.001) && near(dragged.bx - lifted.bx, -32, 1.5) && near(dragged.by - lifted.by, 24, 1.5), { lifted, dragged });
  await a.still();
  await events(a.page);
}

/** Taps, and gestures that must not select (FR-5, FR-10). */
async function tapChecks(a, label, { canClose = true } = {}) {
  const { cdp, page } = a;
  await a.wholeScene();
  if (canClose) await a.closeDetails();
  let f = await a.fr();
  let b = (await a.st()).box;
  // The whole scene: the tag of an agent away from the buttons and the caption.
  const pickTag = (frame, box) => realTags(frame).filter((t) => t.r[0] > 70 && t.r[2] < box.w - 10 && t.r[1] > 30 && t.r[3] < box.h - 10).sort((p, q) => p.r[1] - q.r[1])[0];
  let t = pickTag(f, b);
  await events(page);
  await tap(cdp, { x: b.x + tagMid(t).x, y: b.y + tagMid(t).y });
  let names = await a.names();
  const ev = await events(page);
  check(`${label}: a tap on a name tag selects that agent, with the whole scene showing`, names.includes(t.name) && ev.log.filter((e) => e.type === "click").length === 1, { tapped: t.name, at: t.r, selected: names, events: ev.log.map((e) => `${e.type}@${e.target}`) });
  if (canClose) await a.closeDetails();
  // A drag that ends on an agent, where the scene cannot move: nobody is selected.
  b = (await a.st()).box;
  f = await a.fr();
  t = pickTag(f, b);
  const on = { x: b.x + tagMid(t).x, y: b.y + tagMid(t).y };
  const before = await a.names();
  await drag(cdp, { x: on.x - 40, y: on.y }, on, { steps: 6 });
  const after1 = await a.names();
  await drag(cdp, on, { x: on.x + 40, y: on.y }, { steps: 6 });
  const after2 = await a.names();
  check(`${label}: a drag that ends or starts on an agent selects nobody, also where the scene cannot move`, String(after1) === String(before) && String(after2) === String(before), { before, afterEndOn: after1, afterStartOn: after2 });
  // A pinch with one finger on the agent.
  await two(cdp, on, { x: on.x + 90, y: on.y + 30 }, on, { x: on.x + 150, y: on.y + 50 });
  const after3 = await a.names();
  const c = await a.cam();
  check(`${label}: a pinch that starts on an agent zooms and selects nobody`, String(after3) === String(before) && c.a > 1.2, { selected: after3, cam: c });
  // Zoomed in: a tap on a tag in view.
  await pinch(cdp, { x: b.x + b.w * 0.55, y: b.y + b.h * 0.5 }, 60, 200);
  if (canClose) await a.closeDetails();
  b = (await a.st()).box;
  f = await a.fr();
  t = pickTag(f, b);
  const cz = await a.cam();
  await tap(cdp, { x: b.x + tagMid(t).x, y: b.y + tagMid(t).y });
  names = await a.names();
  check(`${label}: a tap selects the agent under it when zoomed in`, names.length === 1 && names[0] === t.name, { tapped: t.name, selected: names, scale: cz.a });
  if (canClose) await a.closeDetails();
  // A gesture that the system takes away: the scene stays, and the next touch works.
  b = (await a.st()).box;
  const m = { x: b.x + b.w * 0.55, y: b.y + b.h * 0.45 };
  const c0 = await a.cam();
  await events(page);
  await send(cdp, "touchStart", [m]);
  for (let i = 1; i <= 6; i++) { await wait(16); await send(cdp, "touchMove", [{ x: m.x - 8 * i, y: m.y + 5 * i }]); }
  const cMid = await a.cam(200);
  await send(cdp, "touchCancel", []);
  await wait(300);
  const cAfter = await a.cam();
  const evc = await events(page);
  check(`${label}: an interrupted drag leaves the scene where it is`, evc.log.some((e) => e.type === "pointercancel") && near(cAfter.bx, cMid.bx, 0.5) && near(cAfter.by, cMid.by, 0.5) && near(cMid.bx - c0.bx, -48, 1.5), { before: c0, atCancel: cMid, after: cAfter, types: evc.log.map((e) => e.type) });
  // Two fingers cancelled in the middle of a pinch.
  const p0 = { x: m.x - 50, y: m.y, id: 0 }, p1 = { x: m.x + 50, y: m.y, id: 1 };
  await send(cdp, "touchStart", [p0]); await wait(20);
  await send(cdp, "touchStart", [p0, p1]);
  for (let i = 1; i <= 5; i++) { await wait(16); await send(cdp, "touchMove", [p0, { ...p1, x: p1.x + 6 * i }]); }
  const cPinch = await a.cam(200);
  await send(cdp, "touchCancel", []);
  await wait(300);
  const cPinchAfter = await a.cam();
  check(`${label}: an interrupted pinch leaves the scene where it is`, near(cPinchAfter.a, cPinch.a, 0.001) && near(cPinchAfter.bx, cPinch.bx, 0.5) && cPinch.a > cAfter.a * 1.1, { atCancel: cPinch, after: cPinchAfter });
  // The next touch: one finger drags by what it moves, and a tap selects.
  const d0 = await a.cam();
  await drag(cdp, m, { x: m.x + 30, y: m.y - 20 });
  const d1 = await a.cam();
  check(`${label}: the next touch after an interrupted gesture drags normally`, near(d1.a, d0.a, 0.001) && near(d1.bx - d0.bx, 30, 1.5) && near(d1.by - d0.by, -20, 1.5), { from: d0, to: d1 });
  b = (await a.st()).box;
  f = await a.fr();
  t = pickTag(f, b);
  await tap(cdp, { x: b.x + tagMid(t).x, y: b.y + tagMid(t).y });
  names = await a.names();
  check(`${label}: and a tap after it selects`, names.length === 1 && names[0] === t.name, { tapped: t.name, selected: names });
  if (canClose) await a.closeDetails();
  await a.still();
}

/**
 * The selected agent under its tag: from the tag down to its feet, which stand in the middle of the yellow ring, and
 * 0.7 of the ring's radius to each side of them. The ring is wider than the body and may be cut (as in the checks of
 * the mouse build); a body at rest is about 0.85 of the radius wide to each side in screenshots, arms included, and
 * the app keeps 16 px around a narrower rectangle.
 */
function bodyOf(f, t) {
  const mid = tagMid(t);
  const ring = f.rings.filter((e) => e[3] === "#ffd54a" && e[1] > t.r[3]).map((e) => ({ e, d: Math.abs(e[0] - mid.x) })).sort((p, q) => p.d - q.d)[0]?.e ?? null;
  if (!ring) return null;
  return [ring[0] - 0.7 * ring[2], t.r[3], ring[0] + 0.7 * ring[2], ring[1]];
}

/** The selected agent and its tag are in the open part of the box and not behind the buttons (FR-6). */
async function shown(a, name) {
  const st = await a.st();
  const f = await a.fr(500);
  const t = realTags(f).find((x) => x.name === name);
  if (!t) return { ok: false, why: "tag not drawn", drawn: realTags(f).map((x) => `${x.name}@${Math.round(x.r[0])},${Math.round(x.r[1])}`), rings: f.rings, selected: await a.names(), st };
  const body = bodyOf(f, t);
  const b = st.box, p = st.panel;
  const side = p && p.w < b.w - 1 ? "right" : p ? "bottom" : null;
  const open = { right: side === "right" ? p.x - b.x : b.w, bottom: side === "bottom" ? p.y - b.y : b.h };
  if (!body) return { ok: false, why: "no ring under the tag", st };
  const rects = [t.r, body];
  const inside = rects.every((r) => r[0] >= -0.5 && r[1] >= -0.5 && r[2] <= open.right + 0.5 && r[3] <= open.bottom + 0.5);
  const col = st.buttons.length ? [st.buttons[0].box.x - b.x, st.buttons[0].box.y - b.y, st.buttons[2].box.x + st.buttons[2].box.w - b.x, st.buttons[2].box.y + st.buttons[2].box.h - b.y] : null;
  const behind = col ? rects.some((r) => touches(r, col)) : false;
  const underPanel = col && p ? touches([col[0] + b.x, col[1] + b.y, col[2] + b.x, col[3] + b.y], [p.x, p.y, p.x + p.w, p.y + p.h]) : false;
  return { ok: inside && !behind, inside, behind, side, tag: t.r, body, open, buttons: col, buttonsUnderPanel: underPanel, panel: p, box: b };
}

/** The lowest row of the scene's canvas with anything drawn on it, in CSS px from the top of the canvas. */
const lowestDrawn = (page) => page.evaluate(() => {
  const c = document.querySelector('[role="dialog"] [data-testid="pixel-canvas"]');
  const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  for (let y = c.height - 1; y >= 0; y--) {
    const row = y * c.width * 4;
    for (let x = 0; x < c.width; x++) if (d[row + x * 4 + 3] > 128) return (y + 1) / (c.width / c.getBoundingClientRect().width);
  }
  return -1;
});

/**
 * For an agent that is not wholly in the open part: whether the scene has gone as far as its own edge lets it (the
 * rule of the mouse build: an agent at the very edge of the room, or a tag that hangs over it, stays where the edge
 * puts it). Tried by dragging the scene further that way: at its edge it does not move.
 */
async function atEdge(a, s) {
  if (s.ok || !s.side || !s.tag) return s;
  const b = s.box;
  const from = { x: b.x + s.open.right * 0.5, y: b.y + s.open.bottom * 0.5 };
  const to = s.side === "right" ? { x: from.x - 60, y: from.y } : { x: from.x, y: from.y - 60 };
  const c0 = await a.cam();
  await drag(a.cdp, from, to);
  const c1 = await a.cam();
  const stuck = near(c1.bx, c0.bx, 0.05) && near(c1.by, c0.by, 0.05);
  // What sticks out is small: the tag or the ring, not the agent.
  const over = Math.max(0, ...[s.tag, s.body].map((r) => (s.side === "right" ? r[2] - s.open.right : r[3] - s.open.bottom)));
  return { ...s, ok: stuck && !s.behind && over <= 16, atTheScenesEdge: stuck, sticksOutBy: +over.toFixed(2), triedFrom: c0, triedTo: c1 };
}

/**
 * Those of `list` whose tag does not move while the scene stands still: agents at rest. The scene shows a selected
 * agent once and does not follow it, so a walking one may walk behind the panel a second later; that is not what
 * these checks are about. All of `list` when none is at rest.
 */
async function resting(a, list) {
  const stay = list.filter((t) => !WALKERS.has(t.name));
  if (stay.length) list = stay;
  await wait(400);
  const later = realTags(await a.fr(0));
  const still = list.filter((t) => { const n = later.find((x) => x.name === t.name); return n && near(n.r[0], t.r[0], 0.5) && near(n.r[1], t.r[1], 0.5); });
  return still.length ? still : list;
}

async function panelChecks(a, label, { turnTo = null, turnBack = null } = {}) {
  const { cdp, page } = a;
  await a.wholeScene();
  await a.closeDetails();
  let b = (await a.st()).box;
  let f = await a.fr();
  // The agent whose tag is lowest in the scene: the panel along the bottom would cover it. On the right: the one furthest right.
  const tags = await resting(a, realTags(f).filter((t) => t.r[0] > 70));
  const st0 = await a.st();
  const low = [...tags].sort((p, q) => q.r[3] - p.r[3])[0];
  const far = [...tags].sort((p, q) => q.r[2] - p.r[2])[0];
  const wide = st0.box.w >= 600;
  const first = wide ? far : low;
  const c0 = await a.cam();
  await tap(cdp, { x: b.x + tagMid(first).x, y: b.y + tagMid(first).y });
  await wait(500);
  let names = await a.names();
  const who = names[0];
  let s = await shown(a, who);
  let c = await a.cam();
  check(`${label}: with the whole scene showing, the tapped agent and its tag are visible beside the open panel, not behind the buttons, and the zoom stays`, s.ok && near(c.a, c0.a, 0.001) && s.side !== null, { tapped: first.name, selected: names, ...s, scale: c.a });
  check(`${label}: the buttons are not under the panel`, s.buttonsUnderPanel === false, { buttons: s.buttons, panel: s.panel });
  if (s.side === "bottom") {
    const st = await a.st();
    const last = st.buttons[2]?.box;
    check(`${label}: the buttons sit 8 px above the bottom panel`, !!last && near(st.panel.y - (last.y + last.h), 8, 0.6), { panelTop: st.panel.y, lastButtonBottom: last && last.y + last.h, panelHeight: st.panel.h, maxPanel: +(0.45 * DEVICES.phone.viewport.height).toFixed(1) });
  }
  if (turnTo) {
    await page.setViewportSize(turnTo);
    await wait(1200);
    s = await atEdge(a, await shown(a, who));
    check(`${label}: after turning the device the agent is in view again`, s.ok, { viewport: turnTo, ...s });
    check(`${label}: after turning, the buttons are not under the panel`, s.buttonsUnderPanel === false, { buttons: s.buttons, panel: s.panel });
    await page.setViewportSize(turnBack);
    await wait(1200);
    s = await atEdge(a, await shown(a, who));
    if (!s.ok) await page.screenshot({ path: new URL(`out/fail-${which}-wholeback.png`, import.meta.url).pathname });
    check(`${label}: and after turning it back`, s.ok, { viewport: turnBack, ...s });
  }
  await a.still();
  // Closing the panel restores the normal limits: the whole scene in its place.
  await a.closeDetails();
  const stc = await a.st();
  const cc = await a.cam();
  check(`${label}: closing the panel restores the whole scene in its normal position`, near(cc.a, 1, 0.001) && near(stc.canvas.h, st0.canvas.h, 0.5) && near(stc.canvas.y, st0.canvas.y, 0.5), { cam: cc, canvas: stc.canvas, was: st0.canvas });
  // Zoomed in: an agent whose tag is in the part the panel will cover.
  b = stc.box;
  await pinch(cdp, { x: b.x + b.w * 0.55, y: b.y + b.h * 0.5 }, 60, 300);
  await pinch(cdp, { x: b.x + b.w * 0.55, y: b.y + b.h * 0.5 }, 60, 110);
  f = await a.fr();
  const inView = (fr) => realTags(fr).filter((t) => !WALKERS.has(t.name) && t.r[0] > 70 && t.r[2] < b.w - 8 && t.r[1] > 30 && t.r[3] < b.h - 8);
  let visible = inView(f);
  // No tag in view at this place: move the scene until there is one.
  for (let i = 0; i < 12 && visible.length === 0; i++) {
    const m = { x: b.x + b.w * 0.6, y: b.y + b.h * 0.5 };
    await drag(cdp, m, { x: m.x + (i % 4 < 2 ? -110 : 110), y: m.y + (i < 6 ? -140 : 140) });
    visible = inView(await a.fr());
  }
  visible = await resting(a, visible);
  const target = wide ? [...visible].sort((p, q) => q.r[2] - p.r[2])[0] : [...visible].sort((p, q) => q.r[3] - p.r[3])[0];
  const cz0 = await a.cam();
  await tap(cdp, { x: b.x + tagMid(target).x, y: b.y + tagMid(target).y });
  await wait(600);
  names = await a.names();
  s = await shown(a, names[0]);
  if (!s.ok) await page.screenshot({ path: new URL(`out/fail-${which}-zoomtap.png`, import.meta.url).pathname });
  const cz = await a.cam();
  check(`${label}: zoomed in, the tapped agent is moved out from under the panel and the zoom stays`, s.ok && near(cz.a, cz0.a, 0.001) && names[0] === target.name, { tapped: target.name, selected: names, wasAt: target.r, ...s, scale: [cz0.a, cz.a], movedBy: [+(cz.bx - cz0.bx).toFixed(1), +(cz.by - cz0.by).toFixed(1)] });
  check(`${label}: zoomed in, the buttons are not under the panel`, s.buttonsUnderPanel === false, { buttons: s.buttons, panel: s.panel });
  if (turnTo) {
    await page.setViewportSize(turnTo);
    await wait(1200);
    s = await shown(a, names[0]);
    const ct = await a.fr();
    if (!s.ok) await page.screenshot({ path: new URL(`out/fail-${which}-turn.png`, import.meta.url).pathname });
    check(`${label}: zoomed in, after turning the device the agent is in view again`, s.ok, { viewport: turnTo, ...s });
    await page.setViewportSize(turnBack);
    await wait(1200);
    s = await shown(a, names[0]);
    if (!s.ok) await page.screenshot({ path: new URL(`out/fail-${which}-turnback.png`, import.meta.url).pathname });
    check(`${label}: zoomed in, and after turning it back`, s.ok, { viewport: turnBack, ...s });
  }
  // With the panel open the scene can move until its edge meets the panel, and no further.
  const stp = await a.st();
  if (stp.panel && stp.panel.w >= stp.box.w - 1) {
    const m = { x: stp.box.x + stp.box.w * 0.6, y: stp.box.y + 80 };
    for (let i = 0; i < 16; i++) await drag(cdp, { x: m.x, y: m.y + 200 }, { x: m.x, y: m.y }, { steps: 5 });
    const up1 = await a.cam();
    await drag(cdp, { x: m.x, y: m.y + 200 }, { x: m.x, y: m.y }, { steps: 5 });
    const up2 = await a.cam();
    // Read from the picture: the lowest thing drawn is as far above the panel as it is above the bottom of the box
    // once the panel is closed (the scene's own margin).
    const panelTop = stp.panel.y - stp.box.y;
    const gapOpen = panelTop - (await lowestDrawn(page));
    await page.screenshot({ path: new URL(`out/${which}-edge-open.png`, import.meta.url).pathname });
    await a.closeDetails();
    await wait(400);
    const stq = await a.st();
    const gapClosed = stq.box.h - (await lowestDrawn(page));
    const edgeOk = near(up2.by, up1.by, 0.01) && gapOpen > 0 && near(gapOpen, gapClosed, 1.5);
    check(`${label}: with the panel open the scene moves up until its bottom edge meets the panel, and no further`, edgeOk, { before: up1, cam: up2, panelTopInBox: panelTop, lowestDrawnAbovePanel: +gapOpen.toFixed(2), lowestDrawnAboveBoxBottomWhenClosed: +gapClosed.toFixed(2) });
  }
  await a.closeDetails();
  await a.still();
}

async function buttonChecks(a, label) {
  const { cdp, page } = a;
  await a.wholeScene();
  const st = await a.st();
  const b = st.box;
  const sizes = st.buttons.map((x) => [x.box.w, x.box.h]);
  const gaps = [st.buttons[1].box.y - (st.buttons[0].box.y + st.buttons[0].box.h), st.buttons[2].box.y - (st.buttons[1].box.y + st.buttons[1].box.h)];
  check(`${label}: three buttons of at least 44 x 44 px, 8 px from the left and bottom edge, 6 px apart`, st.buttons.length === 3 && sizes.every(([w, h]) => w >= 44 && h >= 44) && near(st.buttons[0].box.x - b.x, 8, 0.6) && near(b.y + b.h - (st.buttons[2].box.y + st.buttons[2].box.h), 8, 0.6) && gaps.every((g) => near(g, 6, 0.6)),
    { sizes, left: st.buttons[0].box.x - b.x, bottom: b.y + b.h - (st.buttons[2].box.y + st.buttons[2].box.h), gaps, disabled: st.buttons.map((x) => x.disabled) });
  const icons = await page.evaluate(() => [...document.querySelectorAll('[data-testid="pixel-zoom-buttons"] svg')].map((s) => { const r = s.getBoundingClientRect(); return [r.width, r.height]; }));
  check(`${label}: with 20 px icons`, icons.length === 3 && icons.every(([w, h]) => near(w, 20, 0.6) && near(h, 20, 0.6)), { icons });
  await page.evaluate(() => { window.__tips = []; });
  const c0 = await a.cam();
  const zin = st.buttons[0].box;
  await tap(cdp, { x: zin.x + zin.w / 2, y: zin.y + zin.h / 2 });
  await wait(500);
  const c1 = await a.cam();
  const before = await a.names();
  const zout = (await a.st()).buttons[1].box;
  await tap(cdp, { x: zout.x + zout.w / 2, y: zout.y + zout.h / 2 });
  await wait(500);
  const c2 = await a.cam();
  const tips = await page.evaluate(() => window.__tips);
  check(`${label}: a tap on a button zooms, opens no tooltip and selects nobody`, near(c1.a / c0.a, 1.5, 0.01) && near(c2.a, c0.a, 0.01) && tips.length === 0 && String(await a.names()) === String(before), { scales: [c0.a, c1.a, c2.a], tooltipsSeen: tips, selected: await a.names() });
  // After the taps the keyboard still opens a tooltip: the focus moves on from the button that was tapped last.
  await page.keyboard.press("Tab");
  await wait(900);
  const byKey = await page.evaluate(() => ({ focus: document.activeElement?.getAttribute("aria-label"), tips: [...document.querySelectorAll('[role="tooltip"]')].map((t) => t.textContent) }));
  check(`${label}: after a tap, the keyboard's focus on a button still opens its tooltip`, byKey.focus === "Show whole scene" && byKey.tips.some((t) => t.includes("Show whole scene")), byKey);
  await page.evaluate(() => document.activeElement?.blur());
  await wait(300);
  // A finger that goes down on a button and moves away starts no gesture.
  await tap(cdp, { x: zin.x + zin.w / 2, y: zin.y + zin.h / 2 });
  await wait(400);
  const d0 = await a.cam();
  await drag(cdp, { x: zin.x + zin.w / 2, y: zin.y + zin.h / 2 }, { x: zin.x + 150, y: zin.y - 120 });
  const d1 = await a.cam();
  check(`${label}: a finger that starts on a button does not move the scene`, near(d1.bx, d0.bx, 0.5) && near(d1.by, d0.by, 0.5) && near(d1.a, d0.a, 0.001), { from: d0, to: d1 });
  await a.wholeScene();
  await a.still();
}

const out = { which, at: new Date().toISOString() };
if (which === "phone") {
  const { api: a, st0 } = await session("phone", "normal");
  out.env = { viewport: DEVICES.phone.viewport, dpr: st0.dpr, size: st0.size, box: st0.box, canvas: st0.canvas };
  const p0 = await a.still();
  check("phone: the view fills the window, and every touch on the scene is the scene's", st0.size === "full" && p0.touchAction.join() === "none,none", { size: st0.size, touchAction: p0.touchAction });
  await buttonChecks(a, "phone");
  // FR-1, FR-9: a pinch that starts on the empty space above, and below, the room.
  for (const [where, y] of [["above", st0.box.y + 50], ["below", st0.box.y + st0.box.h - 50]]) {
    await a.wholeScene();
    const m = { x: st0.box.x + st0.box.w * 0.62, y };
    const inRoom = y > st0.canvas.y && y < st0.canvas.y + st0.canvas.h;
    await events(a.page);
    await pinch(a.cdp, m, 60, 150);
    const c = await a.cam();
    const p = await a.still();
    const ev = await events(a.page);
    check(`phone: a pinch on the empty space ${where} the room zooms the scene and not the page`, !inRoom && near(c.a, 2.5, 0.02) && p.vv.scale === 1 && ev.log.filter((e) => e.type === "pointerdown").every((e) => e.target === "pixel-scene"), { fingersAtY: y, room: [st0.canvas.y, st0.canvas.y + st0.canvas.h], cam: c, page: p.vv, downOn: ev.log.filter((e) => e.type === "pointerdown").map((e) => e.target) });
  }
  await pinchAndLimits(a, "phone", { centred: true });
  await dragChecks(a, "phone");
  await tapChecks(a, "phone");
  await panelChecks(a, "phone", { turnTo: DEVICES.sideways.viewport, turnBack: DEVICES.phone.viewport });
  out.errors = a.errors;
  await a.browser.close();
} else if (which === "panel") {
  const { api: a } = await session("phone", "normal");
  await panelChecks(a, "phone", { turnTo: DEVICES.sideways.viewport, turnBack: DEVICES.phone.viewport });
  await a.browser.close();
} else if (which === "panelSideways") {
  const { api: a } = await session("sideways", "normal");
  await panelChecks(a, "sideways", { turnTo: DEVICES.phone.viewport, turnBack: DEVICES.sideways.viewport });
  await a.browser.close();
} else if (which === "sideways") {
  const { api: a, st0 } = await session("sideways", "normal");
  out.env = { viewport: DEVICES.sideways.viewport, dpr: st0.dpr, size: st0.size, box: st0.box, canvas: st0.canvas };
  const p0 = await a.still();
  check("sideways: the view fills the window, and every touch on the scene is the scene's", st0.size === "full" && p0.touchAction.join() === "none,none", { size: st0.size, touchAction: p0.touchAction });
  await buttonChecks(a, "sideways");
  await pinchAndLimits(a, "sideways");
  await dragChecks(a, "sideways");
  await tapChecks(a, "sideways");
  await panelChecks(a, "sideways", { turnTo: DEVICES.phone.viewport, turnBack: DEVICES.sideways.viewport });
  out.errors = a.errors;
  await a.browser.close();
} else if (which === "tabletFull") {
  const { api: a, st0 } = await session("tablet", "full");
  out.env = { viewport: DEVICES.tablet.viewport, dpr: st0.dpr, size: st0.size, box: st0.box, canvas: st0.canvas };
  const p0 = await a.still();
  check("tablet, full size: every touch on the scene is the scene's", st0.size === "full" && p0.touchAction.join() === "none,none", { size: st0.size, touchAction: p0.touchAction });
  await buttonChecks(a, "tablet, full size");
  for (const [where, y] of [["above", st0.box.y + 60], ["below", st0.box.y + st0.box.h - 60]]) {
    await a.wholeScene();
    const m = { x: st0.box.x + st0.box.w * 0.6, y };
    const inRoom = y > st0.canvas.y && y < st0.canvas.y + st0.canvas.h;
    await events(a.page);
    await pinch(a.cdp, m, 80, 200);
    const c = await a.cam();
    const p = await a.still();
    const ev = await events(a.page);
    check(`tablet, full size: a pinch on the empty space ${where} the room zooms the scene and not the page`, !inRoom && near(c.a, 2.5, 0.02) && p.vv.scale === 1 && ev.log.filter((e) => e.type === "pointerdown").every((e) => e.target === "pixel-scene"), { fingersAtY: y, room: [st0.canvas.y, st0.canvas.y + st0.canvas.h], cam: c, page: p.vv });
  }
  await pinchAndLimits(a, "tablet, full size", { centred: true });
  await dragChecks(a, "tablet, full size");
  await tapChecks(a, "tablet, full size");
  await panelChecks(a, "tablet, full size", { turnTo: DEVICES.tabletWide.viewport, turnBack: DEVICES.tablet.viewport });
  out.errors = a.errors;
  await a.browser.close();
} else if (which === "tabletNormal") {
  const { api: a, st0 } = await session("tablet", "normal");
  const { cdp, page } = a;
  out.env = { viewport: DEVICES.tablet.viewport, dpr: st0.dpr, size: st0.size, box: st0.box, canvas: st0.canvas };
  const p0 = await a.still();
  check("tablet, normal size: with the whole scene showing, one finger is left to the browser for scrolling up and down", st0.size === "normal" && p0.touchAction.join() === "pan-y,pan-y", { size: st0.size, touchAction: p0.touchAction });
  await buttonChecks(a, "tablet, normal size");
  await pinchAndLimits(a, "tablet, normal size");
  await dragChecks(a, "tablet, normal size");
  await tapChecks(a, "tablet, normal size", { canClose: false });
  // FR-4: turned sideways the window is lower than the scene with its details, so it scrolls.
  await a.wholeScene();
  await page.setViewportSize(DEVICES.tabletWide.viewport);
  await wait(1200);
  let st = await a.st();
  const f = await a.fr();
  const t = realTags(f).filter((x) => x.r[0] > 70)[0];
  await tap(cdp, { x: st.box.x + tagMid(t).x, y: st.box.y + tagMid(t).y });
  await wait(500);
  st = await a.st();
  const pa = await a.still();
  const ref2 = await a.fr();
  check("tablet, normal size: the window can scroll once details are open below the scene", st.dialogScrolls === true && pa.touchAction.join() === "pan-y,pan-y", { dialogScrolls: st.dialogScrolls, extra: pa.dialogScrolls, scrollTop: st.dialogScrollTop, selected: await a.names(), touchAction: pa.touchAction });
  // Scroll back to the top by hand, then one finger up the scene.
  await page.evaluate(() => { document.querySelector('[data-slot="dialog-content"]').scrollTop = 0; });
  await wait(200);
  st = await a.st();
  const m = { x: st.box.x + st.box.w * 0.6, y: st.box.y + st.box.h * 0.6 };
  await events(page);
  const before = await a.fr();
  await drag(cdp, m, { x: m.x, y: m.y - 120 }, { steps: 10 });
  await wait(400);
  const st1 = await a.st();
  const ev = await events(page);
  const after = await a.fr();
  // Judged by the agents at rest: one that walks moves its tag by itself (Nova walked in three runs of four).
  const calm = (await resting(a, realTags(after))).map((x) => x.name);
  const tagsSame = calm.length >= realTags(before).length - WALKERS.size - 1 && calm.every((n) => { const was = realTags(before).find((y) => y.name === n), is = realTags(after).find((y) => y.name === n); return was && is && near(is.r[0], was.r[0], 1) && near(is.r[1], was.r[1], 1); });
  check("tablet, normal size: one finger on the whole scene scrolls the window, and the scene itself stays", st1.dialogScrollTop > 20 && ev.log.some((e) => e.type === "pointercancel") && tagsSame && st1.buttons.find((x) => x.name === "Show whole scene")?.disabled === "true", { scrollTop: [0, st1.dialogScrollTop], types: ev.log.map((e) => e.type), names: await a.names(), tagsSame, atRest: calm.length, of: realTags(before).length, whole: st1.buttons.find((x) => x.name === "Show whole scene")?.disabled, tagsBefore: realTags(before).map((x) => [x.name, ...x.r.map((v) => Math.round(v))]), tagsAfter: realTags(after).map((x) => [x.name, ...x.r.map((v) => Math.round(v))]) });
  await a.still();
  // Zoomed in, the same finger moves the scene and the window stays.
  await page.evaluate(() => { document.querySelector('[data-slot="dialog-content"]').scrollTop = 0; });
  await wait(200);
  st = await a.st();
  const mz = { x: st.box.x + st.box.w * 0.6, y: st.box.y + st.box.h * 0.5 };
  await pinch(cdp, mz, 80, 240);
  const pz = await a.still();
  const stz = await a.st();
  const zoomed = stz.buttons.find((x) => x.name === "Show whole scene")?.disabled !== "true";
  check("tablet, normal size: a pinch on the whole scene zooms the scene and not the page, and the scene then takes every touch", zoomed && pz.vv.scale === 1 && pz.touchAction.join() === "none,none", { zoomed, page: pz.vv, touchAction: pz.touchAction, scrollTop: stz.dialogScrollTop });
  const top0 = stz.dialogScrollTop;
  const fz0 = await a.fr();
  const calmZ = (await resting(a, realTags(fz0))).map((x) => x.name);
  await drag(cdp, mz, { x: mz.x, y: mz.y - 120 }, { steps: 10 });
  await wait(300);
  const stz1 = await a.st();
  const fz1 = await a.fr();
  const moved = realTags(fz1).filter((x) => calmZ.includes(x.name)).map((x) => { const was = realTags(fz0).find((y) => y.name === x.name); return was ? x.r[1] - was.r[1] : null; }).filter((v) => v !== null);
  check("tablet, normal size: once zoomed in, a drag on the scene moves the scene and never scrolls the window", stz1.dialogScrollTop === top0 && moved.length > 0 && moved.every((d) => near(d, -120, 2.5)), { scrollTop: [top0, stz1.dialogScrollTop], tagsMovedBy: moved.slice(0, 5) });
  await a.still();
  // The slide back to the whole scene: until it has ended the touch is still the scene's (local review).
  await page.evaluate(() => {
    const box = document.querySelector('[data-slot="dialog-content"] [data-slot="pixel-scene"]');
    const w = (window.__slide = { click: null, samples: [] });
    document.addEventListener("click", () => {
      if (w.click !== null) return;
      w.click = performance.now();
      const tick = () => { const t = performance.now() - w.click; w.samples.push([Math.round(t), getComputedStyle(box).touchAction]); if (t < 700) requestAnimationFrame(tick); };
      tick();
    }, true);
  });
  const whole = (await a.st()).buttons.find((x) => x.name === "Show whole scene");
  await tap(cdp, { x: whole.box.x + whole.box.w / 2, y: whole.box.y + whole.box.h / 2 });
  await wait(700);
  const slide = await page.evaluate(() => window.__slide.samples);
  const firstPanY = slide.find((x) => x[1] === "pan-y");
  check("tablet, normal size: during the slide back to the whole scene the touch is still the scene's, and after it one finger scrolls again", slide.length > 3 && slide[0][1] === "none" && firstPanY && firstPanY[0] >= 180 && slide[slide.length - 1][1] === "pan-y", { samples: slide.length, first: slide[0], firstPanY, last: slide[slide.length - 1] });
  // Two fingers that rest on the whole scene and tremble by half a pixel zoom nothing (local review).
  const stw = await a.st();
  const rest = { x: stw.box.x + stw.box.w * 0.5, y: stw.box.y + stw.box.h * 0.5 };
  await send(cdp, "touchStart", [{ x: rest.x - 60, y: rest.y, id: 0 }]);
  await wait(20);
  await send(cdp, "touchStart", [{ x: rest.x - 60, y: rest.y, id: 0 }, { x: rest.x + 60, y: rest.y, id: 1 }]);
  for (let i = 0; i < 12; i++) { await wait(20); await send(cdp, "touchMove", [{ x: rest.x - 60, y: rest.y, id: 0 }, { x: rest.x + 60 + (i % 2 ? -0.5 : 0.5), y: rest.y, id: 1 }]); }
  await wait(100);
  const str = await a.st();
  const evr = await events(page);
  // Then apart for good: the pinch itself is not held up.
  for (let i = 1; i <= 10; i++) { await wait(16); await send(cdp, "touchMove", [{ x: rest.x - 60 - 6 * i, y: rest.y, id: 0 }, { x: rest.x + 60 + 6 * i, y: rest.y, id: 1 }]); }
  await wait(60);
  await send(cdp, "touchEnd", []);
  await wait(400);
  const stp = await a.st();
  check("tablet, normal size: two fingers that rest and tremble on the whole scene zoom nothing, and a pinch from there still zooms", str.buttons.find((x) => x.name === "Show whole scene")?.disabled === "true" && near(str.canvas.h, stw.canvas.h, 0.5) && evr.log.filter((e) => e.type === "pointermove").length + Object.values(evr.moves).reduce((n, v) => n + v, 0) > 0 && stp.buttons.find((x) => x.name === "Show whole scene")?.disabled !== "true",
    { canvasHeight: [stw.canvas.h, str.canvas.h, stp.canvas.h], wholeAfterRest: str.buttons.find((x) => x.name === "Show whole scene")?.disabled, movesSeen: evr.moves, afterPinch: stp.buttons.find((x) => x.name === "Show whole scene")?.disabled });
  await a.wholeScene();
  out.errors = a.errors;
  await a.browser.close();
} else if (which === "low") {
  // A window too low for the buttons above the bottom panel: they are hidden until it closes (PRD detail 5).
  DEVICES.low = { viewport: { width: 600, height: 420 }, dpr: 2 };
  const { api: a, st0 } = await session("low", "normal");
  out.env = { viewport: DEVICES.low.viewport, dpr: st0.dpr, size: st0.size, box: st0.box, canvas: st0.canvas };
  check("low window: the buttons show while no panel is open", st0.buttons.length === 3, { buttons: st0.buttons.map((b) => b.box), box: st0.box });
  const f = await a.fr();
  const t = realTags(f).filter((x) => x.r[0] > 70)[0];
  await tap(a.cdp, { x: st0.box.x + tagMid(t).x, y: st0.box.y + tagMid(t).y });
  await wait(500);
  // Enough room above the panel: the buttons show, 8 px above it.
  const st1 = await a.st();
  const left = st1.panel ? st1.panel.y - st1.box.y : null;
  const last1 = st1.buttons[2]?.box;
  check("low window: with 152 px or more of the scene above the bottom panel, the buttons show 8 px above it", st1.panel !== null && st1.panel.w >= st1.box.w - 1 && left >= 152 && st1.buttons.length === 3 && near(st1.panel.y - (last1.y + last1.h), 8, 0.6), { sceneLeftAbovePanel: left, panel: st1.panel, box: st1.box, buttons: st1.buttons.map((x) => x.box), selected: await a.names() });
  // A lower window: less than 152 px is left, and the buttons are hidden.
  await a.page.setViewportSize({ width: 600, height: 360 });
  await wait(900);
  const st3 = await a.st();
  const left3 = st3.panel ? st3.panel.y - st3.box.y : null;
  await a.page.screenshot({ path: new URL("out/low-hidden.png", import.meta.url).pathname });
  check("low window: with less than 152 px of the scene above the bottom panel, the buttons are hidden", st3.panel !== null && st3.panel.w >= st3.box.w - 1 && left3 < 152 && left3 > 100 && st3.buttons.length === 0, { sceneLeftAbovePanel: left3, panel: st3.panel, box: st3.box, buttons: st3.buttons.length });
  await a.page.setViewportSize({ width: 600, height: 420 });
  await wait(900);
  const st4 = await a.st();
  check("low window: they are back when the window is higher again", st4.buttons.length === 3, { sceneLeftAbovePanel: st4.panel ? st4.panel.y - st4.box.y : null, buttons: st4.buttons.length });
  await a.page.setViewportSize({ width: 600, height: 360 });
  await wait(900);
  await a.closeDetails();
  const st2 = await a.st();
  check("low window: and back when the panel closes", st2.buttons.length === 3 && st2.panel === null, { buttons: st2.buttons.length, box: st2.box });
  out.errors = a.errors;
  await a.browser.close();
}
check(`${which}: the page behind never zoomed or scrolled`, worst.scale === 1 && worst.scroll === 0, worst);
// The check that reads the scene's pixels makes Chromium advise `willReadFrequently`: that is this script's reading, not the app.
out.errors = (out.errors ?? []).filter((e) => !/Multiple readback operations using getImageData/.test(e.text ?? ""));
check(`${which}: no console errors`, out.errors.length === 0, { errors: out.errors });
out.results = results;
out.passed = results.filter((r) => r.ok).length;
out.failed = results.filter((r) => !r.ok).length;
writeFileSync(new URL(outfile, import.meta.url), JSON.stringify(out, null, 1));
console.log(`\n${which}: ${out.passed} passed, ${out.failed} failed`);
process.exit(out.failed ? 1 : 0);
