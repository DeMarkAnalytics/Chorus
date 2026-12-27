// One project and idea with a comment from a person, from an agent and two from Chorus, and the two notifications
// a person gets. Rows have the shape task-set-notice.service.ts writes; the texts are the ones of the tech design.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { db, DIR } from "./lib.mjs";
const c = await db();
const one = async (sql, params) => (await c.query(sql, params)).rows[0];
const me = await one(`SELECT uuid, "companyUuid" FROM "User" WHERE email = 'dev@chorus.local'`);
const company = me.companyUuid;
const ins = async (table, row) => {
  const data = { uuid: randomUUID(), ...row };
  const cols = Object.keys(data);
  await c.query(
    `INSERT INTO "${table}" (${cols.map((k) => `"${k}"`).join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
    cols.map((k) => (data[k] !== null && typeof data[k] === "object" && !(data[k] instanceof Date) && !Array.isArray(data[k]) ? JSON.stringify(data[k]) : data[k])),
  );
  return data.uuid;
};
const at = (min) => new Date(Date.now() - min * 60000);
const canStart = `Set 2 "Billing screens" can start: every task in the earlier sets is finished and the recorded PRs are merged.\nIts branch starts from the updated main branch. Find its tasks with chorus_get_unblocked_tasks.\nNo PR was recorded for: example/web, example/docs. If an earlier set changed one of them, record that PR before you start.`;
const closed = `https://github.com/example/api/pull/41 was closed without merging, so set 3 "Reports" keeps waiting.\nRecord the PR that replaces it, or change the plan.`;
await c.query("BEGIN");
const project = await ins("Project", { companyUuid: company, name: "Billing", createdByUuid: me.uuid, updatedAt: new Date() });
const base = { companyUuid: company, projectUuid: project, updatedAt: new Date() };
const agent = await ins("Agent", { companyUuid: company, name: "Riley", ownerUuid: me.uuid, roles: ["developer_agent", "pm_agent"] });
const idea = await ins("Idea", { ...base, title: "Invoices in three sets", content: "Build the invoice model first, then the screens, then the reports.", createdByUuid: me.uuid, assigneeType: "user", assigneeUuid: me.uuid });
const comment = (authorType, authorUuid, content, min) => ins("Comment", { companyUuid: company, targetType: "idea", targetUuid: idea, content, authorType, authorUuid, createdAt: at(min), updatedAt: at(min) });
await comment("user", me.uuid, "The first set is with Riley.", 40);
await comment("agent", agent, "Set 1 is merged. I recorded its PR.", 22);
const systemCanStart = await comment("system", "system", canStart, 21);
const systemClosed = await comment("system", "system", closed, 3);
const note = (action, message, min) => ins("Notification", {
  companyUuid: company, projectUuid: project, projectName: "Billing", recipientType: "user", recipientUuid: me.uuid,
  entityType: "idea", entityUuid: idea, entityTitle: "Invoices in three sets", action, message,
  actorType: "system", actorUuid: "system", actorName: "Chorus", createdAt: at(min), updatedAt: at(min),
});
await note("task_set_can_start", canStart, 21);
await note("task_set_pr_closed", closed, 3);
await c.query("COMMIT");
const seed = { company, me: me.uuid, project, agent, idea, systemCanStart, systemClosed };
writeFileSync(DIR + "/seed.json", JSON.stringify(seed, null, 2));
console.log(seed);
await c.end();
