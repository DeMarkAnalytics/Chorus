// An unlink that is still running while the section is closed and opened again, in Chrome on the production build.
// The DELETE is slowed, so it ends after the reopened panel has loaded its list. Changes data: run reset.mjs afterwards.
import { readFileSync, writeFileSync } from "node:fs";
import { base, dir, launch } from "./lib.mjs";
const seed = JSON.parse(readFileSync(`${dir}/seed.json`, "utf8"));
const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 2300 }, storageState: `${dir}/state.json` });
const page = await ctx.newPage();
const section = page.getByTestId("designs-section");
const header = section.getByRole("button").first();
const log = [];
const problems = [];
const state = async () => `${await header.getAttribute("aria-expanded")}|${await header.textContent()}|rows=${await section.getByTestId("design-link").count()}`;
const step = async (what, want) => {
  const got = await state();
  log.push(`${what}: ${got}`);
  if (got !== want) problems.push(`${what}: got ${got}, wanted ${want}`);
};
let unlinkEnded = false;
await page.route("**/api/design/links/*", async (route) => {
  if (route.request().method() !== "DELETE") return route.continue();
  await new Promise((r) => setTimeout(r, 4000));
  await route.continue();
});
page.on("response", (r) => { if (r.request().method() === "DELETE" && r.url().includes("/api/design/links/")) unlinkEnded = true; });

for (const [name, pause] of [["reopened after the closing animation", 700], ["reopened inside the closing animation", 60]]) {
  await page.goto(`${base}/projects/${seed.projectUuid}/proposals/${seed.twoDesigns}`, { waitUntil: "networkidle" });
  const before = await section.getByTestId("design-link").count();
  unlinkEnded = false;
  await section.getByTestId("design-link").first().getByRole("button", { name: "Unlink" }).click();
  await section.getByRole("button", { name: "Confirm unlink" }).click();
  await header.click();
  await page.waitForTimeout(pause);
  await header.click();
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid="designs-section"] [data-testid="design-link"]').length === n, before);
  await step(`${name}: the unlink is still running (ended=${unlinkEnded})`, `true|Designs${before}|rows=${before}`);
  if (unlinkEnded) problems.push(`${name}: the unlink had already ended, so the case was not exercised`);
  // Wait for the final state itself: the rows and the header both at the new number, and nothing loading.
  await page.waitForFunction((n) => {
    const section = document.querySelector('[data-testid="designs-section"]');
    return section.querySelectorAll('[data-testid="design-link"]').length === n && !section.querySelector('[role="status"]')
      && section.querySelector('[data-testid="designs-count"]')?.textContent === String(n);
  }, before - 1, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await step(`${name}: after the unlink ended`, `true|Designs${before - 1}|rows=${before - 1}`);
}
await browser.close();
writeFileSync(`${dir}/out/inflight.json`, JSON.stringify({ log, problems }, null, 1));
console.log(log.join("\n"));
console.log(problems.length ? `PROBLEMS:\n${problems.join("\n")}` : "ALL STEPS AS EXPECTED");
