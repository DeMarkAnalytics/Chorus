// Memory of the bitmaps the scene keeps: every canvas made in the page that is still alive after a garbage collection,
// at 4 bytes per pixel, by kind. usage: PZP_BASE=... node mem.mjs [dpr=2] [size=full]
import { launch, openWorkspace, touch, pick } from "./lib.mjs";
import { writeFileSync } from "node:fs";
const dpr = Number(process.argv[2] ?? 2), size = process.argv[3] ?? "full";
const viewport = size === "full" ? { width: 1920, height: 1080 } : { width: 1440, height: 900 };
touch();
const { browser, ctx } = await launch({ dpr, viewport, size, args: ["--js-flags=--expose-gc"] });
await ctx.addInitScript(() => {
  const made = (window.__canvases = []);
  const create = document.createElement.bind(document);
  document.createElement = (tag, ...rest) => { const el = create(tag, ...rest); if (String(tag).toLowerCase() === "canvas") made.push(new WeakRef(el)); return el; };
});
const page = await ctx.newPage();
const { dialog, canvas, box } = await openWorkspace(page);
await page.waitForTimeout(6000);
const b = await box.boundingBox();
const at = (fx, fy) => [b.x + b.width * fx, b.y + b.height * fy];
const wheel = async (fx, fy, notches) => { await page.mouse.move(...at(fx, fy)); for (let i = 0; i < Math.abs(notches); i++) { await page.mouse.wheel(0, notches < 0 ? -100 : 100); await page.waitForTimeout(30); } };
const drag = async (fx, fy, dx, dy) => { const [x, y] = at(fx, fy); await page.mouse.move(x, y); await page.mouse.down(); for (let i = 1; i <= 12; i++) { await page.mouse.move(x + (dx * i) / 12, y + (dy * i) / 12); await page.waitForTimeout(20); } await page.mouse.up(); };
const rows = [];
const read = async (name) => {
  await page.waitForTimeout(2500);
  const r = await page.evaluate(async () => {
    for (let i = 0; i < 3; i++) { globalThis.gc?.(); await new Promise((ok) => setTimeout(ok, 120)); }
    const main = document.querySelector('[data-testid="pixel-canvas"]');
    const piece = Math.round(256 * devicePixelRatio);
    const by = { scene: [0, 0], full: [0, 0], pieces: [0, 0], strips: [0, 0], other: [0, 0] };
    for (const ref of window.__canvases) {
      const c = ref.deref();
      if (!c || c.width * c.height === 0) continue;
      const bytes = c.width * c.height * 4;
      // Tinted character strips are a row of frames: much wider than high, or as high as one frame of the sheet.
      const kind = c === main ? "scene" : c.width === main.width && c.height === main.height ? "full" : c.width === piece && c.height === piece ? "pieces" : c.isConnected ? "other" : c.width > 3 * c.height || c.height % 354 === 0 ? "strips" : "other";
      by[kind][0]++; by[kind][1] += bytes;
    }
    return { gc: typeof globalThis.gc === "function", canvas: [main.width, main.height], by };
  });
  rows.push({ name, ...r });
  const mb = (v) => (v / 1048576).toFixed(1);
  console.log(`${name}: canvas ${r.canvas.join(" x ")}; full-size bitmaps ${r.by.full[0]} (${mb(r.by.full[1])} MiB), pieces ${r.by.pieces[0]} (${mb(r.by.pieces[1])} MiB), other kept bitmaps ${r.by.other[0]} (${mb(r.by.other[1])} MiB), character strips ${r.by.strips[0]} (${mb(r.by.strips[1])} MiB)${r.gc ? "" : " [no gc]"}`);
};
await read("whole scene, before any zoom");
await wheel(0.45, 0.5, -2);
await read("zoomed 1.44 times, at rest (all 20 agents in view)");
await wheel(0.3, 0.45, -4);
await read("zoomed 3 times over the desks, at rest");
await wheel(0.6, 0.6, -12);
await read("at the zoom limit, at rest");
await drag(0.4, 0.4, 420, 260);
await drag(0.6, 0.6, -700, -333);
await read("after two drags at the limit");
await wheel(0.5, 0.5, 40);
await read("whole scene again");
await wheel(0.45, 0.5, -2);
await read("zoomed 1.44 times again");
writeFileSync(`out/mem-dpr${dpr}-${size}.json`, JSON.stringify(rows, null, 1));
await browser.close();
