// usage: DBURL=... node seed.mjs   (the default user must have logged in once)
// One agent with a queue in all three groups, in a public project and a private one its owner cannot open.
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
const require = createRequire("/home/dev/worktrees/queue-manual-block/package.json");
const pg = require("pg");
const db = new pg.Client({ connectionString: process.env.DBURL });
await db.connect();
const q = (text, values) => db.query(text, values);
const at = (minutes) => new Date(Date.now() + minutes * 60e3);

const { rows: [me] } = await q(`SELECT uuid, "companyUuid" FROM "User" ORDER BY id LIMIT 1`);
if (!me) throw new Error("log in once first");
const company = me.companyUuid;
await q(`UPDATE "User" SET name='Alice Chen', "nameCustomized"=true WHERE uuid=$1`, [me.uuid]);
for (const t of ["SessionTaskCheckin"]) await q(`DELETE FROM "${t}" WHERE "sessionUuid" IN (SELECT uuid FROM "AgentSession" WHERE "companyUuid"=$1)`, [company]);
await q(`DELETE FROM "TaskDependency" WHERE "taskUuid" IN (SELECT uuid FROM "Task" WHERE "companyUuid"=$1)`, [company]);
for (const t of ["AgentSession", "Task", "ProjectMember", "Project", "Agent"]) await q(`DELETE FROM "${t}" WHERE "companyUuid"=$1`, [company]);
await q(`DELETE FROM "User" WHERE "companyUuid"=$1 AND uuid<>$2`, [company, me.uuid]);

async function user(name, email) {
  const uuid = randomUUID();
  await q(`INSERT INTO "User"(uuid,"companyUuid","oidcSub",email,name,"nameCustomized") VALUES($1,$2,$3,$4,$5,true)`, [uuid, company, `seed-${email}`, email, name]);
  return uuid;
}
const bob = await user("Bob Martinez", "bob@example.com");
async function project(name, visibility) {
  const uuid = randomUUID();
  await q(`INSERT INTO "Project"(uuid,"companyUuid",name,visibility,"createdByUuid","updatedAt") VALUES($1,$2,$3,$4,$5,now())`, [uuid, company, name, visibility, me.uuid]);
  return uuid;
}
const reports = await project("Reports", "public");
// Alice is its admin; Bob, who owns the agent, is no member.
const billing = await project("Billing migration", "private");
await q(`INSERT INTO "ProjectMember"(uuid,"companyUuid","projectUuid","userUuid",role,"updatedAt") VALUES($1,$2,$3,$4,'admin',now())`, [randomUUID(), company, billing, me.uuid]);

async function agent(name, owner) {
  const uuid = randomUUID();
  await q(`INSERT INTO "Agent"(uuid,"companyUuid",name,"ownerUuid") VALUES($1,$2,$3,$4)`, [uuid, company, name, owner]);
  return uuid;
}
const scout = await agent("Scout", bob);
const atlas = await agent("Atlas", me.uuid);

let minute = 0;
async function task(title, data = {}) {
  const uuid = randomUUID();
  const row = { projectUuid: reports, status: "assigned", priority: "medium", assigneeType: "agent", assigneeUuid: scout, ...data };
  await q(`INSERT INTO "Task"(uuid,"companyUuid","projectUuid",title,status,priority,"assigneeType","assigneeUuid","assignedAt","createdByUuid","updatedAt")
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())`,
    [uuid, company, row.projectUuid, title, row.status, row.priority, row.assigneeType, row.assigneeUuid, row.assigneeUuid ? at(-600 + minute++) : null, me.uuid]);
  return uuid;
}
const depend = (taskUuid, dependsOnUuid) => q(`INSERT INTO "TaskDependency"("taskUuid","dependsOnUuid") VALUES($1,$2)`, [taskUuid, dependsOnUuid]);

const working = await task("Add CSV export to the reports page", { status: "in_progress" });
const session = randomUUID();
await q(`INSERT INTO "AgentSession"(uuid,"companyUuid","agentUuid",name,status,"lastActiveAt","updatedAt") VALUES($1,$2,$3,'main','active',now(),now())`, [session, company, scout]);
await q(`INSERT INTO "SessionTaskCheckin"("sessionUuid","taskUuid") VALUES($1,$2)`, [session, working]);
const active = await task("Fix the time zone in the weekly summary", { status: "in_progress" });
const free = await task("Sort the report list by date", { priority: "high" });
const flagged = await task("Import the sample files");
const both = await task("Publish the weekly summary");
const viaBlocker = await task("Send the summary by email");
const noAccess = await task("Move invoices to the new ledger", { projectUuid: billing });
const last = await task("Add a footer to the PDF", { priority: "low" });
const blocker = await task("Agree the summary layout", { assigneeUuid: atlas });
await depend(both, blocker);
await depend(viaBlocker, blocker);

writeFileSync("/home/dev/design-gen/qmb/seed.json", JSON.stringify({ company, me: me.uuid, bob, scout, atlas, reports, billing,
  tasks: { working, active, free, flagged, both, viaBlocker, noAccess, last, blocker } }, null, 2));
console.log("seeded", scout);
await db.end();
