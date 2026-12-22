// One prop frame of the scale being loaded fails: the view falls back to flat and shows the notice.
// usage: node fail.mjs <dpr> <agents> <404|abort> <blockedScale> [switchToDpr]
import { launch, openWorkspace, caption, roster, recordIso, summarize } from "./lib.mjs";
import { writeFileSync } from "node:fs";

const dpr = Number(process.argv[2] ?? "1");
const agents = Number(process.argv[3] ?? "20");
const how = process.argv[4] ?? "404";
const scale = Number(process.argv[5] ?? "1");
const switchTo = process.argv[6] ? Number(process.argv[6]) : undefined;
roster(agents);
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
  await page.waitForTimeout(10000);
}
const tag = `fail-${dpr}x${switchTo ? `-to${switchTo}x` : ""}-${agents}agents-${how}`;
const dprNow = await page.evaluate(() => window.devicePixelRatio);
const flatView = (await canvas.count()) === 0;
const notice = await dialog.locator('[role="status"]').allInnerTexts();
const s = summarize(net.rows());
const result = {
  dpr, agents, how, switchTo, blocked,
  beforeSwitch: switchTo ? stage1 : undefined,
  devicePixelRatio: dprNow, flatView, notice,
  responses: { props1x: s.props1x.files, props2x: s.props2x.files },
  spriteLog: log.filter((l) => /sprite|Iso/i.test(l.text)),
};
if (!switchTo) await dialog.screenshot({ path: `out/${tag}.png` });
writeFileSync(`out/${tag}.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
await browser.close();
