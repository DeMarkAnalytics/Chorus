// waiver rules, as people
import { q, S, rest, ok, login, browserFor, log, base, D, db } from "./lib.mjs"; import { pm, idea, prop, submit, pstat, waive, waiveBtn } from "./common.mjs";
const bill = await login("bill"), erin = await login("erin"), vic = await login("vic"); const b = await browserFor(bill), e = await browserFor(erin), v = await browserFor(vic);
const iu = await idea("Tabs", true), pu = await prop("Tabs", [iu]); log("UI idea, setting on:", await waiveBtn(b.page, S.on, pu)); log("viewer:", await waiveBtn(v.page, S.on, pu), await waive(vic, pu));
const inq = await idea("API limits", false), pn = await prop("API limits", [inq]); log("idea No:", await waiveBtn(b.page, S.on, pn), await waive(bill, pn));
const im = await idea("Unmarked"), pm_ = await prop("Unmarked", [im]); log("idea unmarked:", await waiveBtn(b.page, S.on, pm_), await waive(bill, pm_));
const io = await idea("Off idea", true, S.off), po = await prop("Off", [io], S.off); log("setting off, idea Yes:", await waiveBtn(b.page, S.off, po), await waive(bill, po));
const id = await idea("To delete"), pd = await prop("Deleted idea", [id]); log("delete idea", (await rest(bill, "DELETE", `/api/ideas/${id}`)).status); log("idea deleted:", await waiveBtn(b.page, S.on, pd), await waive(bill, pd), "submit by agent:", await submit(pd));
log("no reason:", (await rest(bill, "POST", `/api/proposals/${pu}/design-waiver`, { reason: " " })).body.error?.message);
// a hidden input idea: move one input to a private project
const pv = ok(await rest(bill, "POST", "/api/projects", { name: "Private", description: "x" })); const PV = pv.uuid ?? pv.project.uuid;
log("private", (await rest(bill, "PATCH", `/api/projects/${PV}`, { visibility: "private" })).body.error ?? "ok");
const ih = await idea("Hidden idea", true, PV); const ph = await prop("Uses a hidden idea", [ih]); log("erin sees the idea:", (await rest(erin, "GET", `/api/ideas/${ih}`)).status);
log("erin, hidden idea:", await waiveBtn(e.page, S.on, ph), await waive(erin, ph)); await e.page.screenshot({ path: `${D}/shots/30-hidden-no-button.png`, fullPage: true });
log("bill, same proposal:", await waiveBtn(b.page, S.on, ph), await waive(bill, ph)); log("erin, after waiver:", await waiveBtn(e.page, S.on, ph)); await e.page.screenshot({ path: `${D}/shots/31-hidden-undo.png`, fullPage: true });
await e.page.getByRole("button", { name: "Undo" }).click(); await e.page.waitForTimeout(1500); log("erin undid:", await pstat(ph));
log("idea turned No after a waiver:"); log(await waive(bill, pu)); await rest(bill, "PATCH", `/api/ideas/${iu}`, { includesUi: false }); log(await waiveBtn(b.page, S.on, pu), "undo:", await waive(bill, pu, "DELETE"));
log("waiver on pending:"); await rest(bill, "PATCH", `/api/ideas/${iu}`, { includesUi: true }); await waive(bill, pu); log(await submit(pu), await waive(bill, pu, "DELETE"));
for (const x of [b, e, v]) await x.browser.close(); await db.end(); process.exit(0);
