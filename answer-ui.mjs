// Usage: node answer-ui.mjs <path> <count> <shotPrefix>; answers each question with "Option B" in the Questions panel.
import { readFileSync } from "node:fs";
const { chromium } = await import("/workspace/wt-chorus-question-checkpoint/node_modules/playwright/index.mjs");
const [path, count, shot] = process.argv.slice(2);
const B = "http://172.17.0.1:8651";
const pw = readFileSync(`${process.env.HOME}/.config/homer-qcheck/env`, "utf8").match(/DEFAULT_PASSWORD=(.*)/)[1].trim();
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
const login = await page.request.post(`${B}/api/auth/default-login`, { data: { email: "admin@chorus.local", password: pw } });
if (!login.ok()) throw new Error(`login ${login.status()}`);
await page.goto(`${B}${path}`, { waitUntil: "networkidle" });
await page.screenshot({ path: `${shot}-before.png`, fullPage: true });
for (let i = 0; i < Number(count); i++) {
  const opt = page.getByRole("button", { name: /Option B/ }).first();
  await opt.waitFor({ state: "visible", timeout: 15000 });
  await opt.click();
  await page.waitForTimeout(400);
}
await page.screenshot({ path: `${shot}-filled.png`, fullPage: true });
await page.getByRole("button", { name: "Submit answers" }).click();
await page.waitForTimeout(2500);
await page.screenshot({ path: `${shot}-after.png`, fullPage: true });
console.log("submitted");
await browser.close();
