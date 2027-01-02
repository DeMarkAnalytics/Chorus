// Phone, lineage view: how far do the marks of an idea row run past the date? Usage: node over.mjs
import { pw, BASE, DIR } from "./lib.mjs";
import { readFileSync } from "node:fs";
const seed = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
for (const width of [390, 430]) {
  const ctx = await browser.newContext({ viewport: { width, height: 1100 }, storageState: DIR + "/state.json", hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/projects/${seed.web}/dashboard`, { waitUntil: "domcontentloaded" });
  await page.getByText("Sign in with a customer account").first().waitFor({ timeout: 60000 });
  await page.waitForTimeout(1500);
  const rows = await page.evaluate(() => [...document.querySelectorAll("main span.rounded-full.border")].map((pill) => {
    const row = pill.parentElement;
    const kids = [...row.children].map((el) => ({ t: el.textContent.trim().slice(0, 18), l: Math.round(el.getBoundingClientRect().left), r: Math.round(el.getBoundingClientRect().right), shrink: getComputedStyle(el).flexShrink }));
    const date = row.parentElement.querySelector("span:last-child, time");
    return { kids, rowRight: Math.round(row.getBoundingClientRect().right), scroll: row.scrollWidth - row.clientWidth, cls: row.className.slice(0, 90) };
  }).filter((r) => r.scroll > 0 || r.kids.some((k) => k.r > r.rowRight)));
  console.log(width, JSON.stringify(rows, null, 0).slice(0, 1800));
  await ctx.close();
}
await browser.close();
