// Made-up data for the screens of the color task e4469f3e (Ideas and Projects), on top of seed.mjs:
// ideas in every group and with every mark, a lineage, question rounds in every state, project groups with a
// finished, a running and an empty project, activity of every kind, and document drafts of an unknown type.
// Run once, after seed.mjs.
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { db, DIR } from "./lib.mjs";
const S = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const c = await db();
const ins = async (table, row, key = "uuid") => {
  const data = key ? { [key]: randomUUID(), ...row } : row;
  const cols = Object.keys(data);
  await c.query(
    `INSERT INTO "${table}" (${cols.map((k) => `"${k}"`).join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
    cols.map((k) => (k !== "roles" && data[k] !== null && typeof data[k] === "object" && !(data[k] instanceof Date) ? JSON.stringify(data[k]) : data[k])),
  );
  return data[key];
};
const ago = (min) => new Date(Date.now() - min * 60000);
const now = new Date();
const { company, me, sam, atlas, scout, web } = S;
const wb = { companyUuid: company, projectUuid: web, updatedAt: now };
const I = {}, G = {}, PR = {};
await c.query("BEGIN");

// ---------------------------------------------------------------- Ideas
let age = 3000;
const idea = async (key, title, extra = {}) => {
  age -= 120;
  I[key] = await ins("Idea", { ...wb, title, content: `${title}.`, status: "open", createdByUuid: me, createdAt: ago(age), ...extra });
};
const byAgent = { assigneeType: "agent", assigneeUuid: atlas };
await idea("dark", "A dark version of the site");                                                        // Open
await idea("prices", "Prices in the customer's currency");                                               // Open
await idea("faq", "Answers to the ten most common questions", { status: "elaborating", elaborationStatus: "validating", elaborationDepth: "standard", ...byAgent });       // Researching
await idea("login", "Sign in with a customer account", { status: "elaborating", elaborationStatus: "pending_answers", elaborationDepth: "standard", ...byAgent }); // Answer questions
await idea("reviews", "Customer reviews on product pages", { status: "elaborated", elaborationStatus: "resolved", elaborationDepth: "standard", ...byAgent });   // Done, with rounds in every state
// A theme with two children, for the lineage view.
await idea("shop", "Everything for the shop", { status: "elaborated", elaborationStatus: "resolved", ...byAgent });
await c.query(`UPDATE "Idea" SET "parentUuid" = $1 WHERE uuid = ANY($2)`, [I.shop, [I.prices, I.login, S.I.images]]);

const round = async (ideaKey, roundNumber, status, questions, extra = {}) => {
  const uuid = await ins("QuestionRound", { companyUuid: company, targetType: "idea", targetUuid: I[ideaKey], roundNumber, status, createdByType: "agent", createdByUuid: atlas, updatedAt: now, addressees: [{ type: "user", uuid: me }], ...extra });
  for (const [index, q] of questions.entries()) {
    await ins("Question", { roundUuid: uuid, questionId: `q${index + 1}`, text: q.text, category: q.category ?? "scope", options: q.options.map((label, i) => ({ id: "abcde"[i], label })),
      ...(q.answer !== undefined && { selectedOptionId: "abcde"[q.answer], answeredAt: ago(600), answeredByType: "user", answeredByUuid: me }) });
  }
};
await round("login", 1, "pending_answers", [
  { text: "Which accounts can sign in?", options: ["Only customers with an order", "Everybody with a mail address"] },
  { text: "How long does a sign-in last?", category: "non_functional", options: ["One day", "Thirty days", "Until the customer signs out"] },
]);
await round("reviews", 1, "resolved", [{ text: "Who can write a review?", options: ["Only buyers", "Everybody"], answer: 0 }], { resolvedAt: ago(500), validatedAt: ago(500) });
await round("reviews", 2, "answered", [{ text: "Are stars enough, or also a text?", category: "functional", options: ["Stars only", "Stars and a text"], answer: 1 }], { isAppended: true });
await round("reviews", 3, "withdrawn", [{ text: "Should a shop owner answer reviews?", options: ["Yes", "No"] }], { isAppended: true, withdrawnAt: ago(300) });
await round("reviews", 4, "pending_answers", [{ text: "Show the newest or the most helpful review first?", category: "user_scenario", options: ["Newest", "Most helpful"] }], { isAppended: true });

// A finished idea: approved proposal, every task done or closed.
const draft = (title) => ({ uuid: randomUUID(), title, description: `${title}.`, storyPoints: 2, priority: "medium" });
const reviewDrafts = [draft("Stars under the product name"), draft("Form for a review"), draft("Old reviews from the shop system")];
const reviewsProposal = await ins("Proposal", { ...wb, title: "Reviews with stars and a text", description: "Buyers rate a product with one to five stars and a short text.", inputType: "idea", inputUuids: [I.reviews], status: "approved",
  createdByUuid: atlas, createdByType: "agent", createdAt: ago(900), reviewedByUuid: me, reviewedAt: ago(800),
  documentDrafts: [{ uuid: randomUUID(), type: "prd", title: "Reviews: requirements", content: "# Reviews\n\nBuyers rate a product." }],
  taskDrafts: reviewDrafts });
for (const [index, d] of reviewDrafts.entries()) {
  await ins("Task", { ...wb, title: d.title, description: d.description, status: index === 2 ? "closed" : "done", priority: "medium", storyPoints: 2, proposalUuid: reviewsProposal, createdByUuid: atlas, createdAt: ago(790),
    ...(index !== 2 && { assigneeType: "agent", assigneeUuid: scout, assignedAt: ago(700), assignedByType: "user", assignedByUuid: me, completedAt: ago(100 + index) }) });
}
// The draft proposal of seed.mjs gets a design document and one of a type that the app does not know.
const blog = (await c.query(`SELECT "documentDrafts" FROM "Proposal" WHERE uuid = $1`, [S.P.blog])).rows[0].documentDrafts;
blog.push({ uuid: randomUUID(), type: "design", title: "Blog: screens", content: "# Screens\n\nList and post." }, { uuid: randomUUID(), type: "memo", title: "Notes from the editors", content: "# Notes\n\nThree wishes." });
await c.query(`UPDATE "Proposal" SET "documentDrafts" = $1 WHERE uuid = $2`, [JSON.stringify(blog), S.P.blog]);
// The same on the approved proposal with tasks in every status, for the proposal tab of the idea panel.
await c.query(`UPDATE "Proposal" SET "documentDrafts" = $1 WHERE uuid = $2`, [JSON.stringify([
  { uuid: randomUUID(), type: "prd", title: "Faster images: requirements", content: "# Requirements\n\nPages load in two seconds." },
  { uuid: randomUUID(), type: "tech_design", title: "Picture pipeline", content: "# Pipeline\n\nThree formats." },
  { uuid: randomUUID(), type: "design", title: "Placeholder while a picture loads", content: "# Placeholder\n\nA gray box." },
  { uuid: randomUUID(), type: "memo", title: "Numbers from the shop team", content: "# Numbers\n\nTen pages." },
]), S.P.images]);

// ---------------------------------------------------------------- Activity of every kind
const act = (min, targetType, targetUuid, action, actor, value = null, projectUuid = web) =>
  ins("Activity", { companyUuid: company, projectUuid, targetType, targetUuid, action, value, createdAt: ago(min), ...(actor === me || actor === sam ? { actorType: "user" } : { actorType: "agent" }), actorUuid: actor });
await act(5, "task", Object.values(S.T)[1], "status_changed", scout, { status: "in_progress" });
await act(12, "idea", I.login, "elaboration_started", atlas);
await act(25, "proposal", S.P.contact, "submitted", scout);
await act(40, "document", Object.values(S.D)[0], "created", atlas);
await act(55, "task", Object.values(S.T)[0], "status_changed", me, { status: "done" });
await act(70, "idea", I.dark, "created", me);

// ---------------------------------------------------------------- Projects and groups
const group = async (key, name, description, sortOrder) => { G[key] = await ins("ProjectGroup", { companyUuid: company, name, description, createdByUuid: me, sortOrder, updatedAt: now }); };
await group("shop", "Online shop", "Everything customers see.", 1);
await group("inside", "Internal tools", "For the team.", 2);
await group("later", "Next year", "", 3);
const project = async (key, name, description, groupKey, tasks) => {
  PR[key] = await ins("Project", { companyUuid: company, name, description, createdByUuid: me, updatedAt: now, groupUuid: groupKey ? G[groupKey] : null });
  for (const [index, status] of tasks.entries()) {
    await ins("Task", { companyUuid: company, projectUuid: PR[key], updatedAt: now, title: `${name}: step ${index + 1}`, status, priority: "medium", createdByUuid: me, createdAt: ago(2000 - index),
      ...(status !== "open" && { assigneeType: "agent", assigneeUuid: atlas, assignedAt: ago(900), assignedByType: "user", assignedByUuid: me }) });
  }
};
await c.query(`UPDATE "Project" SET "groupUuid" = $1, description = 'New pages, a blog and faster pictures.' WHERE uuid = $2`, [G.shop, web]);
await c.query(`UPDATE "Project" SET "groupUuid" = $1 WHERE uuid = $2`, [G.shop, S.empty]);
await project("checkout", "Checkout in three steps", "Address, payment, overview.", "shop", ["done", "done", "done", "done"]);
await project("beta", "Beta", "Try-outs.", "shop", ["done", "in_progress", "open", "open"]);
await project("data", "Data platform", "Numbers for the team.", "inside", ["done", "done", "to_verify", "open", "open", "open"]);
await project("docs", "Docs", "", "inside", []);
await project("alpha", "Alpha", "No group.", null, ["done", "done"]);
await project("wiki", "Team wiki", "No group, nothing done yet.", null, ["open", "open", "open"]);
for (const [index, key] of ["checkout", "beta", "data"].entries()) {
  const task = (await c.query(`SELECT uuid FROM "Task" WHERE "projectUuid" = $1 LIMIT 1`, [PR[key]])).rows[0].uuid;
  await act(90 + index * 30, ["task", "proposal", "document"][index], task, index === 0 ? "status_changed" : "created", atlas, index === 0 ? { status: "done" } : null, PR[key]);
}
await act(200, "comment", I.dark, "comment_added", sam, null, PR.beta);

// The folder summary on the Overview: two agents with a fixed folder for this project.
for (const [agent, cwd] of [[atlas, "/home/dana/website"], [scout, "/home/dana/website-pictures"]]) {
  await ins("ProjectAgentCwdPreference", { companyUuid: company, userUuid: me, projectUuid: web, agentUuid: agent, host: "workstation", cwd, updatedAt: now });
}
await c.query("COMMIT");
writeFileSync(DIR + "/seed2.json", JSON.stringify({ I, G, PR, reviewsProposal }, null, 2));
console.log("seeded", { I, G, PR });
await c.end();
