// One project with an idea for each state of the Sets section. Rows have the shape the services write.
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
    // `roles` is a Postgres array; every other object is a JSON column.
    cols.map((k) => (k !== "roles" && data[k] !== null && typeof data[k] === "object" && !(data[k] instanceof Date) ? JSON.stringify(data[k]) : data[k])),
  );
  return data[key];
};
const ago = (min) => new Date(Date.now() - min * 60000);
const now = new Date();
await c.query("BEGIN");
await c.query(`UPDATE "User" SET name = 'Dana Reyes' WHERE uuid = $1`, [me.uuid]);
const project = await ins("Project", { companyUuid: company, name: "Tasks app", createdByUuid: me.uuid, updatedAt: now });
const base = { companyUuid: company, projectUuid: project, updatedAt: now };
const agent = (name) => ins("Agent", { companyUuid: company, name, ownerUuid: me.uuid, roles: ["developer_agent"] });
const homer = await agent("Homer");
const lisa = await agent("Lisa");

/** An idea on its own feature branch with an approved proposal. `sets`: [title, reason, [[task title, status, assignee?]]]. */
async function idea(title, slug, sets, minutes = 600) {
  const uuid = randomUUID();
  const branch = `idea/${uuid.slice(0, 8)}-${slug}`;
  await ins("Idea", {
    ...base, uuid, title, content: `${title}.`, status: "elaborated", elaborationStatus: "resolved", createdByUuid: me.uuid, createdAt: ago(minutes),
    assigneeType: "user", assigneeUuid: me.uuid, useFeatureBranch: true, useFeatureBranchSetByType: "user", featureBranchAtStart: true, featureBranchNameFixed: true,
  });
  const proposal = await ins("Proposal", {
    ...base, title: `Plan: ${title}`, inputType: "idea", inputUuids: [uuid], status: "approved", createdByUuid: homer, createdByType: "agent", reviewedByUuid: me.uuid, reviewedAt: ago(minutes - 30),
  });
  const setUuids = [];
  const tasks = {};
  for (const [index, [setTitle, reason, list]] of sets.entries()) {
    const set = sets.length > 1 || setTitle ? await ins("TaskSet", { companyUuid: company, proposalUuid: proposal, position: index + 1, title: setTitle, reason, updatedAt: now }) : null;
    setUuids.push(set);
    for (const [taskTitle, status, assignee] of list) {
      const started = status !== "open";
      tasks[taskTitle] = await ins("Task", {
        ...base, title: taskTitle, description: `${taskTitle}.`, status, priority: "high", storyPoints: 5, proposalUuid: proposal, taskSetUuid: set, createdByUuid: homer,
        ...(started && { assigneeType: "agent", assigneeUuid: assignee ?? homer, assignedAt: ago(60), assignedByType: "user", assignedByUuid: me.uuid }),
        ...(status === "done" && { completedAt: ago(200) }),
      });
    }
  }
  return { uuid, branch, proposal, sets: setUuids, tasks };
}
/** A record of the idea, with the status an agent reported, linked to tasks. */
async function record(of, repo, { branch = of.branch, number = null, status = null, minutes = 180, tasks = [] } = {}) {
  const existing = await one(`SELECT uuid FROM "IdeaRepository" WHERE "ideaUuid" = $1 AND "repoKey" = $2`, [of.uuid, repo.toLowerCase()]);
  const repository = existing?.uuid ?? await ins("IdeaRepository", {
    companyUuid: company, ideaUuid: of.uuid, hostId: "github", repo, repoKey: repo.toLowerCase(), url: `https://github.com/${repo}`, proposalUuid: of.proposal, addedByType: "agent", addedByUuid: homer,
  });
  const uuid = await ins("IdeaBranch", {
    companyUuid: company, repositoryUuid: repository, branch, updatedAt: now, createdAt: ago(minutes + 5),
    ...(number && { prNumber: number, prUrl: `https://github.com/${repo}/pull/${number}`, reportedStatus: status, reportedByType: "agent", reportedByUuid: homer, reportedAt: ago(minutes) }),
  });
  for (const title of tasks) await ins("IdeaBranchTask", { branchUuid: uuid, taskUuid: of.tasks[title] }, null);
  return uuid;
}
const KIT = "acme-labs/csv-kit";
const APP = "acme-labs/tasks-app";
const R2 = "Needs csv-kit 2.0 from the package registry. Merging the first PR publishes it.";
const R3 = "Needs the export endpoint in production. Merging the second PR deploys it.";
const three = (first, second = "open", third = "open") => [
  ["CSV library", null, [["Quote fields that contain commas", "done"], ["Add a byte order mark for Excel", "done"], ["Raise csv-kit to version 2.0", first]]],
  ["Export in the app", R2, [["Export endpoint", second === "open" ? "assigned" : second, lisa], ["CSV export service", second], ["Export dialog", second], ["Limit the size of an export", second]]],
  ["Scheduled exports", R3, [["Schedule an export", third], ["Send the export by email", third]]],
];
const SET1 = ["Quote fields that contain commas", "Add a byte order mark for Excel", "Raise csv-kit to version 2.0"];

