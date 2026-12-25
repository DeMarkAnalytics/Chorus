// A list that arrives while the closing animation still shows the panel, in Chrome on the production build.
// The list request is held, the section is closed, and the list is let through 60 ms later, inside the 200 ms animation.
// A closed section must then draw no row and ask for no snapshot image, preview or session. Changes no data.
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

let release;
let holding = true;
await page.route("**/api/design/links?*", async (route) => {
  if (holding) await new Promise((r) => { release = r; });
  await route.continue();
});
let closedAt = 0;
let listAnsweredAfter = null;
const afterClose = [];
let rowsSeenAfterClose = 0;
page.on("request", (request) => {
  const url = new URL(request.url());
  if (!closedAt || !(url.pathname.startsWith("/api/design") || url.hostname.includes("openpencil"))) return;
  afterClose.push(`${request.method()} ${url.pathname.replace(/[0-9a-f-]{36}/g, ":id")}`);
});
page.on("response", (response) => {
  if (closedAt && listAnsweredAfter === null && response.url().includes("/api/design/links?")) listAnsweredAfter = Date.now() - closedAt;
});

await page.goto(`${base}/projects/${seed.projectUuid}/proposals/${seed.twoDesigns}`, { waitUntil: "domcontentloaded" });
await header.waitFor();
await page.waitForFunction(() => document.querySelector('[data-testid="designs-section"] [role="status"]'));
log.push(`before closing: expanded=${await header.getAttribute("aria-expanded")}, rows=${await section.getByTestId("design-link").count()}, list held`);
// Watch for rows from inside the page, so none is missed between two polls.
await page.evaluate(() => {
  window.__rowsSeen = 0;
  new MutationObserver(() => {
    window.__rowsSeen = Math.max(window.__rowsSeen, document.querySelectorAll('[data-testid="designs-section"] [data-testid="design-link"]').length);
  }).observe(document.querySelector('[data-testid="designs-section"]'), { childList: true, subtree: true });
});
await header.click();
closedAt = Date.now();
await page.waitForTimeout(60);
const stillShown = await page.evaluate(() => !!document.querySelector('[data-testid="designs-section"] [data-slot="collapsible-content"]')?.firstElementChild);
holding = false;
release();
await page.waitForTimeout(2000);
rowsSeenAfterClose = await page.evaluate(() => window.__rowsSeen);
log.push(`closed; panel still on screen when the list was let through: ${stillShown}; list answered ${listAnsweredAfter} ms after the click`);
log.push(`rows drawn after closing: ${rowsSeenAfterClose}`);
log.push(`design requests started after closing: ${afterClose.join(", ") || "none"}`);
log.push(`header after closing: ${await header.getAttribute("aria-expanded")}|${await header.textContent()}`);
if (!stillShown) problems.push("the panel was already gone when the list was let through, so the case was not exercised");
if (listAnsweredAfter === null || listAnsweredAfter > 200) problems.push(`the list did not answer inside the 200 ms animation (${listAnsweredAfter} ms)`);
if (rowsSeenAfterClose !== 0) problems.push(`${rowsSeenAfterClose} rows were drawn after closing`);
if (afterClose.length) problems.push(`requests started after closing: ${afterClose.join(", ")}`);

// Opened again, the section works as before: a new list, two rows, their snapshot images.
afterClose.length = 0;
await header.click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="designs-section"] [data-testid="design-link"]').length === 2, null, { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(1000);
const reopened = `${await header.getAttribute("aria-expanded")}|${await header.textContent()}|rows=${await section.getByTestId("design-link").count()}`;
log.push(`reopened: ${reopened}; requests: ${afterClose.join(", ")}`);
if (reopened !== "true|Designs2|rows=2") problems.push(`reopened: got ${reopened}`);
if (!afterClose.some((r) => r.startsWith("GET /api/design/links"))) problems.push("reopening asked for no list");

await browser.close();
writeFileSync(`${dir}/out/closing.json`, JSON.stringify({ log, problems }, null, 1));
console.log(log.join("\n"));
console.log(problems.length ? `PROBLEMS:\n${problems.join("\n")}` : "ALL STEPS AS EXPECTED");
