// Screenshots of the Designs section on the proposal page: Light and Dark, desktop, 390px and 320px, open and closed.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { base, dir, launch } from "./lib.mjs";
const seed = JSON.parse(readFileSync(`${dir}/seed.json`, "utf8"));
const out = `${dir}/out`; mkdirSync(out, { recursive: true });
const url = (key) => `${base}/projects/${seed.projectUuid}/proposals/${seed[key]}`;
const browser = await launch();
const report = [];

async function visit(ctx, key) {
  const page = await ctx.newPage();
  await page.goto(url(key), { waitUntil: "networkidle" });
  const section = page.getByTestId("designs-section");
  await section.waitFor({ timeout: 60000 });
  return { page, section, header: section.getByRole("button").first() };
}
/** Waits for what an open section shows: every preview image decoded, or the empty text. */
async function settled(section) {
  await section.locator('[data-testid="design-link"], p.text-muted-foreground').first().waitFor({ timeout: 60000 });
  await section.locator("img").evaluateAll((images) => Promise.all(images.map((img) => img.complete && img.naturalWidth ? null : new Promise((done) => { img.onload = done; img.onerror = done; }))));
  await section.page().waitForTimeout(600);
}
async function measure(page, section, name) {
  const data = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="designs-section"]');
    const button = el.querySelector("button");
    const previews = [...el.querySelectorAll(".aspect-video")].map((p) => { const r = p.getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)}`; });
    const cards = [...el.parentElement.children].filter((c) => c.getAttribute("data-slot") === "card").map((c) => c.querySelector('[data-slot="card-title"]')?.textContent ?? (c === el ? "Designs" : "?"));
    return {
      viewport: innerWidth, sidewaysScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
      section: Math.round(el.getBoundingClientRect().width), header: Math.round(button.getBoundingClientRect().height * 10) / 10, expanded: button.getAttribute("aria-expanded"),
      headerText: button.textContent, previews, mainColumnCards: cards, dark: document.documentElement.classList.contains("dark"),
    };
  });
  report.push({ name, ...data });
}
async function shot(page, section, name, { fullPage = false } = {}) {
  // Off the header, so no hover background shows. Keyboard focus is not affected.
  await page.mouse.move(2, 2);
  await page.waitForTimeout(250);
  await measure(page, section, name);
  if (fullPage) await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  else { await section.scrollIntoViewIfNeeded(); await section.screenshot({ path: `${out}/${name}.png` }); }
}
const pause = (page) => page.waitForTimeout(500);

for (const theme of ["light", "dark"]) {
  const context = async (width, height) => {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, storageState: `${dir}/state.json`, timezoneId: "America/Chicago" });
    await ctx.addInitScript((t) => { localStorage.setItem("chorus-theme", t); }, theme);
    return ctx;
  };

  // Desktop, 1440px wide.
  let ctx = await context(1440, 2300);
  {
    const { page, section, header } = await visit(ctx, "twoDesigns");
    await settled(section);
    await shot(page, section, `desktop-${theme}-page-open`, { fullPage: true });
    await shot(page, section, `desktop-${theme}-open-two-designs`);
    await header.click(); await pause(page);
    await page.mouse.move(5, 5);
    await shot(page, section, `desktop-${theme}-closed-two-designs`);
    await shot(page, section, `desktop-${theme}-page-closed`, { fullPage: true });
    // Keyboard focus: leave and come back with the keyboard so the ring shows.
    await header.focus(); await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab"); await pause(page);
    await shot(page, section, `desktop-${theme}-focus-closed`);
    await page.keyboard.press("Enter"); await settled(section); await page.waitForTimeout(400);
    await shot(page, section, `desktop-${theme}-focus-open`);
    await page.close();
  }
  for (const [key, name] of [["needsDesign", "open-design-needed"], ["waivedLinked", "open-waived-with-design"], ["approved", "open-approved"]]) {
    const { page, section } = await visit(ctx, key);
    await settled(section);
    await shot(page, section, `desktop-${theme}-${name}`);
    await page.close();
  }
  for (const [key, name] of [["noDesignNeeded", "closed-none"], ["waived", "closed-waived"]]) {
    const { page, section, header } = await visit(ctx, key);
    await shot(page, section, `desktop-${theme}-${name}`);
    if (key === "waived") { await header.click(); await settled(section); await page.mouse.move(5, 5); await shot(page, section, `desktop-${theme}-open-waived`); }
    await page.close();
  }
  await ctx.close();

  // Mobile, 390px and 320px wide.
  for (const width of [390, 320]) {
    ctx = await context(width, 2800);
    {
      const { page, section, header } = await visit(ctx, "twoDesigns");
      await settled(section);
      await shot(page, section, `mobile${width}-${theme}-page-open`, { fullPage: true });
      await shot(page, section, `mobile${width}-${theme}-open-two-designs`);
      await header.click(); await pause(page);
      await shot(page, section, `mobile${width}-${theme}-closed-two-designs`);
      await shot(page, section, `mobile${width}-${theme}-page-closed`, { fullPage: true });
      await page.close();
    }
    {
      const { page, section, header } = await visit(ctx, "waived");
      await shot(page, section, `mobile${width}-${theme}-closed-waived`);
      await header.click(); await settled(section);
      await shot(page, section, `mobile${width}-${theme}-open-waived`);
      await page.close();
    }
    {
      const { page, section } = await visit(ctx, "noDesignNeeded");
      await shot(page, section, `mobile${width}-${theme}-closed-none`);
      await page.close();
    }
    await ctx.close();
  }
}
await browser.close();
writeFileSync(`${out}/shots.json`, JSON.stringify(report, null, 1));
for (const r of report) console.log(`${r.name}: viewport ${r.viewport}, section ${r.section}, header ${r.header}px, expanded=${r.expanded}, "${r.headerText}", previews ${r.previews.join(" ") || "-"}, sidewaysScroll=${r.sidewaysScroll}, dark=${r.dark}, cards=${r.mainColumnCards.join(" > ")}`);
