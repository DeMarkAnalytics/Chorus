// Pictures of the sign-in callback page with an error (no session), light and dark. Usage: node loginshots.mjs
import { pw, BASE, DIR, theme } from "./lib.mjs";
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
// The page leaves for the sign-in page two seconds after the error. Hold that timer back, so that both themes can be read.
await page.addInitScript(() => { const real = window.setTimeout; window.setTimeout = (fn, ms, ...rest) => (ms === 2000 ? 0 : real(fn, ms, ...rest)); });
await page.goto(`${BASE}/login/callback`, { waitUntil: "networkidle" });
await page.waitForTimeout(3000);
console.log("[text]", (await page.locator("body").innerText()).replace(/\n+/g, " | ").slice(0, 400));
for (const t of ["light", "dark"]) {
  await theme(page, t);
  await page.waitForTimeout(300);
  const facts = await page.evaluate(() => {
    const box = document.querySelector("[class*=error-surface]");
    const logo = document.querySelector("h1 svg, h1 img");
    const cs = box && getComputedStyle(box);
    return { box: cs && { color: cs.color, fill: cs.backgroundColor, outline: cs.borderColor }, logo: logo && { tag: logo.tagName, height: logo.getBoundingClientRect().height }, note: !!document.querySelector("svg.lucide-music") };
  });
  console.log(`[callback ${t}]`, JSON.stringify(facts));
  await page.screenshot({ path: `${DIR}/out/login-callback-${t}.png` });
}
await browser.close();
