import { q, S, save, rest, ok, mcp, login, browserFor, log, base, D, db } from "./lib.mjs"; import * as ui from "./ui.mjs";
const bill = await login("bill"), pm = await mcp(S.agents.pm.key); let de; const DA = S.agents.designer;
const { browser, page } = await browserFor(bill);
const st = async (label) => { const j = (await pm.call("chorus_get_idea", { ideaUuid: S.idea })).json; log(`  [idea @ ${label}]`, j.status, j.elaborationStatus ?? "-", j.derivedStatus, j.badgeHint); };
const grant = async (permissions) => { const r = await rest(bill, "PATCH", `/api/agents/${DA.uuid}`, { roles: ["designer_agent"], permissions }); log("designer grant", permissions, r.status, r.status > 299 ? r.body : ""); };
await grant(["design:admin"]);
log("store token", (await rest({ key: DA.key }, "PUT", "/api/design/credentials/fake", { token: "fake-token", scope: "write" })).status);
await grant([]); log("designer row", (await q('SELECT roles, permissions FROM "Agent" WHERE uuid=$1', [DA.uuid]))[0]);
log("token write now refused:", (await rest({ key: DA.key }, "PUT", "/api/design/credentials/fake", { token: "x", scope: "write" })).body.error?.message);
de = await mcp(DA.key);
const c = await de.call("chorus_design_create", { providerId: "fake", title: "Draft: Checkout redesign", proposalUuid: S.prop }); log("3 create file", c.err, c.text.slice(0, 700));
S.fileLink = c.json?.link?.uuid ?? c.json?.linkUuid; save();
// person opens the draft and comments
await page.goto(`${base}/projects/${S.on}/proposals/${S.prop}`); await ui.card(page, "Designs").waitFor(); await page.waitForTimeout(2000);
await ui.card(page, "Designs").scrollIntoViewIfNeeded(); await page.screenshot({ path: `${D}/shots/03-draft-file.png` });
log("designs card:", (await ui.card(page, "Designs").innerText()).replace(/\n+/g, " | "));
log("designer asks", (await de.call("chorus_add_comment", { targetType: "task", targetUuid: S.dtask, content: "Do guests see the saved cards?" })).err);
// scope question => another round while elaborating
log("round 2", (await pm.call("chorus_pm_start_elaboration", { ideaUuid: S.idea, depth: "minimal", questions: [{ id: "q1", text: "Do guests see saved cards?", category: "scope", options: [{ id: "a", label: "Guests see none" }, { id: "b", label: "Guests see all" }] }] })).err);
await st("round 2 open"); await ui.answer(page, S.on, S.idea, "Guests see none"); await st("round 2 answered");
// 4
const as = await de.call("chorus_design_list_assets", { linkUuid: S.fileLink }); log("4 assets", as.err, as.text.slice(0, 600));
const frames = as.json?.assets ?? as.json?.items ?? []; S.frames = [];
for (const f of frames) { const l = await de.call("chorus_design_link", { providerId: "fake", urlOrId: f.externalId, proposalUuid: S.prop }); log("link", l.err, l.text.slice(0, 260)); S.frames.push(l.json?.link?.uuid); }
save();
log("checklist, linked but not captured:", await ui.checklist(page, S.on, S.prop, "04-not-captured"));
for (const f of S.frames) { const s = await de.call("chorus_design_snapshot", { linkUuid: f }); log("snapshot", s.err, s.text.slice(0, 400)); }
log("report", (await de.call("chorus_report_work", { taskUuid: S.dtask, report: "Draft file: https://fake-design.example/file/fake-file-1\n\n| Screen | State | Frame |\n|---|---|---|\n| Checkout | Light | Frame 1 |\n| Checkout | Dark | Frame 2 |\n\nLeft out: mobile, because the fake file has two frames." })).err);
const ac = (await de.call("chorus_get_task", { taskUuid: S.dtask })).json.acceptanceCriteriaItems;
log("self check", (await de.call("chorus_report_criteria_self_check", { taskUuid: S.dtask, criteria: ac.map((a) => ({ uuid: a.uuid, devStatus: "passed", devEvidence: "see report" })) })).err);
const sv = await de.call("chorus_submit_for_verify", { taskUuid: S.dtask, summary: "Two frames captured" }); log("submit design task", sv.err, sv.text.slice(0, 200)); await st("design task submitted");
log("execution_started on idea:", await q(`SELECT count(*) FROM "Activity" WHERE "targetUuid"=$1 AND action='execution_started'`, [S.idea]));
await page.goto(`${base}/projects/${S.on}/dashboard?panel=${S.idea}&tab=overview`); await page.waitForTimeout(3000); await page.screenshot({ path: `${D}/shots/05-idea-designing.png` });
await page.goto(`${base}/pending`); await page.waitForTimeout(2500); log("pending page lists design task:", (await page.locator("main").innerText()).includes("Design: Checkout"));
await browser.close(); await db.end(); process.exit(0);
