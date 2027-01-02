// Made-up data for the pull request watch that the base brought (#361): one pull request that is ready to merge.
// Run once, after seedc.mjs. Usage: node seedpr.mjs
import { db } from "./lib.mjs";
const c = await db();
const sha = "4f1c2a9be07d35a6c8e1f0b2d9a47c63e5b81d20";
const { rows: [branch] } = await c.query(`select uuid from "IdeaBranch" where "prNumber" = 209`);
await c.query(
  `update "IdeaBranch" set "hostStatus"='approved', "hostReadAt"=now(), "hostCheckedAt"=now(), "headSha"=$2, "approvedSha"=$2, "canMerge"=true, "hasConflict"=false,
     "checksSha"=$2, "checksState"='passed', "checksReadAt"=now(), additions=48, deletions=12, "changedFiles"=3 where uuid=$1`, [branch.uuid, sha]);
await c.query(
  `insert into "PullRequestWatch" ("branchUuid","startedAt","readySha","readySince","readyToldSha") values ($1, now() - interval '3 hours', $2, now() - interval '40 minutes', $2)
   on conflict ("branchUuid") do update set "readySha"=excluded."readySha", "readySince"=excluded."readySince"`, [branch.uuid, sha]);
console.log("ready pull request on branch", branch.uuid);
await c.end();
