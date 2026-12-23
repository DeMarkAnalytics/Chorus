// Does resizing the browser at normal size raise the "ResizeObserver loop" error event?
import { launch, openWorkspace, boxes } from "./lib.mjs";
const { browser, ctx } = await launch({ viewport: { width: 1440, height: 900 }, size: "normal" });
await ctx.addInitScript(() => { window.__errs = []; window.addEventListener("error", (e) => window.__errs.push(e.message)); });
const page = await ctx.newPage();
const pageErrors = []; page.on("pageerror", (e) => pageErrors.push(String(e)));
await openWorkspace(page);
await page.waitForTimeout(1500);
const log = async (label) => console.log(label, JSON.stringify(await page.evaluate(() => window.__errs.splice(0))), JSON.stringify((await boxes(page)).canvas));
await log("open 1440x900");
for (const [w, h] of [[1300, 900], [1100, 900], [1031, 900], [900, 1000], [800, 1200], [700, 1200], [1440, 900]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(700);
  await log(`resize ${w}x${h}`);
}
console.log("pageerror", JSON.stringify(pageErrors));
await browser.close();
