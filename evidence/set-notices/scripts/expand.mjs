import { readFileSync } from "node:fs";
import { pw, BASE, DIR, theme } from "./lib.mjs";
const seed = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1500 }, storageState: DIR + "/state.json", deviceScaleFactor: 2 });
const page = await ctx.newPage();
await page.goto(`${BASE}/projects/${seed.project}/dashboard?panel=${seed.idea}&tab=activity`, { waitUntil: "domcontentloaded" });
const row = page.locator("div.flex.py-3.border-b").filter({ hasText: "can start" }).first();
await row.waitFor({ timeout: 120000 });
await row.getByText("Show more").click();
await page.waitForTimeout(500);
console.log(JSON.stringify(await row.innerText()));
const link = page.locator("div.flex.py-3.border-b").filter({ hasText: "closed without merging" }).first().locator("a").first();
console.log("link:", await link.evaluate((a) => `${a.tagName} href=${a.getAttribute("href")} target=${a.getAttribute("target")} rel=${a.getAttribute("rel")}`).catch((e) => "none: " + e.message.slice(0, 80)));
await page.mouse.move(0, 0);
for (const t of ["light", "dark"]) { await theme(page, t); await row.screenshot({ path: `${DIR}/out/expanded-${t}.png` }); }
await browser.close();
