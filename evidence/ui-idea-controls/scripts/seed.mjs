import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { pw, pg, base, dir, dbUrl } from "./lib.mjs";

const api = await pw.request.newContext({ baseURL: base, storageState: `${dir}/state.json`, extraHTTPHeaders: { Origin: base } });
const call = async (method, path, data) => {
  const res = await api.fetch(path, { method, data });
  const body = await res.json().catch(() => ({}));
  if (!res.ok()) throw new Error(`${method} ${path} -> ${res.status()} ${JSON.stringify(body)}`);
  return body.data;
};
const db = new pg.Client({ connectionString: dbUrl }); await db.connect();
const q = (text, values) => db.query(text, values);
const user = (await q('SELECT uuid, "companyUuid" FROM "User" LIMIT 1')).rows[0];
const company = user.companyUuid;
await q('UPDATE "User" SET designer = true, name = $2 WHERE uuid = $1', [user.uuid, "Bill W"]);
await q('DELETE FROM "DesignPluginConfig"');
await q('INSERT INTO "DesignPluginConfig" (uuid, "companyUuid", "providerId", enabled, config, "updatedByUuid", "updatedAt") VALUES ($1,$2,$3,true,$4,$5, now())',
  [randomUUID(), company, "fake", "{}", user.uuid]);

await call("PUT", "/api/design/credentials/fake", { token: "local-fake-token" }).catch((error) => console.log("no token linked:", String(error).slice(0, 300)));

const agent = async (name, roles) => {
  const uuid = randomUUID();
  await q('INSERT INTO "Agent" (uuid, "companyUuid", name, roles, permissions, "ownerUuid") VALUES ($1,$2,$3,$4,$5,$6)', [uuid, company, name, roles, [], user.uuid]);
  return uuid;
};
const marvin = await agent("Marvin", ["designer_agent"]);
const homer = await agent("Homer", ["designer_agent"]);
await agent("Bob", ["pm_agent"]);

