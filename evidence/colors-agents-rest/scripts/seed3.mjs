// A schedule and a team, for the menus with a red entry (color task e4469f3e). Run once, after seed2.mjs.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { db, DIR } from "./lib.mjs";
const S = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const c = await db();
const now = new Date();
await c.query(`INSERT INTO "Schedule" (uuid, "companyUuid", "projectUuid", name, cron, timezone, enabled, "assigneeUuid", template, "nextRunAt", "createdByType", "createdByUuid", "updatedAt")
  VALUES ($1,$2,$3,'Check the links every Monday','0 7 * * 1','UTC',true,$4,$5,$6,'user',$7,$8)`,
  [randomUUID(), S.company, S.web, S.atlas, JSON.stringify({ title: "Check the links", description: "Open every link of the site.", priority: "medium", acceptanceCriteriaItems: [{ description: "No dead link", required: true }] }), new Date(Date.now() + 86400000), S.me, now]);
await c.query(`INSERT INTO "AgentTeam" (uuid, "companyUuid", "ownerUuid", name, description, "updatedAt") VALUES ($1,$2,$3,'Site builders','Two agents for the website.',$4)`, [randomUUID(), S.company, S.me, now]);
console.log("seeded a schedule and a team");
await c.end();
