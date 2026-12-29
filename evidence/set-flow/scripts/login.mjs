// Logs the default person in once and keeps the session for the other scripts.
import { pw, BASE, WORK } from "./lib.mjs";
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
await page.goto(BASE + "/login");
await page.getByRole("textbox").first().fill("dev@chorus.local");
await page.getByRole("button", { name: /continue/i }).click();
await page.getByLabel(/password/i).fill(process.env.LOCALPW);
await page.getByRole("button", { name: /sign in/i }).click();
await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 120000 });
console.log("logged in at", new URL(page.url()).pathname);
await ctx.storageState({ path: WORK + "/state.json" });
await browser.close();
