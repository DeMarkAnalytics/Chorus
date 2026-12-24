import { q, S, login, browserFor, log, base, D, db } from "./lib.mjs";
const bill = await login("bill"); const { browser, page } = await browserFor(bill); page.setDefaultTimeout(6000);
await page.goto(`${base}/pending`); await page.waitForTimeout(2000); log(await page.evaluate(() => [...document.querySelectorAll("main button, main [role=button]")].map((b) => (b.getAttribute("aria-label") || b.innerText).replace(/\n/g, "/").slice(0, 60)).join(" | ")));
const row = page.locator("li, tr, article, [data-slot=card]").filter({ hasText: "Exports 2" }).last(); log("rows", await row.count(), (await row.innerText().catch(() => "")).replace(/\n/g, " / ").slice(0, 300));
await page.screenshot({ path: `${D}/shots/x-pending.png` });
const ap = row.getByRole("button", { name: /approve/i }).first(); if (await ap.count()) { await ap.click(); await page.waitForTimeout(800); const d = page.getByRole("dialog").last(); if (await d.count()) await d.getByRole("button", { name: /approve/i }).last().click(); await page.waitForTimeout(1500); await page.screenshot({ path: `${D}/shots/44-pending-approve.png` }); log("alert:", (await page.getByRole("alert").allInnerTexts()).join("|"), (await q(`SELECT status FROM "Proposal" WHERE title='Exports 2'`))[0]); }
await browser.close(); await db.end(); process.exit(0);
