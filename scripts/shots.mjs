// node shots.mjs <job>... ; job = kind:label[:base]   kind = task|proposal|idea|verify|approve|board|pending
import { createRequire } from "node:module";
import { state, W } from "./lib.mjs";
const { chromium } = createRequire("<folder with playwright-core>/")("playwright-core");
const BASE = process.env.BASE ?? "http://localhost:8693", OUT = process.env.OUT ?? `${W}/shots`;
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: "light" });
await ctx.addCookies(state.cookie.split("; ").map((c) => ({ name: c.slice(0, c.indexOf("=")), value: c.slice(c.indexOf("=") + 1), url: BASE })));
const results = await Promise.all(process.argv.slice(2).map(async (job) => {
  const [kind, label, confirm] = job.split(":"); const it = state.items[label], p = state.projects[it.project]; const page = await ctx.newPage(); page.setDefaultTimeout(8000); const name = `${label}-${kind}`;
  try {
    const url = kind === "proposal" || kind === "approve" ? `/projects/${p}/proposals/${it.proposal}` : kind === "idea" ? `/projects/${p}/dashboard?panel=${it.idea}` : kind === "pending" ? "/pending" : kind === "board" ? `/projects/${p}/tasks?view=kanban` : `/projects/${p}/tasks?panel=${it.task}`;
    await page.goto(BASE + url, { waitUntil: "domcontentloaded" });
    if (kind === "verify") { await page.getByRole("button", { name: "Mark as Verified" }).first().click({ timeout: 9000 }); }
    if (kind === "approve") {
      const item = page.getByRole("menuitem", { name: "Approve", exact: true });
      const menus = page.locator('main button[aria-haspopup="menu"], button[aria-haspopup="menu"]'); await menus.first().waitFor({ timeout: 9000 }); await page.waitForTimeout(800);
      for (let i = (await menus.count()) - 1; i >= 0 && !(await item.count()); i--) { await menus.nth(i).click({ timeout: 3000 }).catch(() => {}); await page.waitForTimeout(300); if (!(await item.count())) await page.keyboard.press("Escape"); }
      await item.click({ timeout: 5000 });
    }
    const dialog = page.getByRole("dialog").or(page.getByRole("alertdialog")).last();
    if (["verify", "approve"].includes(kind)) { await dialog.waitFor({ timeout: 8000 }); await page.waitForTimeout(2500); }
    else { if (["proposal","idea"].includes(kind)) await page.getByRole("button", { name: /^(Discussion|Comments)/ }).first().click({ timeout: 9000 }).catch(() => {}); if (["task","idea"].includes(kind)) await page.getByRole("tab", { name: /^Activity/ }).or(page.getByRole("button", { name: /^Activity/ })).last().click().catch(() => {}); await page.getByTestId("review-badge").first().waitFor({ timeout: 9000 }).catch(() => {}); await page.waitForTimeout(1000); const b = page.getByTestId("review-badge").last(); if (await b.count()) await b.evaluate((e) => e.scrollIntoView({ block: "center" })); await page.waitForTimeout(400); }
    await page.screenshot({ path: `${OUT}/${name}.png` });
    let text = ["verify", "approve"].includes(kind) ? await dialog.innerText() : (await page.getByTestId("review-badge").evaluateAll((els) => els.map((e) => { let n = e; for (let i = 0; i < 6 && n.parentElement; i++) { n = n.parentElement; if (/ago|now|Started by/.test(n.innerText) && n.innerText.length > 30) break; } return n.innerText.replace(/\s+/g, " ").slice(0, 160); }))).join(" || ");
    if (confirm === "yes") { await dialog.getByRole("button", { name: /^(Verify|Approve)/ }).last().click(); await page.waitForTimeout(2500); text += "\n[confirmed]"; }
    return `${name}: ${text.replace(/\n+/g, " | ")}`;
  } catch (e) { await page.screenshot({ path: `${OUT}/${name}-error.png` }).catch(() => {}); return `${name}: ERROR ${e.message.split("\n")[0]}`; }
}));
console.log(results.join("\n")); await browser.close();
