// DPR change in an open workspace (a window dragged to another monitor): the scene asks for the other scale then,
// and not before. usage: node switch.mjs <fromDpr> <toDpr>
import { launch, openWorkspace, caption, touch, recordIso, summarize, watchBlits } from "./lib.mjs";
import { writeFileSync } from "node:fs";

const from = Number(process.argv[2] ?? "1");
const to = Number(process.argv[3] ?? "2");
touch();
const { browser, ctx } = await launch({ dpr: from });
await watchBlits(ctx);
const page = await ctx.newPage();
const net = await recordIso(ctx, page);
const { dialog, canvas } = await openWorkspace(page);
await page.waitForTimeout(8000);
const before = summarize(net.rows());
const firstCount = net.rows().length;
await net.cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: to, mobile: false });
await page.waitForTimeout(8000);
await page.evaluate(() => { for (const k of Object.keys(window.__blits)) window.__blits[k] = 0; });
await page.waitForTimeout(1500);
const later = net.rows().slice(firstCount);
// Read before any Playwright screenshot: taking one puts the context's own device scale factor back.
const dprAfter = await page.evaluate(() => window.devicePixelRatio);
const blits = await page.evaluate(() => window.__blits);
const result = {
  from, to,
  devicePixelRatioAfter: dprAfter,
  caption: await caption(dialog),
  flatView: (await canvas.count()) === 0,
  notice: await dialog.locator('[role="status"]').allInnerTexts(),
  beforeChange: { props1x: before.props1x, props2x: before.props2x, allPngs: before.allPngs },
  afterChange: { requests: later.length, ...(({ props1x, props2x, characterPngs, manifests }) => ({ props1x, props2x, characterPngs, manifests }))(summarize(later)) },
  blitsIn1500msAfter: blits,
};
writeFileSync(`out/switch-${from}to${to}.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 1));
await browser.close();
