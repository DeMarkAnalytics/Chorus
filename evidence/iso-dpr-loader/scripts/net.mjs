// Cold load of the pixel workspace: which /iso/ files are requested, their bytes against the budget cap, and which
// prop scale the canvas draws. usage: node net.mjs <dpr> <agents>
import { launch, openWorkspace, caption, roster, recordIso, summarize, watchBlits } from "./lib.mjs";
import { writeFileSync } from "node:fs";

// docs/pixel-view-budget.md (Chorus draft PR #130): sprite PNG ceilings per DPR. No cap is set above DPR 2.
const CAPS = { 1: 4_200_000, 2: 10_800_000 };
const dpr = Number(process.argv[2] ?? "1");
const agents = Number(process.argv[3] ?? "20");
roster(agents);
const { browser, ctx } = await launch({ dpr });
await watchBlits(ctx);
const page = await ctx.newPage();
const log = [];
page.on("pageerror", (e) => log.push({ type: "pageerror", text: String(e) }));
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) log.push({ type: m.type(), text: m.text().slice(0, 300) }); });
const net = await recordIso(ctx, page);
const { dialog, canvas } = await openWorkspace(page);
await page.waitForTimeout(8000);
const reset = () => page.evaluate(() => { for (const k of ["1x", "2x", "characters", "other"]) window.__blits[k] = 0; });
await reset();
await page.waitForTimeout(1500);
const blits = await page.evaluate(() => window.__blits);
const devicePixelRatio = await page.evaluate(() => window.devicePixelRatio);
const box = await canvas.boundingBox();
const tag = `${dpr}x-${agents}agents`;
if (dpr <= 2) await canvas.screenshot({ path: `out/scene-${tag}.png` });
const rows = net.rows();
const s = summarize(rows);
const cap = CAPS[dpr];
const result = {
  dpr, agents, devicePixelRatio,
  caption: await caption(dialog),
  canvasCss: box && { width: box.width, height: box.height },
  flatView: (await canvas.count()) === 0,
  notice: await dialog.locator('[role="status"]').allInnerTexts(),
  sceneScale: blits.sceneScale,
  sceneScaleTimesDpr: blits.sceneScale === null ? null : +(blits.sceneScale * devicePixelRatio).toFixed(3),
  requested: { total: net.asked().length, at1x: net.asked().filter((f) => f.endsWith("@1x.png")).length, at2x: net.asked().filter((f) => f.endsWith("@2x.png")).length },
  bytes: s,
  cap: cap ? { ceiling: cap, spritePngBytes: s.allPngs.bytes, within: s.allPngs.bytes <= cap, headroom: cap - s.allPngs.bytes } : { ceiling: null, spritePngBytes: s.allPngs.bytes },
  blitsIn1500ms: blits,
  console: log,
  files: rows.map((r) => `${r.status} ${r.body ?? 0} ${r.file}`).sort(),
};
writeFileSync(`out/net-${tag}.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ...result, bytes: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, `${v.files} files ${v.bytes} B`])), files: result.files.length }));
await browser.close();
