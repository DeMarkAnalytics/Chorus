import { q, S, save, rest, ok, mcp, login, browserFor, log, base, D, db } from "./lib.mjs"; import * as ui from "./ui.mjs";
const bill = await login("bill"), pm = await mcp(S.agents.pm.key), de = await mcp(S.agents.designer.key);
const { browser, page } = await browserFor(bill);
const st = async (label) => { const j = (await pm.call("chorus_get_idea", { ideaUuid: S.idea })).json; log(`  [idea @ ${label}]`, j.status, j.elaborationStatus ?? "-", j.derivedStatus, j.badgeHint); };
await ui.answer(page, S.on, S.idea, "One page", "02-answer"); await st("round 1 answered, still open");
const p = await pm.call("chorus_pm_create_proposal", { projectUuid: S.on, title: "Checkout redesign", description: "One page for cart, shipping and payment.", inputType: "idea", inputUuids: [S.idea] });
S.prop = p.json?.uuid; save(); log("2 draft proposal", p.err, p.text.slice(0, 300)); await st("draft proposal");
const t = await pm.call("chorus_create_tasks", { projectUuid: S.on, proposalUuid: S.prop, tasks: [{ title: "Design: Checkout redesign", isDesign: true, description: "Idea: Checkout redesign. Direction: one page. Screens: Checkout in Light and Dark.", acceptanceCriteriaItems: [{ description: "Every screen and state is drawn in a captured frame" }, { description: "The report has the file address and the table" }] }] });
log("2 design task", t.err, t.text.slice(0, 300)); S.dtask = t.json?.tasks?.[0]?.uuid ?? t.json?.[0]?.uuid; save();
log("assign", (await pm.call("chorus_pm_assign_task", { taskUuid: S.dtask, agentUuid: S.agents.designer.uuid })).text.slice(0, 200)); await st("design task assigned");
// 3
const gt = (await de.call("chorus_get_task", { taskUuid: S.dtask })).json; log("designer reads task", gt?.isDesign, gt?.status);
for (const [n, a] of [["chorus_get_idea", { ideaUuid: S.idea }], ["chorus_get_elaboration", { ideaUuid: S.idea }], ["chorus_get_proposal", { proposalUuid: S.prop, section: "full" }], ["chorus_get_project", { projectUuid: S.on }]]) log("designer", n, (await de.call(n, a)).err ? "ERR" : "ok");
log("start", (await de.call("chorus_update_task", { taskUuid: S.dtask, status: "in_progress" })).text.slice(0, 200)); await st("design task in progress");
log("providers", (await de.call("chorus_design_list_providers")).text.slice(0, 900));
const c = await de.call("chorus_design_create", { providerId: "fake", title: "Draft: Checkout redesign", proposalUuid: S.prop }); log("create w/o token", c.err, c.text.slice(0, 300));
log("designer stores own token:", (await rest({ key: S.agents.designer.key }, "PUT", "/api/design/credentials/fake", { token: "fake-token", scope: "write" })).body);
await browser.close(); await db.end(); process.exit(0);
