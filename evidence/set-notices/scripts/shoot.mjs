// The idea's comments with the two comments from Chorus, and the notification popup with the two new types.
// Light and dark; the popup also in zh. Prints what the rows contain, so the images are not the only check.
import { readFileSync } from "node:fs";
import { pw, BASE, DIR, theme } from "./lib.mjs";
const seed = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });

async function open(locale) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1500 }, storageState: DIR + "/state.json", deviceScaleFactor: 2 });
  await ctx.addCookies([{ name: "chorus-locale", value: locale, url: BASE }]);
  await ctx.addInitScript((l) => {
    localStorage.setItem("chorus-locale", l);
    if (!localStorage.getItem("chorus-theme")) localStorage.setItem("chorus-theme", "light");
  }, locale);
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) console.log("  console error:", m.text().slice(0, 300)); });
  page.on("pageerror", (e) => console.log("  page error:", String(e).slice(0, 300)));
  return { ctx, page };
}

for (const locale of (process.argv[2] ?? "en,zh").split(",")) {
  const { ctx, page } = await open(locale);
  await page.goto(`${BASE}/projects/${seed.project}/ideas/${seed.idea}`, { waitUntil: "domcontentloaded" });
  // The comments are on the last tab of the idea panel ("Activity"), whatever the language.
  const tabs = page.locator("div.border-b.border-secondary.px-6 > div.flex.gap-0 > button");
  await tabs.first().waitFor({ timeout: 120000 });
  await tabs.last().click();
  const closedRow = page.getByText("was closed without merging", { exact: false }).first();
  await closedRow.waitFor({ timeout: 120000 });
  console.log(`[${locale}] page:`, new URL(page.url()).pathname + new URL(page.url()).search);

  // The rows of the comment list: the nearest ancestor that also holds the avatar.
  const rows = page.locator("div.flex.py-3.border-b").filter({ hasText: /Set 1 is merged|can start|closed without merging|first set is with/ });
  const count = await rows.count();
  for (let i = 0; i < count; i++) {
    const row = rows.nth(i);
    const info = await row.evaluate((el) => {
      const img = el.querySelector("img");
      const style = (node) => { const s = getComputedStyle(node); return `${s.color} on ${s.backgroundColor}`; };
      const spans = [...el.querySelectorAll("span")].map((s) => s.textContent.trim()).filter(Boolean).slice(0, 4);
      const body = el.querySelector("a[href^='http']");
      return {
        img: img ? `${img.getAttribute("src").slice(0, 40)} ${img.naturalWidth}x${img.naturalHeight} shown ${Math.round(img.getBoundingClientRect().width)}px` : null,
        head: spans,
        menu: el.querySelectorAll("button[aria-haspopup='menu']").length,
        link: body ? body.getAttribute("href") : null,
        lines: el.innerText.split("\n").filter(Boolean).length,
        text: style(el.querySelector("p") ?? el),
      };
    });
    console.log(`[${locale}] row ${i}:`, JSON.stringify(info));
  }
  await page.mouse.move(0, 0);
  const list = rows.first().locator("xpath=..");
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    await list.screenshot({ path: `${DIR}/out/comments-${locale}-${t}.png` });
  }
  await theme(page, "light");

  // The popup, on a page without the panel (its backdrop covers the bell).
  await page.goto(`${BASE}/projects/${seed.project}/tasks`, { waitUntil: "domcontentloaded" });
  await page.locator("button:has(svg.lucide-bell):visible").first().click();
  const popup = page.locator("[data-radix-popper-content-wrapper]");
  await popup.waitFor();
  await popup.getByText("Invoices in three sets").first().waitFor({ timeout: 90000 });
  await page.waitForTimeout(600);
  console.log(`[${locale}] popup:`, (await popup.innerText()).split("\n").filter(Boolean).join(" | "));
  const icons = await popup.locator("svg").evaluateAll((nodes) => nodes.map((n) => `${[...n.classList].filter((c) => c.startsWith("lucide-") || c.startsWith("text-")).join(" ")}`).filter((s) => /circle|check|x/.test(s)));
  console.log(`[${locale}] popup icons:`, JSON.stringify(icons));
  await page.mouse.move(0, 0);
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    await popup.screenshot({ path: `${DIR}/out/popup-${locale}-${t}.png` });
  }
  await ctx.close();
}
await browser.close();
