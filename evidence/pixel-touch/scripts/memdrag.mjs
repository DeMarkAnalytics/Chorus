// The most memory the kept bitmaps take while the scene is dragged with one finger across the whole room at the zoom
// limit: every canvas made in the page that is still alive after a garbage collection, at 4 bytes per pixel, by kind.
// Method of pzp memdrag.mjs (the mouse build), with real touch input. The drag goes to the top left corner, then left
// and right across the room in rows, until the scene no longer moves. Reduced motion, so the picture changes only
// when the scene moves, and an edge is found by a picture that stays.
// usage: node memdrag.mjs [device=phone] [dpr=3]
import { launch, openWorkspace, touch } from "./lib.mjs";
import { DEVICES, drag as fingerDrag, pinch } from "./touchlib.mjs";
import { writeFileSync } from "node:fs";
import os from "node:os";
const device = process.argv[2] ?? "phone", dpr = Number(process.argv[3] ?? 3);
touch();
const { browser, ctx } = await launch({ dpr, viewport: DEVICES[device].viewport, mobile: true, size: "full", reducedMotion: "reduce", args: ["--js-flags=--expose-gc"] });
await ctx.addInitScript(() => {
  const made = (window.__canvases = []);
  const create = document.createElement.bind(document);
  document.createElement = (tag, ...rest) => { const el = create(tag, ...rest); if (String(tag).toLowerCase() === "canvas") made.push(new WeakRef(el)); return el; };
});
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const { dialog, box, canvas } = await openWorkspace(page);
await page.waitForTimeout(6000);
const count = await dialog.locator("text=/\\d+ agents/").first().innerText().catch(() => "?");
const b = await box.boundingBox();
// The canvas of the whole scene: the floor bitmap and the whole scene's picture have its size.
const wholeSize = await canvas.evaluate((c) => [c.width, c.height]);
const read = () => page.evaluate(async ([fw, fh]) => {
  for (let i = 0; i < 3; i++) { globalThis.gc?.(); await new Promise((ok) => setTimeout(ok, 60)); }
  const main = document.querySelector('[data-testid="pixel-canvas"]');
  const piece = Math.round(256 * devicePixelRatio);
  const by = { scene: [0, 0], full: [0, 0], pieces: [0, 0], strips: [0, 0], other: [0, 0] };
  const sizes = {};
  for (const ref of window.__canvases) {
    const c = ref.deref();
    if (!c || c.width * c.height === 0) continue;
    const kind = c === main ? "scene" : c.width === fw && c.height === fh ? "full" : c.width === piece && c.height === piece ? "pieces" : c.isConnected ? "other" : c.width > 3 * c.height || c.height % 354 === 0 ? "strips" : "other";
    by[kind][0]++; by[kind][1] += c.width * c.height * 4;
    if (kind === "other") sizes[`${c.width}x${c.height}`] = (sizes[`${c.width}x${c.height}`] ?? 0) + 1;
  }
  // A small copy of the scene, to tell whether it moved.
  const small = document.createElement("canvas"); small.width = 54; small.height = 96;
  const x = small.getContext("2d", { willReadFrequently: true }); x.drawImage(main, 0, 0, 54, 96);
  const d = x.getImageData(0, 0, 54, 96).data; let h = 0; for (let i = 0; i < d.length; i++) h = (h * 31 + d[i]) | 0;
  small.width = 0;
  return { gc: typeof globalThis.gc === "function", canvas: [main.width, main.height], by, sizes, look: h };
}, wholeSize);
const mb = (v) => +(v / 1048576).toFixed(1);
const whole = await read();
const mid = { x: b.x + b.width * 0.5, y: b.y + b.height * 0.5 };
await pinch(cdp, mid, 40, 300);
await pinch(cdp, mid, 40, 300);
await page.waitForTimeout(3000);
const zoomIn = await page.getByRole("button", { name: "Zoom in" }).getAttribute("aria-disabled");
const rest = await read();
// One leg of a drag: most of the view's width or height, in 12 moves.
const drag = async (dx, dy) => {
  const from = { x: mid.x - dx / 2, y: mid.y - dy / 2 };
  await fingerDrag(cdp, from, { x: from.x + dx, y: from.y + dy }, { steps: 12, stepMs: 25 });
  await page.waitForTimeout(350);
  return read();
};
const W = Math.round(b.width * 0.8), H = Math.round(b.height * 0.8);
let last = rest, legs = 0;
const peak = { pieces: [0, 0], other: [0, 0], full: [0, 0], sum: 0, sizes: {} };
const note = (r) => {
  const sum = r.by.pieces[1] + r.by.other[1] + r.by.full[1];
  for (const k of ["pieces", "other", "full"]) if (r.by[k][1] > peak[k][1]) { peak[k] = [...r.by[k]]; if (k === "other") peak.sizes = r.sizes; }
  if (sum > peak.sum) peak.sum = sum;
};
note(rest);
// Until a leg no longer moves the scene: that way is at its edge.
const go = async (dx, dy, most = 60) => { let moved = 0; for (let i = 0; i < most; i++) { const r = await drag(dx, dy); legs++; note(r); const same = r.look === last.look; last = r; if (same) break; moved++; } return moved; };
await go(W, 0); await go(0, H);
let rows = 0, dir = -1;
for (;;) {
  await go(dir * W, 0);
  rows++;
  dir = -dir;
  if ((await go(0, -H, 1)) === 0) break;
}
const out = {
  device, dpr, agents: count, hostLoad: +os.loadavg()[0].toFixed(1), box: [b.width, b.height], canvasWhole: wholeSize, canvasZoomed: rest.canvas, zoomInDisabledAtLimit: zoomIn, gc: rest.gc, legs, rows,
  wholeScene: { full: [whole.by.full[0], mb(whole.by.full[1])], pieces: whole.by.pieces[0], other: [whole.by.other[0], mb(whole.by.other[1])] },
  atRestAtLimit: { full: [rest.by.full[0], mb(rest.by.full[1])], pieces: [rest.by.pieces[0], mb(rest.by.pieces[1])], other: [rest.by.other[0], mb(rest.by.other[1])] },
  highestWhileDragging: { pieces: [peak.pieces[0], mb(peak.pieces[1])], agentAreasAndOther: [peak.other[0], mb(peak.other[1])], otherSizes: peak.sizes, full: [peak.full[0], mb(peak.full[1])], piecesAreasAndFullTogether: mb(peak.sum) },
  afterTheDrag: { pieces: [last.by.pieces[0], mb(last.by.pieces[1])], other: [last.by.other[0], mb(last.by.other[1])] },
  pieceMiB: mb((256 * dpr) ** 2 * 4), limitOfPieces: (Math.ceil(b.width / 256) + 1 + 2) * (Math.ceil(b.height / 256) + 1 + 2), pageErrors: errors.length,
};
console.log(JSON.stringify(out, null, 1));
writeFileSync(new URL(`./out/memdrag-${device}-dpr${dpr}.json`, import.meta.url).pathname, JSON.stringify(out, null, 1));
await browser.close();
