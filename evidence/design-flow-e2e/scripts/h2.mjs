import { q, S, rest, ok, login, browserFor, log, base, D, db } from "./lib.mjs"; import { pm, idea, prop, submit, pstat, waive, waiveBtn } from "./common.mjs"; import * as ui from "./ui.mjs";
const bill = await login("bill"), erin = await login("erin"); const b = await browserFor(bill), e = await browserFor(erin);
const pv = ok(await rest(bill, "POST", "/api/projects", { name: "Private 2", description: "x" })); const PV = pv.uuid ?? pv.project.uuid;
const pre = ok(await rest(bill, "GET", `/api/projects/${PV}/access-preview?visibility=private`)); log("private", (await rest(bill, "PATCH", `/api/projects/${PV}`, { visibility: "private", confirmationToken: pre.confirmationToken })).status);
const ih = await idea("Hidden idea", true, PV); log("erin GET idea", (await rest(erin, "GET", `/api/ideas/${ih}`)).status);
const del = await idea("Gone", true); const cases = { "hidden only": [ih], "hidden + deleted": [ih, del] };
for (const [n, ideas] of Object.entries(cases)) { const p = await prop("Case " + n, ideas); if (ideas.includes(del)) await rest(bill, "DELETE", `/api/ideas/${del}`);
  log(`-- ${n}: erin`, await waiveBtn(e.page, S.on, p), await waive(erin, p), await pstat(p)); await e.page.screenshot({ path: `${D}/shots/30-${n.replace(/\W+/g, "-")}-no-button.png`, fullPage: true });
  log("   bill", await waiveBtn(b.page, S.on, p), await waive(bill, p)); log("   erin after bill waived", await waiveBtn(e.page, S.on, p)); await e.page.screenshot({ path: `${D}/shots/31-${n.replace(/\W+/g, "-")}-undo.png`, fullPage: true });
  await e.page.getByRole("button", { name: "Undo" }).click(); await e.page.waitForTimeout(1500); log("   erin undid", await pstat(p)); 
  if (n === "hidden only") { log("   erin submit:", await ui.action(e.page, S.on, p, "Submit for Review", { shot: "32-hidden-submit" })); await q(`UPDATE "Proposal" SET status='pending' WHERE uuid=$1`, [p]); log("   erin approve:", await ui.action(e.page, S.on, p, "Approve", { shot: "33-hidden-approve", wait: 1200 }), await pstat(p)); } }
await b.browser.close(); await e.browser.close(); await db.end(); process.exit(0);
