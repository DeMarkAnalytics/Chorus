// One prop frame of the scale in use fails: the view falls back to flat and shows the notice.
// usage: node fail.mjs <dpr> <404|abort> [switchToDpr]
import { launch, openWorkspace, caption, touch, recordIso, summarize } from "./lib.mjs";
import { writeFileSync } from "node:fs";

const dpr = Number(process.argv[2] ?? "1");
const how = process.argv[3] ?? "404";
const switchTo = process.argv[4] ? Number(process.argv[4]) : undefined;
// The frame blocked belongs to the scale that loads last in the run.
const scale = switchTo ?? dpr;
touch();
const { browser, ctx } = await launch({ dpr });
const page = await ctx.newPage();
const log = [];
page.on("console", (m) => log.push({ type: m.type(), text: m.text().slice(0, 300) }));
const blocked = [];
await page.route(`**/iso/props/desk-b/90@${scale}x.png`, (route) => {
  blocked.push(route.request().url().split("/iso/")[1]);
  return how === "abort" ? route.abort("blockedbyclient") : route.fulfill({ status: 404, body: "not found" });
});
const net = await recordIso(ctx, page);
const { dialog, canvas } = await openWorkspace(page, { expectCanvas: false });
await page.waitForTimeout(8000);
const stage1 = { flatView: (await canvas.count()) === 0, notice: await dialog.locator('[role="status"]').allInnerTexts() };
if (switchTo) {
  await net.cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: switchTo, mobile: false });
  await page.waitForTimeout(8000);
}
const tag = `fail-${dpr}x${switchTo ? `-to${switchTo}x` : ""}-${how}`;
// Read before the screenshot: taking one puts the context's own device scale factor back.
const dprNow = await page.evaluate(() => window.devicePixelRatio);
await dialog.screenshot({ path: `out/${tag}.png` });
const s = summarize(net.rows());
const result = {
  dpr, how, switchTo, blocked,
  beforeSwitch: switchTo ? stage1 : undefined,
  devicePixelRatio: dprNow,
  flatView: (await canvas.count()) === 0,
  notice: await dialog.locator('[role="status"]').allInnerTexts(),
  caption: await caption(dialog),
  requested: { props1x: s.props1x.files, props2x: s.props2x.files },
  spriteLog: log.filter((l) => /sprite|Iso/i.test(l.text)),
};
writeFileSync(`out/${tag}.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 1));
await browser.close();
