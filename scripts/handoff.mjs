import { writeFileSync } from "node:fs"; import { as, done, state } from "./lib.mjs";
const { buildPrompt } = await import("<checkout>/cli/prompts.mjs");
const r = await as("Coordinator", "chorus_get_notifications", { status: "all", autoMarkRead: false, limit: 50, pageSize: 50 }).catch(() => as("Coordinator", "chorus_get_notifications", {}));
const all = r.notifications ?? r; const n = all.find((x) => x.entityUuid === state.items.M2.proposal);
console.log(all.length, all.map((x) => `${x.action}:${x.entityTitle}`).join(" | ").slice(0, 400)); console.log(JSON.stringify(n).slice(0, 900));
if (n) { const p = buildPrompt(n); writeFileSync("wakes/handoff-M2-proposal.txt", typeof p === "string" ? p : JSON.stringify(p)); }
await done();
