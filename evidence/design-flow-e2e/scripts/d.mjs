import { q, S, save, rest, ok, mcp, login, browserFor, log, base, D, db } from "./lib.mjs"; import * as ui from "./ui.mjs"; import { writeFileSync } from "node:fs";
const bill = await login("bill"), pm = await mcp(S.agents.pm.key), de = await mcp(S.agents.designer.key), dv = await mcp(S.agents.dev.key);
const { browser, page } = await browserFor(bill);
const st = async (label) => { const j = (await pm.call("chorus_get_idea", { ideaUuid: S.idea })).json; log(`  [idea @ ${label}]`, j.status, j.elaborationStatus ?? "-", j.derivedStatus, j.badgeHint); };
const long = "The page keeps cart, shipping and payment on one screen. ".repeat(4);
log("pm notified:", (await pm.call("chorus_get_notifications", {})).text.replace(/\s+/g, " ").slice(0, 700));
log("verify design task before approval (person, REST):", (await rest(bill, "PATCH", `/api/tasks/${S.dtask}`, { status: "done" })).body);
// 5
for (const [type, title, content] of [["prd", "PRD", long], ["tech_design", "Tech design", long + "\n## Design\nhttps://fake-design.example/file/fake-file-1\n| Screen | State | Frame |\n|---|---|---|\n| Checkout | Light | Frame 1 |\n| Checkout | Dark | Frame 2 |"]]) log("5 doc", (await pm.call("chorus_pm_add_document_draft", { proposalUuid: S.prop, type, title, content })).err);
for (const [title, kind] of [["Build the checkout page", "implementation"], ["Copy the approved frames into the official design", "other"]]) { const r = await pm.call("chorus_pm_add_task_draft", { proposalUuid: S.prop, title, kind, description: "See the design table.", priority: "medium", storyPoints: 2, acceptanceCriteriaItems: [{ description: "Matches the approved frames" }] }); log("5 task draft", r.err); }
log("5 validate, elaboration open:", (await pm.call("chorus_pm_validate_proposal", { proposalUuid: S.prop })).text.replace(/\s+/g, " ").slice(0, 500));
log("5 submit, elaboration open:", (await pm.call("chorus_pm_submit_proposal", { proposalUuid: S.prop })).text.slice(0, 300));
// a person resolves the elaboration
await page.goto(`${base}/projects/${S.on}/dashboard?panel=${S.idea}&tab=elaboration`); await page.waitForTimeout(2000);
await page.getByRole("button", { name: "Actions" }).last().click(); await page.waitForTimeout(400);
log("idea menu:", await page.getByRole("menuitem").allInnerTexts()); await page.getByRole("menuitem", { name: /Verify/ }).click(); await page.waitForTimeout(1200);
if (await page.getByRole("alertdialog").count() + await page.getByRole("dialog").count() > 1) log("dialog open", (await page.getByRole("dialog").last().innerText()).slice(0, 200));
await st("elaboration resolved by a person");
log("5 validate:", (await pm.call("chorus_pm_validate_proposal", { proposalUuid: S.prop })).text.replace(/\s+/g, " ").slice(0, 500));
const sb = await pm.call("chorus_pm_submit_proposal", { proposalUuid: S.prop }); log("5 submit:", sb.err, sb.text.slice(0, 200)); await st("proposal pending");
log("agent approves:", (await rest({ key: S.agents.pm.key }, "POST", `/api/proposals/${S.prop}/approve`, {})).body.error?.message);
// 6
await page.goto(`${base}/projects/${S.on}/proposals/${S.prop}`); await page.waitForTimeout(2500); await page.screenshot({ path: `${D}/shots/06-pending.png`, fullPage: true });
log("6 approve:", await ui.action(page, S.on, S.prop, "Approve", { shot: "07-approved" })); await st("approved");
const pins = async () => q(`SELECT l.kind, l.title, s.trigger, s.pinned, s."imageMime", s.error FROM "DesignSnapshot" s JOIN "DesignLink" l ON l.uuid=s."linkUuid" WHERE l."proposalUuid"=$1 ORDER BY l.title, s."createdAt"`, [S.prop]);
for (const r of await pins()) log("  pin", r);
// 7
const tl = (await pm.call("chorus_list_tasks", { projectUuid: S.on, proposalUuids: [S.prop] })).json; S.t = Object.fromEntries((tl.tasks ?? tl.items).map((x) => [x.title.split(" ")[0], x.uuid])); save(); log("tasks", (tl.tasks ?? tl.items).map((x) => [x.title, x.status]));
log("assign copy", (await pm.call("chorus_pm_assign_task", { taskUuid: S.t.Copy, agentUuid: S.agents.designer.uuid })).err, "claim build", (await dv.call("chorus_claim_task", { taskUuid: S.t.Build })).err);
await de.call("chorus_update_task", { taskUuid: S.t.Copy, status: "in_progress" }); await dv.call("chorus_update_task", { taskUuid: S.t.Build, status: "in_progress" }); await st("copy and build in progress");
const ll = await dv.call("chorus_design_list_links", { proposalUuid: S.prop }); const links = ll.json?.links ?? ll.json?.items;
for (const l of links) { const p = l.pinnedSnapshot; log("7 builder reads", l.kind, l.title, p?.trigger, p?.imageUrl);
  if (!p) continue; const img = await rest({ key: S.agents.dev.key }, "GET", p.imageUrl.replace(base, "")); const sn = await rest({ key: S.agents.dev.key }, "GET", `/api/design/snapshots/${p.uuid}`);
  log("   image", img.status, img.ct, img.body.length, "bytes; tokens", sn.body.data?.snapshot?.tokens, "code", sn.body.data?.snapshot?.code); }
for (const [m, k] of [[de, "Copy"], [dv, "Build"]]) { const a = (await m.call("chorus_get_task", { taskUuid: S.t[k] })).json.acceptanceCriteriaItems; await m.call("chorus_report_criteria_self_check", { taskUuid: S.t[k], criteria: a.map((x) => ({ uuid: x.uuid, devStatus: "passed" })) }); log("submit", k, (await m.call("chorus_submit_for_verify", { taskUuid: S.t[k], summary: "done" })).err); }
await st("all submitted");
await browser.close(); await db.end(); process.exit(0);
