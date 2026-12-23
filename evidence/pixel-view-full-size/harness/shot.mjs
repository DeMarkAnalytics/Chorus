// One screenshot of a state. usage: node shot.mjs <out.png> <w>x<h> <normal|full|phone> <light|dark> [select=N] [flat] [dpr=N] [notice]
import { launch, openWorkspace, boxes, touch, BASE } from "./lib.mjs";
const [, , out, vp, size, theme, ...flags] = process.argv;
const [width, height] = vp.split("x").map(Number);
const opt = (k) => flags.find((f) => f.startsWith(`${k}=`))?.split("=")[1];
const nSel = Number(opt("select") ?? 0);
const flat = flags.includes("flat");
const notice = flags.includes("notice");
touch();
const { browser, ctx } = await launch({ viewport: { width, height }, size: size === "phone" ? null : size, theme, dpr: Number(opt("dpr") ?? 1), mobile: size === "phone" });
if (notice) await ctx.addInitScript(() => {
  // The real "canvas" fallback: the scene's canvas cannot get a 2D context.
  const get = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (...a) { return this.dataset.testid === "pixel-canvas" ? null : get.apply(this, a); };
});
if (flat) {
  const r = await ctx.request.patch(`${BASE}/api/users/me/preferences`, { data: { pixelViewFlat2d: true } });
  if (!r.ok()) console.log("flat pref", r.status(), await r.text());
}
const page = await ctx.newPage();
const { dialog } = await openWorkspace(page, { expectCanvas: !flat && !notice });
await page.waitForTimeout(3500);
const NAMES = ["Juno", "Marvin", "Wintermute-Prime", "Nova", "Orion", "Sol"];
if (nSel > 0) {
  if (nSel === 1 || flat) {
    await dialog.getByRole("combobox", { name: "Inspect agent" }).click();
    await page.getByRole("option", { name: NAMES[0] }).click();
  } else {
    // Several agents under one click: stack them on one spot by clicking where name tags and sprites overlap.
    await page.evaluate((n) => window.__pvfsSelect?.(n), nSel);
  }
  await page.waitForTimeout(600);
}
console.log(JSON.stringify(await boxes(page)));
await page.screenshot({ path: out });
if (flat) await ctx.request.patch(`${BASE}/api/users/me/preferences`, { data: { pixelViewFlat2d: false } });
await browser.close();