const project = async (name, description, over = {}) => {
  const made = await call("POST", "/api/projects", { name, description });
  const uuid = made.uuid ?? made.project?.uuid;
  await q('UPDATE "Project" SET "requireDesign" = $2, "designerAgentUuid" = $3 WHERE uuid = $1', [uuid, over.requireDesign ?? false, over.designer ?? null]);
  return uuid;
};
const idea = async (projectUuid, title, includesUi = null, setBy = null) => {
  const uuid = randomUUID();
  await q('INSERT INTO "Idea" (uuid, "companyUuid", "projectUuid", title, content, status, "elaborationStatus", "includesUi", "includesUiSetByType", "createdByUuid", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())',
    [uuid, company, projectUuid, title, `${title}: what it should do and why it matters to the people who use the store.`, "elaborated", "resolved", includesUi, setBy, user.uuid]);
  return uuid;
};
const LONG = "The page keeps cart, shipping and payment on one screen. ".repeat(4);
const proposal = async (projectUuid, title, inputUuids, over = {}) => {
  const uuid = randomUUID();
  await q('INSERT INTO "Proposal" (uuid, "companyUuid", "projectUuid", title, description, "inputType", "inputUuids", "documentDrafts", "taskDrafts", status, "createdByUuid", "createdByType", "designWaivedByUuid", "designWaivedAt", "designWaiverReason", "updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now())',
    [uuid, company, projectUuid, title, "One page for cart, shipping and payment.", "idea", JSON.stringify(inputUuids),
      JSON.stringify([{ uuid: randomUUID(), type: "prd", title: "PRD", content: LONG }, { uuid: randomUUID(), type: "tech_design", title: "Tech design", content: LONG }]),
      JSON.stringify([{ uuid: randomUUID(), title: "Build the page", description: "Build it.", priority: "medium", storyPoints: 2, acceptanceCriteriaItems: [{ description: "It works." }] }]),
      over.status ?? "draft", user.uuid, "user", over.waived ? user.uuid : null, over.waived ? new Date("2026-12-22T15:40:00Z") : null, over.waived ?? null]);
  return uuid;
};
const image = readFileSync(`${dir}/snapshot.png`);
const frame = async (projectUuid, proposalUuid, title, captured) => {
  const uuid = randomUUID();
  const id = `checkout-file/frame-${captured ? 1 : 2}`;
  await q('INSERT INTO "DesignLink" (uuid, "companyUuid", "projectUuid", "proposalUuid", "providerId", "externalId", kind, url, title, "createdByUuid") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [uuid, company, projectUuid, proposalUuid, "fake", id, "frame", `https://fake-design.example/frame/${encodeURIComponent(id)}`, title, user.uuid]);
  if (captured) await q('INSERT INTO "DesignSnapshot" (uuid, "linkUuid", trigger, pinned, "sourceRevision", "sourceSavedAt", "imageMime", image, "createdByUuid") VALUES ($1,$2,$3,false,$4,$5,$6,$7,$8)',
    [randomUUID(), uuid, "manual", "rev-1", new Date("2026-12-22T09:55:00Z"), "image/png", image, user.uuid]);
  return uuid;
};

// Storefront: the setting is on, Marvin is the designer.
const on = await project("Storefront", "Checkout redesign", { requireDesign: true, designer: marvin });
const unset = await idea(on, "Export wizard");
const ui = await idea(on, "Checkout redesign", true, "agent");
const ui2 = await idea(on, "Order history page", true, "user");
const noUi = await idea(on, "Rate limiter for the orders API", false, "user");
const missing = await proposal(on, "Checkout and exports", [unset, ui, ui2]);
const capture = await proposal(on, "Checkout flow redesign", [ui]);
await frame(on, capture, "Checkout / Payment step", false);
const waived = await proposal(on, "Checkout copy changes", [ui], { waived: "Copy change only. The layout and the components stay as they are." });
const passed = await proposal(on, "Checkout with a captured frame", [ui]);
await frame(on, passed, "Checkout / Cart", true);
const waivedCaptured = await proposal(on, "Checkout button labels", [ui], { waived: "Only the button label changes. No screen is added or rearranged." });
await frame(on, waivedCaptured, "Checkout / Cart", true);
const waivedUnset = await proposal(on, "Exports and checkout copy", [ui, unset], { waived: "Copy change only. The layout and the components stay as they are." });
const deletedDraft = await proposal(on, "Saved carts", [randomUUID()]);
const deletedPending = await proposal(on, "Saved carts, second try", [randomUUID()], { status: "pending" });

// Docs site: the setting is off. Help centre: off, with a designer chosen earlier.
const off = await project("Docs site", "Public documentation");
const offKept = await project("Help centre", "Articles and search", { designer: marvin });
const offIdea = await idea(off, "Search box", true, "agent");

// Billing: private, the signed-in person is a viewer.
const viewer = await project("Billing", "Invoices and receipts", { requireDesign: true, designer: marvin });
const viewerYes = await idea(viewer, "Invoice download page", true, "agent");
const viewerUnset = await idea(viewer, "Receipt emails");
const viewerNo = await idea(viewer, "Tax rounding fix", false, "user");
const viewerWaived = await proposal(viewer, "Receipt wording", [viewerYes], { waived: "Wording only. No screen changes." });
await q('UPDATE "Project" SET visibility = $2 WHERE uuid = $1', [viewer, "private"]);
await q('DELETE FROM "ProjectMember" WHERE "projectUuid" = $1', [viewer]);
await q('INSERT INTO "ProjectMember" (uuid, "companyUuid", "projectUuid", "userUuid", role, "updatedAt") VALUES ($1,$2,$3,$4,$5, now())', [randomUUID(), company, viewer, user.uuid, "viewer"]);
// Another person is the admin: a private project with no admin makes the first user one.
const other = randomUUID();
await q('INSERT INTO "User" (uuid, "companyUuid", "oidcSub", email, name) VALUES ($1,$2,$3,$4,$5)', [other, company, `other-${other}`, "riker@chorus.local", "Riker"]);
await q('INSERT INTO "ProjectMember" (uuid, "companyUuid", "projectUuid", "userUuid", role, "updatedAt") VALUES ($1,$2,$3,$4,$5, now())', [randomUUID(), company, viewer, other, "admin"]);

const info = { company, user: user.uuid, marvin, homer, on, off, offKept, viewer, ideas: { unset, ui, ui2, noUi, offIdea, viewerYes, viewerUnset, viewerNo },
  proposals: { missing, capture, waived, waivedCaptured, waivedUnset, passed, deletedDraft, deletedPending, viewerWaived } };
writeFileSync(`${dir}/seed.json`, JSON.stringify(info, null, 2));
console.log(info);
await db.end(); await api.dispose();
