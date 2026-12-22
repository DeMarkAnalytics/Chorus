// The device scale factor changes in an open workspace (a window dragged to another monitor): what the scene asks for
// then. usage: node switch.mjs <fromDpr> <toDpr> <agents>
import { launch, openWorkspace, caption, roster, recordIso, summarize, watchBlits } from "./lib.mjs";
import { writeFileSync } from "node:fs";

const from = Number(process.argv[2] ?? "1");
const to = Number(process.argv[3] ?? "2");
const agents = Number(process.argv[4] ?? "20");
roster(agents);
const { browser, ctx } = await launch({ dpr: from });
await watchBlits(ctx);
const page = await ctx.newPage();
const net = await recordIso(ctx, page);
const { dialog, canvas } = await openWorkspace(page);
await page.waitForTimeout(8000);
const before = summarize(net.rows());
const firstCount = net.rows().length;
const scaleBefore = await page.evaluate(() => window.__blits.sceneScale);
await net.cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: to, mobile: false });
await page.waitForTimeout(10000);
await page.evaluate(() => { for (const k of ["1x", "2x", "characters", "other"]) window.__blits[k] = 0; });
await page.waitForTimeout(2500);
const later = net.rows().slice(firstCount);
// Read before any Playwright call that could put the context's own device scale factor back.
const dprAfter = await page.evaluate(() => window.devicePixelRatio);
const blits = await page.evaluate(() => window.__blits);
const pick = ({ props1x, props2x, characterPngs, manifests }) => ({ props1x, props2x, characterPngs, manifests });
const result = {
  from, to, agents,
  devicePixelRatioAfter: dprAfter,
  sceneScale: scaleBefore,
  sceneScaleTimesDpr: { before: +(scaleBefore * from).toFixed(3), after: +(scaleBefore * to).toFixed(3) },
  caption: await caption(dialog),
  flatView: (await canvas.count()) === 0,
  notice: await dialog.locator('[role="status"]').allInnerTexts(),
  beforeChange: pick(before),
  afterChange: { requests: later.length, ...pick(summarize(later)) },
  blitsIn2500msAfter: blits,
};
writeFileSync(`out/switch-${from}to${to}-${agents}agents.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
await browser.close();
