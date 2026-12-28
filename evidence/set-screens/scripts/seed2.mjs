// Brings two seeded ideas closer to their approved pictures: the closed-PR idea gets a branch without a PR and a PR that the
// host could not read just now; the finished idea gets a third set that is in progress. Safe to run again.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { db, DIR } from "./lib.mjs";
const seed = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const c = await db();
const ago = (min) => new Date(Date.now() - min * 60000);
const E = seed.closedPr;
await c.query("BEGIN");
async function repo(name) {
  const found = (await c.query(`SELECT uuid FROM "IdeaRepository" WHERE "ideaUuid" = $1 AND "repoKey" = $2`, [E.uuid, name])).rows[0];
  if (found) return null;
  const uuid = randomUUID();
  await c.query(`INSERT INTO "IdeaRepository" (uuid, "companyUuid", "ideaUuid", "hostId", repo, "repoKey", url, "proposalUuid", "addedByType", "addedByUuid") VALUES ($1,$2,$3,'github',$4,$4,$5,$6,'agent',$7)`,
    [uuid, seed.company, E.uuid, name, `https://github.com/${name}`, E.proposal, seed.homer]);
  return uuid;
}
const link = (branch, title) => c.query(`INSERT INTO "IdeaBranchTask" ("branchUuid", "taskUuid") VALUES ($1, $2)`, [branch, E.tasks[title]]);
const docs = await repo("acme-labs/csv-kit-docs");
if (docs) {
  const uuid = randomUUID();
  await c.query(`INSERT INTO "IdeaBranch" (uuid, "companyUuid", "repositoryUuid", branch, "createdAt", "updatedAt") VALUES ($1,$2,$3,$4,$5,now())`, [uuid, seed.company, docs, E.branch, ago(190)]);
  await link(uuid, "Quote fields that contain commas");
}
const cli = await repo("acme-labs/csv-cli");
if (cli) {
  const uuid = randomUUID();
  await c.query(`INSERT INTO "IdeaBranch" (uuid, "companyUuid", "repositoryUuid", branch, "prNumber", "prUrl", "hostStatus", "hostReadAt", "hostCheckedAt", "hostError", "createdAt", "updatedAt")
    VALUES ($1,$2,$3,$4,52,'https://github.com/acme-labs/csv-cli/pull/52','open',$5,$6,'timeout',$7,now())`, [uuid, seed.company, cli, E.branch, ago(300), ago(2), ago(400)]);
  await link(uuid, "Add a byte order mark for Excel");
}
const D = seed.finished;
await c.query(`UPDATE "Task" SET status = 'in_progress', "completedAt" = NULL WHERE uuid = $1`, [D.tasks["Send the export by email"]]);
await c.query("COMMIT");
console.log("added:", { docs: Boolean(docs), cli: Boolean(cli) });
await c.end();
