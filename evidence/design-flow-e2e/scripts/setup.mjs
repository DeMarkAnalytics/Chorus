import { randomUUID } from "node:crypto";
import { q, S, save, rest, ok, mcp, login, bcrypt, log, db } from "./lib.mjs";
const co = (await q('SELECT uuid FROM "Company" LIMIT 1'))[0]; S.company = co.uuid;
await q('UPDATE "Company" SET "localAuthEnabled"=true, "oidcEnabled"=false WHERE uuid=$1', [co.uuid]);
const hash = await bcrypt.hash("e2e-Passw0rd-throwaway", 10);
S.people = {};
for (const [u, name, adm, des] of [["bill", "Bill (admin)", true, false], ["erin", "Erin (editor)", false, false], ["vic", "Vic (viewer)", false, false]]) {
  const uuid = randomUUID(); S.people[u] = uuid;
  await q('INSERT INTO "User"(uuid,"companyUuid","oidcSub",email,"localEmail",username,name,"authType","passwordHash","workspaceAdmin",designer,status) VALUES($1,$2,$3,$4,$4,$5,$6,\'local\',$7,$8,$9,\'active\')', [uuid, co.uuid, "local_" + uuid, u + "@e2e.local", u, name, hash, adm, des]);
}
const bill = await login("bill");
log("enable plugin", (await rest(bill, "PUT", "/api/design/config/fake", { enabled: true, config: {} })).status);
S.agents = {};
for (const [k, name, role] of [["pm", "Pam (pm_agent)", "pm_agent"], ["designer", "Dee (designer_agent)", "designer_agent"], ["dev", "Devon (developer_agent)", "developer_agent"]]) {
  const a = ok(await rest(bill, "POST", "/api/agents", { name, roles: [role] }));
  S.agents[k] = { uuid: a.uuid, name, key: ok(await rest(bill, "POST", "/api/api-keys", { agentUuid: a.uuid, name: k })).key };
}
save();
for (const k in S.agents) { const m = await mcp(S.agents[k].key); const t = await m.tools(); log(k, t.length, t.map((x) => x.name).join(" ")); if (k === "pm") for (const x of t.filter((x) => /create_idea|edit_idea|create_proposal|start_elab|create_tasks|add_task_draft|add_document_draft|assign_task|update_task$|add_comment/.test(x.name))) log(x.name, Object.fromEntries(Object.entries(x.inputSchema.properties).map(([a, b]) => [a, b.type ?? b.enum ?? "?"])), x.inputSchema.required); }
await db.end(); process.exit(0);
