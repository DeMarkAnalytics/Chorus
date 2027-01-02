// Made-up data for the screens of the color task: one project for the task board, the task panel and the task graph,
// and one for the project graph. Rows have the shape the services write. Run once, after the first sign-in.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { db, DIR } from "./lib.mjs";
const c = await db();
const one = async (sql, params) => (await c.query(sql, params)).rows[0];
const me = await one(`SELECT uuid, "companyUuid" FROM "User" WHERE email = 'dev@chorus.local'`);
const company = me.companyUuid;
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
await c.query("BEGIN");
await c.query(`UPDATE "User" SET name = 'Dana Reyes', "nameCustomized" = true WHERE uuid = $1`, [me.uuid]);
const agent = (name) => ins("Agent", { companyUuid: company, name, ownerUuid: me.uuid, roles: ["developer_agent"] });
const atlas = await agent("Atlas");
const scout = await agent("Scout");
const reviewer = await agent("Juno");

// ---------------------------------------------------------------- Website relaunch: board, panel, task graph
const web = await ins("Project", { companyUuid: company, name: "Website relaunch", createdByUuid: me.uuid, updatedAt: now });
const wb = { companyUuid: company, projectUuid: web, updatedAt: now };
const webIdea = await ins("Idea", { ...wb, title: "Faster pages on phones", content: "Pages load slowly on a phone.", status: "elaborated", elaborationStatus: "resolved", createdByUuid: me.uuid, createdAt: ago(3000), assigneeType: "agent", assigneeUuid: atlas });
const webPlan = await ins("Proposal", { ...wb, title: "Plan: faster pages on phones", inputType: "idea", inputUuids: [webIdea], status: "approved", createdByUuid: atlas, createdByType: "agent", reviewedByUuid: me.uuid, reviewedAt: ago(2900) });
const T = {};
async function task(key, title, description, status, points, priority, who, extra = {}) {
  const assignee = who === "me" ? { assigneeType: "user", assigneeUuid: me.uuid } : who ? { assigneeType: "agent", assigneeUuid: who } : {};
  T[key] = await ins("Task", {
    ...wb, title, description, status, priority, storyPoints: points, proposalUuid: webPlan, createdByUuid: atlas, createdAt: ago(2800),
    ...(who && { ...assignee, assignedAt: ago(900), assignedByType: "user", assignedByUuid: me.uuid }),
    ...(status === "done" && { completedAt: ago(200) }),
    ...extra,
  });
  return T[key];
}
await task("lazy", "Lazy-load images below the fold", "Load pictures only when they come near the screen.", "open", 3, "medium", null);
await task("cert", "Renew the staging certificate", "The certificate of the staging site ends next week.", "assigned", 1, "high", atlas, {
  blockedReason: "Waits for the hosting provider to confirm the domain.", blockedAt: ago(300), blockedByType: "agent", blockedByUuid: atlas, blockedWaitingType: "user", blockedWaitingUuid: me.uuid,
});
await task("video", "Compress the hero video", "The video on the start page has 14 MB.", "open", 2, "low", null);
await task("cache", "Cache headers for static files", "One year for files with a hash in the name.", "assigned", 2, "medium", scout);
await task("fonts", "Preload the two web fonts", "The text jumps when the fonts arrive late.", "open", 1, "low", null);
await task("budget", "Budget for third-party scripts", "No more than 150 KB from other sites.", "open", 1, "high", null);
await task("menu", "Mobile menu with a slide-in panel", "Opens from the right and closes with Escape or a tap outside.", "in_progress", 5, "high", atlas);
await task("webp", "Serve images in WebP and AVIF", "Convert at build time and keep JPEG as the fallback.", "in_progress", 5, "medium", scout);
await task("footer", "Footer with sitemap links", "Four columns on desktop, one on a phone.", "to_verify", 3, "medium", scout);
await task("skip", "Skip link to the main content", "The first Tab stop jumps over the header.", "to_verify", 1, "low", "me");
await task("crumbs", "Breadcrumbs on article pages", "Home, section and article, with the article not linked.", "to_verify", 2, "high", atlas);
await task("header", "Build the new header navigation", "Five entries, the current page is marked.", "done", 5, "high", atlas);
await task("map", "Map old addresses to new ones", "Every address of the old site answers with a redirect.", "done", 3, "medium", scout);
await task("redirects", "Check redirects against the access log", "Closed: the log of the old server is no longer available.", "closed", 2, "low", null);
const dep = (taskKey, onKey) => ins("TaskDependency", { taskUuid: T[taskKey], dependsOnUuid: T[onKey] }, null);
await dep("lazy", "webp");
await dep("budget", "menu");
await dep("budget", "webp");
await dep("fonts", "cache");
await dep("crumbs", "header");
await dep("footer", "header");
await dep("map", "header");

