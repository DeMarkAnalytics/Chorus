// The browser's Back button after an unlink, in Chrome on the production build. Changes data: run reset.mjs afterwards.
// The list request is slowed, so the header's first number on each page is the one the page itself brought.
import { readFileSync, writeFileSync } from "node:fs";
import { base, dir, launch } from "./lib.mjs";
const seed = JSON.parse(readFileSync(`${dir}/seed.json`, "utf8"));
const url = (key) => `${base}/projects/${seed.projectUuid}/proposals/${seed[key]}`;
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
let slow = false;
await page.route("**/api/design/links?*", async (route) => { if (slow) await new Promise((r) => setTimeout(r, 2500)); await route.continue(); });
const refreshes = [];
page.on("request", (r) => { if (r.headers()["rsc"] && r.url().includes(seed.twoDesigns)) refreshes.push(r.method()); });

await page.goto(url("twoDesigns"), { waitUntil: "networkidle" });
await section.getByTestId("design-link").nth(1).waitFor();
await step("two designs, first load", "true|Designs2|rows=2");
const before = refreshes.length;
await section.getByTestId("design-link").nth(1).getByRole("button", { name: "Unlink" }).click();
await section.getByRole("button", { name: "Confirm unlink" }).click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="designs-section"] [data-testid="design-link"]').length === 1);
await page.waitForLoadState("networkidle");
await step("after unlinking one (stays open)", "true|Designs1|rows=1");
log.push(`page data requests after the unlink: ${refreshes.length - before}`);
if (refreshes.length - before < 1) problems.push("the unlink did not refresh the page data");

// Leave by a link in the app, then come back with the browser's Back button.
await page.getByRole("link", { name: /back to proposals/i }).first().click().catch(async () => { await page.locator(`a[href$="/projects/${seed.projectUuid}/proposals"]`).first().click(); });
await page.waitForURL((u) => !u.pathname.includes(seed.twoDesigns));
await page.waitForLoadState("networkidle");
slow = true;
await page.goBack();
await header.waitFor();
await step("back, before the list has arrived: the page's own number", "true|Designs1|rows=0");
await section.getByTestId("design-link").first().waitFor();
await step("back, list arrived", "true|Designs1|rows=1");
slow = false;

// Unlink the last one, close, leave and come back: a draft that still needs a design starts open with 0.
await section.getByTestId("design-link").first().getByRole("button", { name: "Unlink" }).click();
await section.getByRole("button", { name: "Confirm unlink" }).click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="designs-section"] [data-testid="design-link"]').length === 0);
await page.waitForLoadState("networkidle");
await step("after unlinking the last (stays open)", "true|Designs0|rows=0");
await header.click(); await page.waitForTimeout(600);
await step("closed by the person", "false|Designs0|rows=0");
await page.locator(`a[href$="/projects/${seed.projectUuid}/proposals"]`).first().click();
await page.waitForURL((u) => !u.pathname.includes(seed.twoDesigns));
await page.waitForLoadState("networkidle");
slow = true;
await page.goBack();
await header.waitFor();
await step("back again, before the list has arrived", "true|Designs0|rows=0");
await browser.close();
writeFileSync(`${dir}/out/back.json`, JSON.stringify({ log, problems }, null, 1));
console.log(log.join("\n"));
console.log(problems.length ? `PROBLEMS:\n${problems.join("\n")}` : "ALL STEPS AS EXPECTED");
