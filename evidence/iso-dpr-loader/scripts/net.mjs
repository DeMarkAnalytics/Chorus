// Cold load of the pixel workspace at one DPR: which /iso/ files are requested, their bytes against the budget cap,
// and which prop scale the canvas draws.
// usage: node net.mjs <dpr>
import { launch, openWorkspace, caption, touch, recordIso, summarize, watchBlits } from "./lib.mjs";
import { writeFileSync } from "node:fs";

// docs/pixel-view-budget.md (Chorus draft PR #130): sprite PNG ceilings per DPR.
const CAPS = { 1: 4_200_000, 2: 10_800_000 };
const dpr = Number(process.argv[2] ?? "1");
touch();
const { browser, ctx } = await launch({ dpr });
await watchBlits(ctx);
const page = await ctx.newPage();
const log = [];
page.on("pageerror", (e) => log.push({ type: "pageerror", text: String(e) }));
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) log.push({ type: m.type(), text: m.text().slice(0, 300) }); });
const net = await recordIso(ctx, page);
const { dialog, canvas } = await openWorkspace(page);
await page.waitForTimeout(8000);
await canvas.screenshot({ path: `out/scene-${dpr}x.png` });
await page.evaluate(() => { for (const k of Object.keys(window.__blits)) window.__blits[k] = 0; });
await page.waitForTimeout(1500);
const rows = net.rows();
const s = summarize(rows);
const cap = CAPS[dpr];
const result = {
  dpr,
  devicePixelRatio: await page.evaluate(() => window.devicePixelRatio),
  caption: await caption(dialog),
  flatView: (await canvas.count()) === 0,
  notice: await dialog.locator('[role="status"]').allInnerTexts(),
  requested: { total: net.asked().length, at1x: net.asked().filter((f) => f.endsWith("@1x.png")).length, at2x: net.asked().filter((f) => f.endsWith("@2x.png")).length },
  bytes: s,
  cap: { ceiling: cap, spritePngBytes: s.allPngs.bytes, within: s.allPngs.bytes <= cap, headroom: cap - s.allPngs.bytes },
  blitsIn1500ms: await page.evaluate(() => window.__blits),
  console: log,
  files: rows.map((r) => `${r.status} ${r.body ?? 0} ${r.file}`).sort(),
};
writeFileSync(`out/net-${dpr}x.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ...result, files: `${result.files.length} listed in out/net-${dpr}x.json` }, null, 1));
await browser.close();