// Acceptance criteria. `status` is the check of the person, `devStatus` the self-check.
async function criteria(key, list) {
  for (const [index, [description, status, required = true, evidence = null]] of list.entries()) {
    await ins("AcceptanceCriterion", {
      taskUuid: T[key], description, required, sortOrder: index, updatedAt: now,
      status, ...(status !== "pending" && { evidence, markedByType: "user", markedBy: me.uuid, markedAt: ago(60) }),
      devStatus: status === "failed" ? "passed" : status === "pending" ? "pending" : "passed",
      ...(status !== "pending" && { devEvidence: "Checked in the browser at 390 px and 1440 px.", devMarkedByType: "agent", devMarkedBy: atlas, devMarkedAt: ago(120) }),
    });
  }
}
await criteria("menu", [["The panel opens from the right", "pending"], ["Escape closes the panel", "pending"], ["Focus stays inside the open panel", "pending"]]);
await criteria("webp", [["Every picture has a WebP and an AVIF file", "pending"], ["JPEG stays as the fallback", "pending"], ["The build fails on a picture over 400 KB", "pending"]]);
await criteria("footer", [["Four columns on desktop", "passed"], ["One column on a phone", "passed"], ["Every link has a readable name", "passed"]]);
await criteria("skip", [["The link is the first Tab stop", "passed", true, "Seen with the keyboard in two browsers."], ["It is visible when it has the focus", "pending"], ["It moves the focus to the main content", "pending"]]);
await criteria("crumbs", [
  ["The trail shows Home, the section and the article", "passed", true, "Seen on three article pages."],
  ["The article itself is not a link", "failed", true, "The last entry is still a link on the page of a guide."],
  ["The trail wraps on a phone", "pending"],
  ["The trail is announced as a navigation", "pending", false],
]);
await criteria("header", [["Five entries", "passed"], ["The current page is marked", "passed"]]);

// Two workers of Atlas on the mobile menu.
for (const name of ["menu-markup", "menu-tests"]) {
  const session = await ins("AgentSession", { companyUuid: company, agentUuid: atlas, name, status: "active", lastActiveAt: now, updatedAt: now });
  await ins("SessionTaskCheckin", { sessionUuid: session, taskUuid: T.menu }, null);
}
// An open question round on the WebP task.
const round = await ins("QuestionRound", { companyUuid: company, targetType: "task", targetUuid: T.webp, roundNumber: 1, status: "pending", createdByType: "agent", createdByUuid: scout, updatedAt: now, addressees: [{ type: "user", uuid: me.uuid }] });
await ins("Question", { roundUuid: round, questionId: "q1", text: "Which quality for AVIF?", category: "scope", options: [{ id: "a", label: "50" }, { id: "b", label: "65" }] });

// The story of the breadcrumbs task, for the activity list and the comments of the panel.
const act = (action, min, actor = { actorType: "agent", actorUuid: atlas }, value = null) =>
  ins("Activity", { companyUuid: company, projectUuid: web, targetType: "task", targetUuid: T.crumbs, action, createdAt: ago(min), ...actor, ...(value && { value }) });
const person = { actorType: "user", actorUuid: me.uuid };
await act("created", 2800);
await act("assigned", 900, person);
await act("status_changed", 880, undefined, { from: "assigned", to: "in_progress" });
await act("blocked", 700, undefined, { reason: "Waits for the list of sections." });
await act("unblocked", 500, person);
await act("branch_recorded", 400, undefined, { branch: "feat/breadcrumbs", repository: "acme-labs/website" });
await act("approval_requested", 300);
await act("approval_answered", 250, person);
await act("submitted", 200);
await act("rejected", 90, person);
const comment = (content, author, min) => ins("Comment", { companyUuid: company, targetType: "task", targetUuid: T.crumbs, content, createdAt: ago(min), updatedAt: ago(min), ...author });
const byAtlas = { authorType: "agent", authorUuid: atlas };
const byJuno = { authorType: "agent", authorUuid: reviewer };
const selfReview = await comment("Read my own change once more before the hand-over.\n\nVERDICT: PASS WITH NOTES", byAtlas, 190);
const otherReview = await comment("The trail is right on article pages. On the page of a guide the last entry is still a link.\n\nVERDICT: FAIL", byJuno, 150);
const verdict = (commentUuid, verdict, relation, by) => ins("ReviewVerdict", {
  commentUuid, companyUuid: company, targetType: "task", targetUuid: T.crumbs, verdict, startedByType: "agent", startedByUuid: by, requested: relation === "independent", authors: [{ type: "agent", uuid: atlas }], relation, createdAt: ago(150),
}, null);
await verdict(selfReview, "pass_with_notes", "self", atlas);
await verdict(otherReview, "fail", "independent", reviewer);

