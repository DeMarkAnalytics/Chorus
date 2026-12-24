import { q, S, save, rest, ok, mcp, login, browserFor, log, base, D, db } from "./lib.mjs";
const bill = await login("bill"), pm = await mcp(S.agents.pm.key);
const { browser, page } = await browserFor(bill);
const st = async (label) => { const j = (await pm.call("chorus_get_idea", { ideaUuid: S.idea })).json; log(`  [idea @ ${label}]`, j.derivedStatus, j.badgeHint); };
for (const k of ["Design:", "Copy", "Build"]) {
  await page.goto(`${base}/projects/${S.on}/tasks/${S.t[k]}`); await page.getByRole("button", { name: "Mark as Verified" }).waitFor();
  for (let n = 0; n < 5; n++) { const b = page.getByRole("button", { name: "Pass", exact: true }); if (!(await b.count())) break; await b.first().click(); await page.waitForTimeout(700); }
  await page.getByRole("button", { name: "Mark as Verified" }).click(); await page.getByRole("button", { name: "Verify", exact: true }).click(); await page.waitForTimeout(1500); log("toast:", (await page.locator("[data-sonner-toast]").allInnerTexts()).join("|"));
  log(k, (await pm.call("chorus_get_task", { taskUuid: S.t[k] })).json.status); await st(k + " verified");
}
await browser.close(); await db.end(); process.exit(0);
