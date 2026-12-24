// Seeds one project that requires designs, and one proposal per first state of the Designs section.
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { base, dir, dbUrl, pw, pg } from "./lib.mjs";
const api = await pw.request.newContext({ baseURL: base, storageState: `${dir}/state.json`, extraHTTPHeaders: { Origin: base } });
const call = async (method, path, data) => {
  const res = await api.fetch(path, { method, data });
  const body = await res.json().catch(() => ({}));
  if (!res.ok()) throw new Error(`${method} ${path} -> ${res.status()} ${JSON.stringify(body)}`);
  return body.data;
};
const db = new pg.Client({ connectionString: dbUrl }); await db.connect();
const user = (await db.query('SELECT uuid, "companyUuid" FROM "User" LIMIT 1')).rows[0];
await db.query('UPDATE "User" SET designer = true, name = $2 WHERE uuid = $1', [user.uuid, "Dana Reyes"]);
const project = await call("POST", "/api/projects", { name: "Storefront", description: "Checkout redesign" });
const projectUuid = project.uuid ?? project.project?.uuid;
const docId = randomUUID();
const baseUrl = "https://openpencil.invalid";
await db.query('INSERT INTO "DesignPluginConfig" (uuid, "companyUuid", "providerId", enabled, config, "updatedByUuid", "updatedAt") VALUES ($1,$2,$3,true,$4,$5, now())',
  [randomUUID(), user.companyUuid, "openpencil", JSON.stringify({ baseUrl, workspaceId: randomUUID() }), user.uuid]);
await db.query('UPDATE "Project" SET "requireDesign" = true WHERE uuid = $1', [projectUuid]);

const idea = async (title, includesUi) => {
  const uuid = randomUUID();
  await db.query('INSERT INTO "Idea" (uuid, "companyUuid", "projectUuid", title, content, status, "elaborationStatus", "createdByUuid", "includesUi", "includesUiSetByType", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())',
    [uuid, user.companyUuid, projectUuid, title, "Shoppers drop out between cart and payment.", "elaborated", "resolved", user.uuid, includesUi, "user"]);
  return uuid;
};
const docs = [{ uuid: randomUUID(), type: "prd", title: "PRD: Checkout flow redesign", content: "## Goal\n\nOne page for cart, shipping and payment." }];
const tasks = [
  { uuid: randomUUID(), title: "Build the one-page checkout", description: "Cart, shipping and payment on one page.", priority: "high", storyPoints: 5, acceptanceCriteriaItems: [{ description: "The three steps are on one page", required: true }] },
  { uuid: randomUUID(), title: "Migrate saved carts", description: "Keep carts saved before the change.", priority: "medium", storyPoints: 2, acceptanceCriteriaItems: [{ description: "Saved carts open in the new page", required: true }] },
];
const proposal = async (title, ideas, over = {}) => {
  const uuid = randomUUID();
  await db.query('INSERT INTO "Proposal" (uuid, "companyUuid", "projectUuid", title, description, "inputType", "inputUuids", "documentDrafts", "taskDrafts", status, "createdByUuid", "createdByType", "designWaivedByUuid", "designWaivedAt", "designWaiverReason", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now())',
    [uuid, user.companyUuid, projectUuid, title, "One page for cart, shipping and payment.", "idea", JSON.stringify(ideas), JSON.stringify(docs), JSON.stringify(tasks), over.status ?? "draft", user.uuid, "user",
      over.waived ? user.uuid : null, over.waived ? new Date("2026-12-23T16:20:00Z") : null, over.waived ? "Copy change only. No screen moves or changes." : null]);
  return uuid;
};
const image = readFileSync(`${dir}/snapshot.png`);
const frame = async (proposalUuid, node, title, at) => {
  const uuid = randomUUID();
  await db.query('INSERT INTO "DesignLink" (uuid, "companyUuid", "projectUuid", "proposalUuid", "providerId", "externalId", kind, url, title, "createdByUuid", "createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [uuid, user.companyUuid, projectUuid, proposalUuid, "openpencil", `${docId}/${node}`, "frame", `${baseUrl}/documents/${docId}#node=${node}`, title, user.uuid, at]);
  await db.query('INSERT INTO "DesignSnapshot" (uuid, "linkUuid", trigger, pinned, "sourceRevision", "sourceSavedAt", "imageMime", image, "imageReduced", "createdByUuid") VALUES ($1,$2,$3,false,$4,$5,$6,$7,false,$8)',
    [randomUUID(), uuid, "manual", "rev-1", new Date("2026-12-22T15:55:00Z"), "image/png", image, user.uuid]);
  return uuid;
};
const ui = await idea("One-page checkout", true);
const noUi = await idea("Faster cart API", false);
const seed = { projectUuid, companyUuid: user.companyUuid, userUuid: user.uuid, docId, baseUrl, ui, noUi };
// twoDesigns: starts open, 2.  needsDesign: starts open, 0.  noDesignNeeded: starts closed, 0.
// waived: starts closed, 0 and the words.  waivedLinked: starts open, 1 and the words.  approved: starts open, 1.  approvedNone: closed.
seed.twoDesigns = await proposal("Checkout flow redesign", [ui]);
await frame(seed.twoDesigns, "12:34", "Checkout flow — v3 · 12:34", new Date("2026-12-22T15:00:00Z"));
await frame(seed.twoDesigns, "12:40", "Order review · 12:40", new Date("2026-12-22T15:10:00Z"));
seed.needsDesign = await proposal("Saved payment methods", [ui]);
seed.noDesignNeeded = await proposal("Cart API latency", [noUi]);
seed.waived = await proposal("Checkout copy update", [ui], { waived: true });
seed.waivedLinked = await proposal("Checkout copy and badge", [ui], { waived: true });
await frame(seed.waivedLinked, "12:52", "Trust badge · 12:52", new Date("2026-12-22T15:20:00Z"));
seed.approved = await proposal("Guest checkout", [ui], { status: "approved" });
await frame(seed.approved, "12:60", "Guest checkout · 12:60", new Date("2026-12-22T15:30:00Z"));
seed.approvedNone = await proposal("Tax rounding fix", [ui], { status: "approved" });
seed.pendingNeeds = await proposal("Address autocomplete", [ui], { status: "pending" });
writeFileSync(`${dir}/seed.json`, JSON.stringify(seed, null, 2));
console.log(seed);
await db.end(); await api.dispose();
