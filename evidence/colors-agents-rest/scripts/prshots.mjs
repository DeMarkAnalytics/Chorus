// Pictures of the pull request watch that the base brought (#361), from the local build of the merged head, in light and dark.
// Usage: node prshots.mjs      Needs seedpr.mjs. Prints the colors it reads from the page.
import { readFileSync } from "node:fs";
import { pw, BASE, DIR, theme } from "./lib.mjs";
const seed = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const seedc = JSON.parse(readFileSync(DIR + "/seedc.json", "utf8"));
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1400 }, storageState: DIR + "/state.json", deviceScaleFactor: 2 });
await ctx.addInitScript(() => { localStorage.setItem("chorus-locale", "en"); if (!localStorage.getItem("chorus-theme")) localStorage.setItem("chorus-theme", "light"); });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("  page error:", String(e).slice(0, 300)));
const style = (locator) => locator.evaluate((el) => {
  const s = getComputedStyle(el);
  return `text ${s.color} fill ${s.backgroundColor} border ${s.borderTopWidth} ${s.borderTopColor} radius ${s.borderTopLeftRadius}`;
});
// 1. Pending: the row of the pull request that is ready to merge.
await page.goto(`${BASE}/pending`);
const label = page.locator("[data-slot=badge]", { hasText: "Ready to merge" }).first();
await label.waitFor({ timeout: 60000 });
const row = label.locator("xpath=ancestor::*[contains(@class,'rounded')][.//button][1]");
for (const t of ["light", "dark"]) {
  await theme(page, t);
  console.log(`[pending ${t}] kind:`, await style(page.locator("[data-slot=badge]", { hasText: /^Pull request$/ }).first()));
  console.log(`[pending ${t}] label:`, await style(label));
  console.log(`[pending ${t}] row text:`, (await row.innerText()).replace(/\n+/g, " | ").slice(0, 400));
  await row.screenshot({ path: `${DIR}/out/pr-pending-row-${t}.png` });
}
// 2. The task with this pull request: its lines and the note about the watch.
await theme(page, "light");
await page.goto(`${BASE}/projects/${seed.web}/tasks?task=${seedc.tasks.tBudget}&tab=overview`);
const panel = page.locator("div.fixed.right-0.z-50");
await panel.getByText("northwind-studio/website").first().waitFor({ timeout: 60000 });
await page.waitForTimeout(1500);
const section = panel.getByText("northwind-studio/website").first().locator("xpath=ancestor::section[1] | ancestor::div[contains(@class,'rounded')][1]").last();
for (const t of ["light", "dark"]) {
  await theme(page, t);
  const note = panel.locator("[role=note]");
  console.log(`[task ${t}] notes: ${await note.count()}`);
  for (let i = 0; i < await note.count(); i++) console.log(`   note ${i}:`, await style(note.nth(i)), "|", (await note.nth(i).innerText()).replace(/\n+/g, " | ").slice(0, 300));
  const badges = panel.locator("[data-slot=badge]");
  for (let i = 0; i < await badges.count(); i++) console.log(`   badge "${(await badges.nth(i).innerText()).trim()}":`, await style(badges.nth(i)));
  await panel.screenshot({ path: `${DIR}/out/pr-task-panel-${t}.png` });
}
await browser.close();
