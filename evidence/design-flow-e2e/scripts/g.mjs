// approval in the browser: setting turned on while pending; idea deleted while pending
import { q, S, rest, ok, login, browserFor, log, base, D, db } from "./lib.mjs"; import * as ui from "./ui.mjs"; import { pm, idea, prop, submit, pstat, waive, waiveBtn } from "./common.mjs";
const bill = await login("bill"); const { browser, page } = await browserFor(bill);
const proj = ok(await rest(bill, "POST", "/api/projects", { name: "Late setting", description: "x" })); const P = proj.uuid ?? proj.project.uuid;
const i1 = await idea("Wish list", undefined, P), p1 = await prop("Wish list", [i1], P); log("submit, setting off, unmarked:", await submit(p1));
await page.goto(`${base}/projects/${P}/dashboard?settings=agent-cwds`); const sec = page.getByTestId("project-design-settings"); await sec.waitFor(); await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => /Save Changes/i.test(b.textContent) && !b.disabled)); await sec.getByRole("switch").click(); await page.getByRole("button", { name: /Save Changes/i }).click(); await page.waitForTimeout(1500);
log("setting now", (await q('SELECT "requireDesign" FROM "Project" WHERE uuid=$1', [P]))[0]);
log("approve, unmarked:", await ui.action(page, P, p1, "Approve", { shot: "20-approve-unmarked", wait: 1200 }), await pstat(p1));
await page.goto(`${base}/projects/${P}/dashboard?panel=${i1}&tab=overview`); const c = page.getByTestId("includes-ui-card"); await c.waitFor(); await c.getByRole("radio", { name: "Yes" }).click(); await page.waitForTimeout(1000);
log("approve, marked Yes, no design:", await ui.action(page, P, p1, "Approve", { shot: "21-approve-no-design", wait: 1200 }), await pstat(p1));
await page.goto(`${base}/projects/${P}/dashboard?panel=${i1}&tab=overview`); await c.waitFor(); await c.getByRole("radio", { name: "No", exact: true }).click(); await page.waitForTimeout(1000);
log("approve, corrected to No:", await ui.action(page, P, p1, "Approve", { wait: 1200 }), await pstat(p1));
// idea deleted while pending: captured design existed? none; the setting was off at submit
await rest(bill, "PATCH", `/api/projects/${P}`, { requireDesign: false }); const i2 = await idea("Saved carts", undefined, P), p2 = await prop("Saved carts", [i2], P); log("submit:", await submit(p2)); await rest(bill, "PATCH", `/api/projects/${P}`, { requireDesign: true }); await rest(bill, "PATCH", `/api/ideas/${i2}`, { includesUi: false });
await page.goto(`${base}/projects/${P}/dashboard?panel=${i2}&tab=overview`); await c.waitFor(); await page.getByRole("button", { name: "Actions" }).last().click(); await page.getByRole("menuitem", { name: "Delete Idea" }).click(); await page.waitForTimeout(600); const dl = page.getByRole("dialog").or(page.getByRole("alertdialog")).last(); await dl.getByRole("button", { name: /Delete/ }).last().click(); await page.waitForTimeout(1500);
log("idea rows left", (await q('SELECT count(*) FROM "Idea" WHERE uuid=$1', [i2]))[0].count);
log("approve, idea deleted:", await ui.action(page, P, p2, "Approve", { shot: "22-approve-deleted", wait: 1200 }), await pstat(p2));
log("back to draft:", await ui.action(page, P, p2, "Reject", { note: "Idea was deleted" }), await pstat(p2));
log("checklist:", await ui.checklist(page, P, p2, "23-deleted-checklist")); log("submit without waiver (browser):", await ui.action(page, P, p2, "Submit for Review"));
await page.goto(`${base}/projects/${P}/proposals/${p2}`); await page.getByRole("button", { name: "No design needed" }).click(); const wd = page.getByRole("dialog"); log("confirm disabled without a reason:", await wd.getByRole("button", { name: "Confirm" }).isDisabled()); await wd.getByRole("textbox").fill("Only wording"); await wd.getByRole("button", { name: "Confirm" }).click(); await page.waitForTimeout(1500); await page.screenshot({ path: `${D}/shots/24-waived.png` }); log("waived:", await pstat(p2));
log("undo in browser:"); await page.getByRole("button", { name: "Undo" }).click(); await page.waitForTimeout(1500); log(await pstat(p2)); log("waive again", await waive(bill, p2));
log("submit again:", await ui.action(page, P, p2, "Submit for Review"), await pstat(p2)); log("approve:", await ui.action(page, P, p2, "Approve", { shot: "25-approved-waived" }), await pstat(p2));
await browser.close(); await db.end(); process.exit(0);
