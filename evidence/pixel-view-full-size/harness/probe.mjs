// usage: node probe.mjs <w>x<h> <normal|full> [light|dark] [select]
import { launch, openWorkspace, boxes, touch, watchConsole } from "./lib.mjs";
const [, , vp = "1440x900", size = "normal", theme = "light", sel] = process.argv;
const [width, height] = vp.split("x").map(Number);
touch();
const { browser, ctx } = await launch({ viewport: { width, height }, size, theme });
const page = await ctx.newPage();
const log = watchConsole(page);
const { dialog, canvas } = await openWorkspace(page);
await page.waitForTimeout(4000);
if (sel) {
  const b = await canvas.boundingBox();
  // click a few spots until details open
  for (const [fx, fy] of [[0.5, 0.5], [0.4, 0.6], [0.6, 0.6], [0.3, 0.5], [0.5, 0.7], [0.45, 0.45]]) {
    await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
    if (await dialog.getByRole("region", { name: "Agent activity" }).count()) break;
  }
  await page.waitForTimeout(500);
}
console.log(JSON.stringify(await boxes(page)), JSON.stringify(log));
await page.screenshot({ path: `out/probe-${vp}-${size}-${theme}${sel ? "-sel" : ""}.png` });
await browser.close();
