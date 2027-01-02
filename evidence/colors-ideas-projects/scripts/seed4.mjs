// For the fix round of the color task e4469f3e: an idea of a person who cannot open the target project,
// so that the move dialog shows its warning with the counts. Run once, after seed3.mjs.
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { db, DIR } from "./lib.mjs";
const S = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const c = await db();
const now = new Date();
const lab = randomUUID(), idea = randomUUID();
await c.query(`INSERT INTO "Project" (uuid, "companyUuid", name, description, visibility, "createdByUuid", "updatedAt") VALUES ($1,$2,'Lab','Private try-outs.','private',$3,$4)`, [lab, S.company, S.me, now]);
await c.query(`INSERT INTO "ProjectMember" (uuid, "companyUuid", "projectUuid", "userUuid", role, "addedByUuid", "updatedAt") VALUES ($1,$2,$3,$4,'admin',$4,$5)`, [randomUUID(), S.company, lab, S.me, now]);
await c.query(`INSERT INTO "Idea" (uuid, "companyUuid", "projectUuid", title, content, status, "createdByUuid", "assigneeType", "assigneeUuid", "createdAt", "updatedAt") VALUES ($1,$2,$3,'A page about the team','A page about the team.','open',$4,'user',$5,$6,$6)`, [idea, S.company, S.web, S.me, S.sam, now]);
writeFileSync(DIR + "/seed4.json", JSON.stringify({ lab, idea }));
console.log("seeded a private project and an idea of Sam");
await c.end();
