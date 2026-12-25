// Canvas size at full size for a few viewport heights.
import { launch, openWorkspace } from "./lib.mjs";
const width = Number(process.argv[2]);
const { browser, ctx } = await launch({ viewport: { width, height: 900 } });
const page = await ctx.newPage();
const { dialog, canvas } = await openWorkspace(page);
await dialog.getByRole("button", { name: "Full size" }).click();
await dialog.getByRole("button", { name: "Normal size" }).waitFor();
for (const height of process.argv.slice(3).map(Number)) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(700);
  console.log(height, JSON.stringify(await canvas.boundingBox()), await canvas.evaluate((c) => [c.width, c.height]));
}
await browser.close();
