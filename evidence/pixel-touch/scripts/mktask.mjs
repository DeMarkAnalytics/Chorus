import { launch, BASE, sql } from "./lib.mjs";
const { browser, ctx } = await launch();
const P = sql(`SELECT uuid FROM "Project" WHERE name='Orchard' LIMIT 1;`).trim();
const r = await ctx.request.post(`${BASE}/api/projects/${P}/tasks`, { data: { title: "Prune the apple trees", description: "For the scope check" } });
const body = await r.json();
console.log(r.status(), body.success);
const uuid = body.data?.uuid;
console.log(sql(`UPDATE "Task" SET status='in_progress', "assigneeType"='agent', "assigneeUuid"=(SELECT uuid FROM "Agent" WHERE name='Tamsin'), "updatedAt"=now() WHERE uuid='${uuid}' RETURNING status;`));
await browser.close();
