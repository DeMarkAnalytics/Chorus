// Forced fallback: block the character atlas and record what draws and what the console says.
// usage: node fallback.mjs <abort|404|json404>
import { launch, openWorkspace, caption, touch, setStates, BASELINE } from "./lib.mjs";
import { writeFileSync } from "node:fs";

const [, , how = "abort"] = process.argv;
setStates(BASELINE);
touch();
const { browser, ctx } = await launch({ dpr: 2 });
const page = await ctx.newPage();
// Every console message of any level, plus page errors.
const log = [];
page.on("pageerror", (e) => log.push({ type: "pageerror", text: String(e) }));
page.on("console", (m) => log.push({ type: m.type(), text: m.text().slice(0, 400), url: m.location()?.url ?? "" }));
const blocked = [];
const pattern = how === "json404" ? "**/iso/characters/characters.json" : "**/iso/characters/*.png";
await page.route(pattern, (route) => {
  blocked.push(route.request().url());
  return how === "abort" ? route.abort("blockedbyclient") : route.fulfill({ status: 404, body: "not found" });
});
const { dialog, canvas } = await openWorkspace(page);
await page.waitForTimeout(8000);
await canvas.screenshot({ path: `out/fallback-${how}.png` });
await dialog.screenshot({ path: `out/fallback-${how}-dialog.png` });
const notice = await dialog.locator('[role="status"]').allInnerTexts();
// Click-to-detail still works on a fallback agent: pick the first agent through the list and read the panel.
const result = {
  how, blocked, caption: await caption(dialog), notice,
  flatView: (await dialog.locator('[data-testid="pixel-canvas"]').count()) === 0,
  console: log,
  errors: log.filter((l) => l.type === "error" || l.type === "pageerror"),
  warnings: log.filter((l) => l.type === "warning"),
};
writeFileSync(`out/fallback-${how}.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 1));
await browser.close();