// ---------------------------------------------------------------- Help center: project graph
const help = await ins("Project", { companyUuid: company, name: "Help center", createdByUuid: me.uuid, updatedAt: now });
const hb = { companyUuid: company, projectUuid: help, updatedAt: now };
const G = {};
let order = 4000;
async function idea(key, title, status, elaborationStatus, extra = {}) {
  order -= 100;
  G[key] = await ins("Idea", { ...hb, title, content: `${title}.`, status, elaborationStatus, createdByUuid: me.uuid, createdAt: ago(order), assigneeType: "agent", assigneeUuid: atlas, ...extra });
  return G[key];
}
const proposal = (key, title, ideaKey, status, extra = {}) => ins("Proposal", {
  ...hb, title, inputType: "idea", inputUuids: [G[ideaKey]], status, createdByUuid: atlas, createdByType: "agent", createdAt: ago(order - 20),
  ...(status === "approved" && { reviewedByUuid: me.uuid, reviewedAt: ago(order - 40) }), ...extra,
}).then((uuid) => (G[key] = uuid));
const gtask = (key, title, proposalKey, status) => ins("Task", {
  ...hb, title, description: `${title}.`, status, priority: "medium", storyPoints: 2, proposalUuid: G[proposalKey], createdByUuid: atlas,
  ...(status !== "open" && { assigneeType: "agent", assigneeUuid: scout, assignedAt: ago(600), assignedByType: "user", assignedByUuid: me.uuid }),
  ...(status === "done" && { completedAt: ago(300) }),
}).then((uuid) => (G[key] = uuid));
const doc = (title, type, proposalKey) => ins("Document", { ...hb, title, type, content: `# ${title}`, createdByUuid: atlas, proposalUuid: G[proposalKey] });
const drafts = (tasks, documents) => ({
  taskDrafts: Array.from({ length: tasks }, (_, i) => ({ uuid: randomUUID(), title: `Draft task ${i + 1}`, description: "", storyPoints: 1, priority: "medium", dependsOnDraftUuids: [] })),
  documentDrafts: Array.from({ length: documents }, (_, i) => ({ uuid: randomUUID(), type: "prd", title: `Draft document ${i + 1}`, content: "" })),
});

await idea("search", "Searchable help articles", "elaborated", "resolved");
await proposal("searchPlan", "Searchable help articles", "search", "approved");
await doc("Help center: requirements", "prd", "searchPlan");
await doc("Search index design", "tech_design", "searchPlan");
await gtask("import", "Import the 40 existing articles", "searchPlan", "done");
await gtask("print", "Print view for articles", "searchPlan", "closed");
await gtask("index", "Build the search index", "searchPlan", "in_progress");
await gtask("box", "Search box with suggestions", "searchPlan", "assigned");
await gtask("track", "Track searches without a result", "searchPlan", "open");
const gdep = (taskKey, onKey) => ins("TaskDependency", { taskUuid: G[taskKey], dependsOnUuid: G[onKey] }, null);
await gdep("index", "import");
await gdep("box", "import");
await gdep("box", "index");
await gdep("track", "index");
await idea("languages", "Search in other languages", "open", null, { parentUuid: G.search });

await idea("contact", "Contact options on every page", "elaborated", "resolved");
await proposal("contactPlan", "Contact options on every page", "contact", "pending", drafts(3, 1));

await idea("videos", "Video walkthroughs", "elaborated", "resolved");
await proposal("videosOld", "Video walkthroughs, first plan", "videos", "closed");
await proposal("videosNew", "Video walkthroughs", "videos", "draft", drafts(4, 2));

await idea("status", "Status page link in the footer", "elaborated", "resolved");
await proposal("statusPlan", "Status page link in the footer", "status", "approved");
await doc("Link to the provider's status page", "adr", "statusPlan");
await gtask("statusLink", "Add the status link to the footer", "statusPlan", "to_verify");

await idea("faq", "Old FAQ moved to the help center", "elaborated", "resolved");
await proposal("faqPlan", "Old FAQ moved to the help center", "faq", "approved");
await gtask("faqMove", "Move the 12 FAQ entries", "faqPlan", "done");

await idea("forum", "Community forum", "elaborating", "pending_answers");

await c.query("COMMIT");
const seed = { company, me: me.uuid, atlas, scout, reviewer, web, webIdea, webPlan, T, help, G };
writeFileSync(DIR + "/seed.json", JSON.stringify(seed, null, 2));
console.log("seeded", { web, help });
await c.end();
