// Puts the seeded proposals back as seed.mjs made them, after interact.mjs or back.mjs changed them.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dir, dbUrl, pg } from "./lib.mjs";
const seed = JSON.parse(readFileSync(`${dir}/seed.json`, "utf8"));
const db = new pg.Client({ connectionString: dbUrl }); await db.connect();
const image = readFileSync(`${dir}/snapshot.png`);
const old = (await db.query('SELECT uuid FROM "DesignLink" WHERE "proposalUuid" = $1', [seed.twoDesigns])).rows.map((r) => r.uuid);
await db.query('DELETE FROM "DesignSnapshot" WHERE "linkUuid" = ANY($1)', [old]);
await db.query('DELETE FROM "DesignLink" WHERE uuid = ANY($1)', [old]);
for (const [node, title, at] of [["12:34", "Checkout flow — v3 · 12:34", "2026-12-22T15:00:00Z"], ["12:40", "Order review · 12:40", "2026-12-22T15:10:00Z"]]) {
  const uuid = randomUUID();
  await db.query('INSERT INTO "DesignLink" (uuid, "companyUuid", "projectUuid", "proposalUuid", "providerId", "externalId", kind, url, title, "createdByUuid", "createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [uuid, seed.companyUuid, seed.projectUuid, seed.twoDesigns, "openpencil", `${seed.docId}/${node}`, "frame", `${seed.baseUrl}/documents/${seed.docId}#node=${node}`, title, seed.userUuid, new Date(at)]);
  await db.query('INSERT INTO "DesignSnapshot" (uuid, "linkUuid", trigger, pinned, "sourceRevision", "sourceSavedAt", "imageMime", image, "imageReduced", "createdByUuid") VALUES ($1,$2,$3,false,$4,$5,$6,$7,false,$8)',
    [randomUUID(), uuid, "manual", "rev-1", new Date("2026-12-22T15:55:00Z"), "image/png", image, seed.userUuid]);
}
await db.query('UPDATE "Proposal" SET "designWaivedByUuid" = NULL, "designWaivedAt" = NULL, "designWaiverReason" = NULL WHERE uuid = $1', [seed.needsDesign]);
console.log((await db.query('SELECT p.title, p.status, p."designWaivedAt" IS NOT NULL AS waived, (SELECT count(*) FROM "DesignLink" l WHERE l."proposalUuid" = p.uuid) AS links FROM "Proposal" p WHERE p."projectUuid" = $1 ORDER BY p.title', [seed.projectUuid])).rows);
await db.end();
