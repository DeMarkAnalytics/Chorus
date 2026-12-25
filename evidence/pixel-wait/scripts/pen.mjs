// The canvas itself (transparent outside the room), saved every few seconds, for the pictures in docs/design.pen.
// usage: node pen.mjs <desktop|phone|landscape> <outdir> [fromS] [toS] [everyS]
import { mkdirSync, writeFileSync } from "node:fs";
import { launch, openWorkspace, refresh } from "./lib.mjs";
const SIZES = {
  // Viewports that give the canvas sizes of the pictures already in docs/design.pen: 1392 x 774, 334 x 198 and
  // 518 x 289 CSS px (the last two at DPR 2).
  desktop: { viewport: { width: 1426, height: 852 }, dpr: 1, full: true },
  phone: { viewport: { width: 368, height: 844 }, dpr: 2, full: false },
  landscape: { viewport: { width: 552, height: 395 }, dpr: 2, full: false },
};
const [kind, out, from = "20", to = "140", every = "3"] = process.argv.slice(2);
const size = SIZES[kind];
mkdirSync(`${out}/${kind}`, { recursive: true });
refresh();
const { browser, ctx } = await launch({ viewport: size.viewport, dpr: size.dpr });
const page = await ctx.newPage();
const { dialog, canvas } = await openWorkspace(page);
if (size.full) {
  await dialog.getByRole("button", { name: "Full size" }).click();
  await dialog.getByRole("button", { name: "Normal size" }).waitFor();
}
await page.mouse.move(5, 5);
const start = Date.now();
for (let s = Number(from); s <= Number(to); s += Number(every)) {
  const wait = start + s * 1000 - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  const url = await canvas.evaluate((c) => c.toDataURL("image/png"));
  writeFileSync(`${out}/${kind}/t${String(s).padStart(3, "0")}.png`, Buffer.from(url.split(",")[1], "base64"));
}
console.log(JSON.stringify({ kind, box: await canvas.boundingBox(), bitmap: await canvas.evaluate((c) => [c.width, c.height]), dpr: await page.evaluate(() => devicePixelRatio) }));
await browser.close();
