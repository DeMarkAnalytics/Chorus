// AC-1: window and scene boxes at four desktop viewports, both sizes, then a live browser resize.
// usage: node measure.mjs [hidden|overlay]   (default: classic scrollbars that take layout space; hidden: headless default,
// scrollbars not drawn but their gutter still reserved; overlay: Chrome's OverlayScrollbar feature, no gutter at all)
import { launch, openWorkspace, boxes, touch, caption, watchConsole } from "./lib.mjs";
import { writeFileSync } from "node:fs";
const mode = ["hidden", "overlay"].includes(process.argv[2]) ? process.argv[2] : "classic";
const scrollbars = mode === "classic" ? "classic" : "overlay";
const args = mode === "overlay" ? ["--enable-features=OverlayScrollbar"] : [];
const VIEWPORTS = [[1280, 720], [1440, 900], [1920, 1080], [2560, 1440]];

// Bounding box of everything drawn on the scene canvas (alpha > 0), in CSS px, and the clear margin on each side.
const drawn = (page) => page.evaluate(() => {
  const c = document.querySelector('[role="dialog"] [data-testid="pixel-canvas"]');
  const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (d[(y * c.width + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const k = c.width / c.getBoundingClientRect().width;
  return { left: +(x0 / k).toFixed(1), top: +(y0 / k).toFixed(1), right: +((c.width - 1 - x1) / k).toFixed(1), bottom: +((c.height - 1 - y1) / k).toFixed(1), w: +((x1 - x0 + 1) / k).toFixed(1), h: +((y1 - y0 + 1) / k).toFixed(1) };
});

function check(b, d, size) {
  const { viewport: v, dialog: g, area: a, canvas: c } = b;
  const inside = (i, o) => i.x >= o.x - 0.01 && i.y >= o.y - 0.01 && i.x + i.w <= o.x + o.w + 0.01 && i.y + i.h <= o.y + o.h + 0.01;
  const wantW = Math.min(0.9 * v.w, 1400);
  const windowOk = size === "full"
    ? g.x === 0 && g.y === 0 && g.w === v.w && g.h === v.h
    : Math.abs(g.w - wantW) < 0.51 && g.h <= 0.9 * v.h + 0.01 && Math.abs(g.x + g.w / 2 - v.w / 2) < 0.51 && Math.abs(g.y + g.h / 2 - v.h / 2) < 0.51;
  return {
    windowOk,
    wantW: size === "full" ? v.w : wantW, maxH: size === "full" ? v.h : 0.9 * v.h,
    noScroll: !b.dialogScroll.scrolls && b.page.scrollH <= v.h && b.page.scrollW <= v.w,
    sceneInside: inside(c, a) && inside(a, g) && inside(g, { x: 0, y: 0, w: v.w, h: v.h }),
    // Nothing drawn touches the canvas edge: the scene is not cropped.
    uncropped: d.left >= 1 && d.top >= 1 && d.right >= 1 && d.bottom >= 1,
    limitedBy: d.left <= 13.5 ? "width" : "height",
  };
}
const snap = async (page) => {
  const b = await boxes(page);
  b.page = await page.evaluate(() => ({ scrollH: document.documentElement.scrollHeight, scrollW: document.documentElement.scrollWidth }));
  return b;
};

const rows = [];
for (const size of ["normal", "full"]) {
  for (const [width, height] of VIEWPORTS) {
    touch();
    const { browser, ctx } = await launch({ viewport: { width, height }, size, scrollbars, args });
    const page = await ctx.newPage();
    const log = watchConsole(page);
    const { dialog } = await openWorkspace(page);
    await page.waitForTimeout(3500);
    const b = await snap(page);
    const d = await drawn(page);
    const row = { size, viewport: `${width}x${height}`, agents: await caption(dialog), window: b.dialog, area: b.area, canvas: b.canvas, drawn: d, ...check(b, d, size), console: log.length };
    // Resize the open browser to each other viewport and compare with a fresh open there (filled in below).
    row.afterResize = {};
    for (const [w2, h2] of VIEWPORTS.filter(([w]) => w !== width)) {
      await page.setViewportSize({ width: w2, height: h2 });
      await page.waitForTimeout(1200);
      const b2 = await snap(page);
      const d2 = await drawn(page);
      row.afterResize[`${w2}x${h2}`] = { window: b2.dialog, canvas: b2.canvas, drawn: d2, ...check(b2, d2, size) };
    }
    rows.push(row);
    await browser.close();
  }
}
// A resized view must match a view opened at that size.
for (const row of rows) for (const [vp, after] of Object.entries(row.afterResize)) {
  const fresh = rows.find((r) => r.size === row.size && r.viewport === vp);
  after.sameAsFresh = JSON.stringify([after.window, after.canvas]) === JSON.stringify([fresh.window, fresh.canvas]);
}
writeFileSync(`out/measure-${mode}.json`, JSON.stringify(rows, null, 1));
const f = (b) => `${b.w}x${b.h}@${b.x},${b.y}`;
for (const r of rows) {
  console.log(`${r.size.padEnd(6)} ${r.viewport.padEnd(9)} ${r.agents} | window ${f(r.window)} (want w ${r.wantW}, max h ${r.maxH}) ok=${r.windowOk} | canvas ${f(r.canvas)} by ${r.limitedBy} | drawn ${r.drawn.w}x${r.drawn.h} margins L${r.drawn.left} T${r.drawn.top} R${r.drawn.right} B${r.drawn.bottom} | noScroll=${r.noScroll} inside=${r.sceneInside} uncropped=${r.uncropped} console=${r.console}`);
  for (const [vp, a] of Object.entries(r.afterResize)) console.log(`         -> resized to ${vp}: window ${f(a.window)} canvas ${f(a.canvas)} ok=${a.windowOk} noScroll=${a.noScroll} inside=${a.sceneInside} uncropped=${a.uncropped} sameAsFresh=${a.sameAsFresh}`);
}
const bad = rows.flatMap((r) => [r, ...Object.values(r.afterResize)]).filter((x) => !(x.windowOk && x.noScroll && x.sceneInside && x.uncropped && x.sameAsFresh !== false));
console.log(bad.length ? `FAIL: ${bad.length} rows` : "ALL PASS");