// A: set 2 and set 3 wait for a task and an open PR.
const waiting = await idea("Bulk export of tasks to CSV", "bulk-export-of-tasks-to-csv", three("in_progress"));
await record(waiting, KIT, { number: 14, status: "open", tasks: SET1 });
await ins("TaskDependency", { taskUuid: waiting.tasks["Export dialog"], dependsOnUuid: waiting.tasks["Export endpoint"] }, null);
// B: the first set is finished and merged, so the second can start.
const canStart = await idea("Import tasks from CSV", "import-tasks-from-csv", three("done"), 500);
await record(canStart, KIT, { number: 15, status: "merged", minutes: 25, tasks: SET1 });
// C: a person let the second set start.
const allowed = await idea("Archive finished projects", "archive-finished-projects", three("in_progress"), 400);
await record(allowed, KIT, { number: 16, status: "open", tasks: SET1 });
await c.query(`UPDATE "TaskSet" SET "allowedByUuid" = $1, "allowedReason" = $2, "allowedAt" = $3 WHERE uuid = $4`,
  [me.uuid, "csv-kit 2.0 is already published. Only the changelog is left in the first PR.", ago(95), allowed.sets[1]]);
// D: every set is finished and merged.
const finished = await idea("Dark theme for the reports", "dark-theme-for-the-reports", three("done", "done", "done"), 300);
await record(finished, KIT, { number: 17, status: "merged", minutes: 900, tasks: SET1 });
// E: the PR of the first set was closed without merging.
const closedPr = await idea("Webhooks for task changes", "webhooks-for-task-changes", three("done"), 200);
await record(closedPr, KIT, { number: 21, status: "closed", minutes: 12, tasks: SET1 });
// F: a branch without a PR and a second repository.
const branchOnly = await idea("Search in comments", "search-in-comments", three("done"), 150);
await record(branchOnly, KIT, { number: 22, status: "approved", minutes: 40, tasks: SET1 });
await record(branchOnly, APP, { tasks: ["Quote fields that contain commas"] });
// G: an idea without sets.
const noSets = await idea("Sort the task list by due date", "sort-the-task-list-by-due-date", [], 100);
const plain = await ins("Proposal", { ...base, title: "Plan: sort", inputType: "idea", inputUuids: [noSets.uuid], status: "approved", createdByUuid: homer, createdByType: "agent" });
await ins("Task", { ...base, title: "Sort by due date", status: "in_progress", priority: "medium", proposalUuid: plain, createdByUuid: homer, assigneeType: "agent", assigneeUuid: homer, assignedAt: ago(30) });

// The two notifications a person gets about sets. They show the type and the idea's title only.
const note = (action, of, title, message, min) => ins("Notification", {
  companyUuid: company, projectUuid: project, projectName: "Tasks app", recipientType: "user", recipientUuid: me.uuid,
  entityType: "idea", entityUuid: of.uuid, entityTitle: title, action, message, actorType: "system", actorUuid: "system", actorName: "Chorus", createdAt: ago(min), updatedAt: ago(min),
});
await note("task_set_can_start", canStart, "Import tasks from CSV", `Set 2 "Export in the app" can start.`, 25);
await note("task_set_pr_closed", closedPr, "Webhooks for task changes", `https://github.com/${KIT}/pull/21 was closed without merging, so set 2 "Export in the app" keeps waiting.`, 12);
await c.query("COMMIT");
const seed = { company, me: me.uuid, project, homer, lisa, waiting, canStart, allowed, finished, closedPr, branchOnly, noSets };
writeFileSync(DIR + "/seed.json", JSON.stringify(seed, null, 2));
console.log(Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, typeof v === "string" ? v : v.uuid])));
await c.end();
