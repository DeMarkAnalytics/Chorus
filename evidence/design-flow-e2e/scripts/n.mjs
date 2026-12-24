import { q, S, rest, ok, login, browserFor, log, base, D, db, mcp } from "./lib.mjs"; import { pm, de, idea, prop, submit, pstat, waive } from "./common.mjs"; import * as ui from "./ui.mjs";
const bill = await login("bill"); const { browser, page } = await browserFor(bill); const ref = (p, shot) => ui.action(page, S.on, p, "Submit for Review", { shot, wait: 1200 });
const i1 = await idea("Export wizard 2"), p1 = await prop("Exports 2", [i1]); log("unmarked:", await ref(p1, "40-submit-unmarked"));
await rest(bill, "PATCH", `/api/ideas/${i1}`, { includesUi: true }); log("no design:", await ref(p1, "41-submit-no-design"));
const l = (await de.call("chorus_design_link", { providerId: "fake", urlOrId: "https://fake-design.example/frame/exports", proposalUuid: p1 })).json.link.uuid; log("not captured:", await ref(p1, "42-submit-not-captured"));
await de.call("chorus_design_snapshot", { linkUuid: l }); log("captured:", await ref(p1), await pstat(p1));
const i2 = await idea("Gone 2", true), p2 = await prop("Gone 2", [i2]); await rest(bill, "DELETE", `/api/ideas/${i2}`); log("deleted idea:", await ref(p2, "43-submit-deleted"));
log("MCP text unchanged:", await submit(p2));
const i3 = await idea("Off 2", undefined, S.off); const r = await pm.call("chorus_pm_create_proposal", { projectUuid: S.off, title: "Empty", inputType: "idea", inputUuids: [i3] }); const p3 = r.text.match(/"uuid": "([^"]+)/)[1]; log("setting off, empty proposal:", await ui.action(page, S.off, p3, "Submit for Review", { wait: 1200 }));
// design error plus unfinished drafts: the message names the design error only
const i4 = await idea("Empty and unmarked"); const r4 = await pm.call("chorus_pm_create_proposal", { projectUuid: S.on, title: "Empty and unmarked", inputType: "idea", inputUuids: [i4] }); const p4 = r4.text.match(/"uuid": "([^"]+)/)[1];
log("setting on, empty proposal with an unmarked idea:", await ref(p4, "46-submit-design-only")); log("MCP, same proposal:", await submit(p4));
// a person verifies a design task before the proposal is approved
const i5 = await idea("Verify early", true), p5 = await prop("Verify early", [i5]);
const t = (await pm.call("chorus_create_tasks", { projectUuid: S.on, proposalUuid: p5, tasks: [{ title: "Design: Verify early", isDesign: true, acceptanceCriteriaItems: [{ description: "drawn" }] }] })).json.tasks[0].uuid; await pm.call("chorus_pm_assign_task", { taskUuid: t, agentUuid: S.agents.designer.uuid }); await de.call("chorus_update_task", { taskUuid: t, status: "in_progress" });
const l5 = (await de.call("chorus_design_link", { providerId: "fake", urlOrId: "https://fake-design.example/frame/early", proposalUuid: p5 })).json.link.uuid; await de.call("chorus_design_snapshot", { linkUuid: l5 });
const ac = (await de.call("chorus_get_task", { taskUuid: t })).json.acceptanceCriteriaItems[0].uuid; await de.call("chorus_report_criteria_self_check", { taskUuid: t, criteria: [{ uuid: ac, devStatus: "passed" }] }); await de.call("chorus_submit_for_verify", { taskUuid: t, summary: "s" });
const ts = async () => (await q('SELECT status FROM "Task" WHERE uuid=$1', [t]))[0].status; page.setDefaultTimeout(8000);
await page.goto(`${base}/projects/${S.on}/tasks/${t}`); const pass = page.getByRole("button", { name: "Pass", exact: true }).first(); if (await pass.waitFor().then(() => 1, () => 0)) { await pass.click(); await page.waitForTimeout(900); }
const mv = page.getByRole("button", { name: "Mark as Verified" }); log("before:", await ts(), "Mark as Verified:", await mv.count(), "enabled:", (await mv.count()) ? await mv.isEnabled() : null);
await mv.click(); await page.getByRole("button", { name: "Verify", exact: true }).click(); await page.waitForTimeout(700);
log("a person verifies before approval:", (await page.locator("[data-sonner-toast]").allInnerTexts()).join("|"), "alert:", (await page.getByRole("alert").allInnerTexts()).join("|"), "task:", await ts()); await page.screenshot({ path: `${D}/shots/47-person-verify-early.png` });
await browser.close(); await db.end(); process.exit(0);
