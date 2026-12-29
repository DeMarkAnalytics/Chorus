// The whole way of a proposal with sets on a local server: agents over MCP with their API keys, a person in the browser,
// two local git repositories, and the fake Git host of fake-github.mjs. Usage: node flow.mjs <step> [<step>...]
// Steps, in order: setup plan approve refused set1 closed replace start2 allow afterAllow request answer plain nobranch,
// then, on a server started without the Git host token: nohost
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import {
  BASE, OUT, WORK, asPerson, bare, block, clone, db, git, heading, hostState, mcp, note, ok, pw, refused, remember, run, setHost, until,
} from "./lib.mjs";

const KIT = "acme-labs/csv-kit";
const APP = "acme-labs/tasks-app";
const link = (repo) => `https://github.com/${repo}`;
const PR = (repo, number) => `${link(repo)}/pull/${number}`;
const TITLE = "Bulk export of tasks to CSV";
const T = {
  quote: "Quote fields that contain commas", version: "Raise csv-kit to version 2.0", permission: "Add the export permission",
  endpoint: "Export endpoint", dialog: "Export dialog", schedule: "Schedule an export", email: "Send the export by email",
};
const R2 = "Needs csv-kit 2.0 from the package registry. Merging the first PR publishes it.";
const R3 = "Needs the export endpoint in production. Merging the second PR deploys it.";
const R4 = "Needs the scheduler in production. Merging the third PR deploys it.";

// ----- Small helpers
const one = async (c, sql, params) => (await c.query(sql, params)).rows[0];
async function ins(c, table, row, key = "uuid") {
  const data = key ? { [key]: randomUUID(), ...row } : row;
  const cols = Object.keys(data);
  await c.query(
    `INSERT INTO "${table}" (${cols.map((k) => `"${k}"`).join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
    cols.map((k) => (k !== "roles" && k !== "permissions" && data[k] !== null && typeof data[k] === "object" && !(data[k] instanceof Date) ? JSON.stringify(data[k]) : data[k])),
  );
  return data[key];
}
const lisa = () => run.keys.lisa;
const homer = () => run.keys.homer;
const marge = () => run.keys.marge;
const task = (title) => run.tasks[title];
const ideaUrl = (idea = run.idea, tab = "overview") => `${BASE}/projects/${run.project}/dashboard?panel=${idea}&tab=${tab}`;

/** Why Homer can't start a task, in the words of the refusal. */
async function whyNot(title) {
  const refusal = await refused(homer(), "chorus_update_task", { taskUuid: task(title), status: "in_progress" });
  if (typeof refusal === "string") return refusal;
  const { code, message, set, tasks, pullRequests } = refusal.error;
  return {
    code, message, set: `${set.position} "${set.title}"`, tasks: tasks.map((t) => `${t.title} (${t.status})`),
    pullRequests: pullRequests.map((p) => `${p.repository}#${p.number} ${p.status}`),
  };
}
const delivery = async (title) => (await ok(homer(), "chorus_get_task", { taskUuid: task(title) })).delivery;
const unblocked = async () => (await ok(homer(), "chorus_get_unblocked_tasks", { projectUuid: run.project })).tasks.map((t) => t.title);
const sets = async () => (await asPerson(`/api/ideas/${run.idea}/task-sets`)).sets;
const setLine = (set) => `Set ${set.position} "${set.title}": ${set.state}, ${set.taskCount.finished} of ${set.taskCount.total} tasks done`
  + (set.waitingFor.tasks.length + set.waitingFor.pullRequests.length
    ? `; waits for ${[...set.waitingFor.tasks.map((t) => `task "${t.title}" (${t.status})`), ...set.waitingFor.pullRequests.map((p) => `${p.repository}#${p.pullRequest?.number ?? "no PR"} ${p.status.status} (from ${p.status.source}${p.closed ? ", closed without merging" : ""})`)].join(", ")}`
    : "")
  + (set.allowed ? `; let through by ${set.allowed.by.name}: "${set.allowed.reason}"` : "");
const showSets = async (label = "The sets, as the idea's page gets them") => block(label, (await sets()).map(setLine).join("\n"));
/** What Chorus told Lisa, the idea's owner, about the sets: her notifications from Chorus, oldest first. */
async function toldLisa(idea = run.idea) {
  const c = await db();
  try {
    const { rows } = await c.query(
      `SELECT action, message FROM "Notification" WHERE "recipientUuid" = $1 AND "actorType" = 'system' AND "entityUuid" = $2 ORDER BY id`, [run.agents.lisa, idea]);
    return rows.map(({ action, message }) => `[${action}] ${message}`);
  } finally { await c.end(); }
}
const showTold = async () => block("What Chorus told the idea's owner so far", (await toldLisa()).join("\n\n") || "(nothing)");

/** Homer commits a file on a branch of his clone and pushes it. */
function commit(repo, branch, file, text, message) {
  const dir = clone(repo);
  git(dir, "fetch", "--quiet", "origin");
  const exists = git(dir, "branch", "--list", branch) !== "";
  if (exists) git(dir, "switch", "--quiet", branch);
  else git(dir, "switch", "--quiet", "-c", branch, "origin/main");
  writeFileSync(`${dir}/${file}`, text);
  git(dir, "add", file);
  git(dir, "commit", "--quiet", "-m", message);
  git(dir, "push", "--quiet", "-u", "origin", branch);
  return git(dir, "rev-parse", "HEAD");
}
/** The host merges a pull request: one squashed commit on main, as GitHub's "Squash and merge" makes it. */
function squashMerge(repo, branch, number, title) {
  const dir = `${WORK}/git/maintainer/${repo}`;
  git(dir, "fetch", "--quiet", "origin");
  git(dir, "switch", "--quiet", "main");
  git(dir, "reset", "--quiet", "--hard", "origin/main");
  git(dir, "merge", "--quiet", "--squash", `origin/${branch}`);
  git(dir, "commit", "--quiet", "-m", `${title} (#${number})`);
  git(dir, "push", "--quiet", "origin", "main");
  setHost(repo, number, { state: "MERGED", mergedAt: new Date().toISOString() });
}
/** Homer delivers a task he has started, and Marge, an admin agent, checks its criterion and verifies it. */
async function finish(title) {
  const taskUuid = task(title);
  await ok(homer(), "chorus_submit_for_verify", { taskUuid, summary: "Done as planned" });
  const { acceptanceCriteriaItems } = await ok(marge(), "chorus_get_task", { taskUuid });
  await ok(marge(), "chorus_mark_acceptance_criteria", { taskUuid, criteria: acceptanceCriteriaItems.map(({ uuid }) => ({ uuid, status: "passed" })) });
  await ok(marge(), "chorus_admin_verify_task", { taskUuid });
}
const start = (title) => ok(homer(), "chorus_update_task", { taskUuid: task(title), status: "in_progress" });
const record = (title, repo, branch, number, status = "open") =>
  ok(homer(), "chorus_record_branch", { taskUuid: task(title), repository: link(repo), branch, ...(number && { pullRequestUrl: PR(repo, number) }), status });

// ----- The browser
let browser;
async function open(viewport = { width: 1440, height: 2000 }) {
  browser ??= await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
  const ctx = await browser.newContext({ viewport, storageState: `${WORK}/state.json`, deviceScaleFactor: 2 });
  await ctx.addInitScript(() => {
    localStorage.setItem("chorus-locale", "en");
    if (!localStorage.getItem("chorus-theme")) localStorage.setItem("chorus-theme", "light");
  });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) console.log("  console error:", m.text().slice(0, 300)); });
  page.on("pageerror", (e) => console.log("  page error:", String(e).slice(0, 300)));
  return { ctx, page };
}
async function openIdea(page, idea = run.idea) {
  await page.goto(ideaUrl(idea), { waitUntil: "domcontentloaded" });
  const section = page.getByTestId("task-sets-section");
  await section.waitFor({ timeout: 120000 });
  await section.getByText("Set 1").first().waitFor();
  await page.mouse.move(0, 0);
  return section;
}
/** A picture of the Sets section, and its text for the transcript. */
async function shoot(page, target, name, label) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(600);
  await target.screenshot({ path: `${OUT}/${name}.png` });
  note(`Picture: \`${name}.png\`${label ? ` — ${label}` : ""}`);
}
const textOf = async (locator) => (await locator.innerText()).replace(/\n+/g, " | ");

/**
 * A small plan for the checks beside the main run: an idea that Lisa owns, a proposal with two repositories and two tasks,
 * the second depending on the first, approved by the person. With `sets`, each task is a set of its own.
 */
async function small(kind, title, { ownBranch = true, sets: withSets = true } = {}) {
  const c = await db();
  const idea = randomUUID();
  const now = new Date();
  await ins(c, "Idea", {
    uuid: idea, companyUuid: run.company, projectUuid: run.project, title, content: `${title}.`, status: "elaborated", elaborationStatus: "resolved",
    createdByUuid: run.me, updatedAt: now, assigneeType: "agent", assigneeUuid: run.agents.lisa, assignedAt: now, assignedByUuid: run.me,
    useFeatureBranch: ownBranch, useFeatureBranchSetByType: "user", includesUi: false, includesUiSetByType: "user",
  });
  await c.end();
  const first = `${title}: library part`;
  const second = `${title}: app part`;
  const { uuid: proposal } = await ok(lisa(), "chorus_pm_create_proposal", {
    projectUuid: run.project, title: `Plan: ${title.toLowerCase()}`, description: "The library part first, then the app part.", inputType: "idea", inputUuids: [idea],
    repositories: [link(KIT), link(APP)],
  });
  await ok(lisa(), "chorus_pm_add_document_draft", {
    proposalUuid: proposal, type: "tech_design", title: `Tech design: ${title.toLowerCase()}`,
    content: "The app part uses the library part. The library is published when its pull request is merged, and the app can only use it after that.",
  });
  const drafts = [];
  for (const name of [first, second]) {
    const { draftUuid } = await ok(lisa(), "chorus_pm_add_task_draft", {
      proposalUuid: proposal, title: name, description: `${name}.`, kind: "implementation", priority: "medium", storyPoints: 2,
      acceptanceCriteriaItems: [{ description: "It works as the tech design says" }], dependsOnDraftUuids: drafts.slice(-1),
    });
    drafts.push(draftUuid);
  }
  if (withSets) {
    await ok(lisa(), "chorus_pm_set_task_sets", { proposalUuid: proposal, sets: [
      { title: "Library", taskDraftUuids: [drafts[0]] }, { title: "App", reason: "Needs the published library.", taskDraftUuids: [drafts[1]] },
    ] });
  }
  const { issues } = await ok(lisa(), "chorus_pm_validate_proposal", { proposalUuid: proposal });
  await ok(lisa(), "chorus_pm_submit_proposal", { proposalUuid: proposal });
  await asPerson(`/api/proposals/${proposal}/approve`, { method: "POST", body: {} });
  const c2 = await db();
  const { rows } = await c2.query(`SELECT uuid, title FROM "Task" WHERE "proposalUuid" = $1`, [proposal]);
  await c2.end();
  remember({ tasks: { ...run.tasks, ...Object.fromEntries(rows.map(({ uuid, title: name }) => [name, uuid])) } });
  for (const { uuid } of rows) await ok(lisa(), "chorus_pm_assign_task", { taskUuid: uuid, agentUuid: run.agents.homer });
  const { featureBranchName } = await ok(lisa(), "chorus_get_idea", { ideaUuid: idea });
  const branch = featureBranchName?.name ?? null;
  const number = { plain: 41, nobranch: 51, nohost: 61 }[kind];
  return {
    idea, proposal, first, second, branch, number, task, delivery, whyNot, start,
    issues: issues.filter(({ level }) => level !== "info").map(({ id, level, message }) => `${id} (${level}): ${message}`),
    /** Homer builds the first task, opens a pull request for it (two with `both`: one in each repository), and it is verified. */
    async buildFirst(on = branch, both = false) {
      await start(first);
      const head = commit(KIT, on, `${kind}.js`, `export const ${kind} = true;\n`, first);
      setHost(KIT, number, { state: "OPEN", branch: on, sha: head });
      await record(first, KIT, on, number);
      if (both) {
        const appHead = commit(APP, on, `${kind}.js`, `export const ${kind} = true;\n`, first);
        setHost(APP, number + 1, { state: "OPEN", branch: on, sha: appHead });
        await record(first, APP, on, number + 1);
      }
      await finish(first);
    },
  };
}

// ===== The steps =====
const steps = {
  /** Agents with API keys, a project, an idea on its own branch that Lisa owns, and the two repositories. */
  async setup() {
    const c = await db();
    const me = await one(c, `SELECT uuid, "companyUuid" FROM "User" WHERE email = 'dev@chorus.local'`);
    const company = me.companyUuid;
    const now = new Date();
    await c.query("BEGIN");
    await c.query(`UPDATE "User" SET name = 'Dana Reyes' WHERE uuid = $1`, [me.uuid]);
    const project = await ins(c, "Project", { companyUuid: company, name: "Tasks app", createdByUuid: me.uuid, updatedAt: now });
    const agents = {};
    const keys = {};
    for (const [name, role] of [["Lisa", "pm_agent"], ["Homer", "developer_agent"], ["Marge", "admin_agent"]]) {
      const id = name.toLowerCase();
      agents[id] = await ins(c, "Agent", { companyUuid: company, name, ownerUuid: me.uuid, roles: [role] });
      const random = randomBytes(32).toString("base64url");
      keys[id] = `cho_${random}`;
      await ins(c, "ApiKey", {
        companyUuid: company, agentUuid: agents[id], keyHash: createHash("sha256").update(keys[id]).digest("hex"), keyPrefix: `cho_${random.slice(0, 4)}...${random.slice(-4)}`, name: "test run",
      });
    }
    const idea = randomUUID();
    await ins(c, "Idea", {
      uuid: idea, companyUuid: company, projectUuid: project, title: TITLE, content: "People export their task lists and open them in a spreadsheet.", status: "elaborated",
      elaborationStatus: "resolved", createdByUuid: me.uuid, updatedAt: now, assigneeType: "agent", assigneeUuid: agents.lisa, assignedAt: now, assignedByUuid: me.uuid,
      useFeatureBranch: true, useFeatureBranchSetByType: "user", includesUi: false, includesUiSetByType: "user",
    });
    await c.query("COMMIT");
    await c.end();

    // The repositories: a bare one that stands for the host, a clone for Homer, and one for whoever merges on the host.
    rmSync(`${WORK}/git`, { recursive: true, force: true });
    mkdirSync(`${WORK}/git`, { recursive: true });
    writeFileSync(`${WORK}/git/gitconfig`, "[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n");
    for (const repo of [KIT, APP]) {
      mkdirSync(bare(repo), { recursive: true });
      git(bare(repo), "init", "--quiet", "--bare");
      for (const dir of [clone(repo), `${WORK}/git/maintainer/${repo}`]) {
        mkdirSync(dir, { recursive: true });
        git(dir, "clone", "--quiet", bare(repo), ".");
      }
      writeFileSync(`${clone(repo)}/README.md`, `# ${repo.split("/")[1]}\n`);
      git(clone(repo), "add", "README.md");
      git(clone(repo), "commit", "--quiet", "-m", "Initial commit");
      git(clone(repo), "push", "--quiet", "-u", "origin", "main");
    }
    writeFileSync(`${WORK}/github.json`, "{}");
    writeFileSync(`${OUT}/transcript.md`, "# Sets from the proposal to the second pull request: transcript of the local run\n");
    remember({ company, me: me.uuid, project, agents, keys, idea, tasks: {} });
    console.log("company", company, "project", project, "idea", idea);
  },

  /** Lisa writes the proposal: two repositories, seven tasks, three sets. */
  async plan() {
    heading("1. The proposal");
    const { uuid: proposal } = await ok(lisa(), "chorus_pm_create_proposal", {
      projectUuid: run.project, title: `Plan: ${TITLE.toLowerCase()}`, description: "The CSV library first, then the export in the app, then scheduled exports.",
      inputType: "idea", inputUuids: [run.idea], repositories: [link(KIT), link(APP)],
    });
    await ok(lisa(), "chorus_pm_add_document_draft", {
      proposalUuid: proposal, type: "tech_design", title: "Tech design: bulk export",
      content: "The app exports task lists as CSV. csv-kit 2.0 quotes fields correctly; the app can only use it once it is published, which the merge of the first pull request does. Scheduled exports call the export endpoint in production.",
    });
    const drafts = {};
    const add = async (key, dependsOn = []) => {
      const { draftUuid } = await ok(lisa(), "chorus_pm_add_task_draft", {
        proposalUuid: proposal, title: T[key], description: `${T[key]}.`, kind: "implementation", priority: "medium", storyPoints: 2,
        acceptanceCriteriaItems: [{ description: "It works as the tech design says" }], dependsOnDraftUuids: dependsOn.map((other) => drafts[other]),
      });
      drafts[key] = draftUuid;
    };
    await add("quote"); await add("version", ["quote"]); await add("permission");
    await add("endpoint", ["version", "permission"]); await add("dialog", ["endpoint"]);
    await add("schedule", ["endpoint"]); await add("email", ["schedule"]);
    const { taskSetDrafts } = await ok(lisa(), "chorus_pm_set_task_sets", { proposalUuid: proposal, sets: [
      { title: "CSV library", taskDraftUuids: [drafts.quote, drafts.version, drafts.permission] },
      { title: "Export in the app", reason: R2, taskDraftUuids: [drafts.endpoint, drafts.dialog] },
      { title: "Scheduled exports", reason: R3, taskDraftUuids: [drafts.schedule, drafts.email] },
    ] });
    block("chorus_pm_set_task_sets answers", taskSetDrafts.map(({ title, reason, taskDraftUuids }, index) => `Set ${index + 1} "${title}": ${taskDraftUuids.length} tasks${reason ? `. Reason: ${reason}` : ""}`).join("\n"));
    const { valid, issues } = await ok(lisa(), "chorus_pm_validate_proposal", { proposalUuid: proposal });
    block("chorus_pm_validate_proposal answers", { valid, errorsAndWarnings: issues.filter(({ level }) => level !== "info").map(({ id, message }) => `${id}: ${message}`) });
    await ok(lisa(), "chorus_pm_submit_proposal", { proposalUuid: proposal });
    remember({ proposal });
  },

  /** Dana reads the split on the proposal's page and approves it. */
  async approve() {
    const { ctx, page } = await open();
    await page.goto(`${BASE}/projects/${run.project}/proposals/${run.proposal}`, { waitUntil: "domcontentloaded" });
    await page.getByText("Set 2").first().waitFor({ timeout: 120000 });
    await page.waitForTimeout(1500);
    await shoot(page, page.locator("main").first(), "01-proposal-with-sets", "the proposal's page groups the tasks by set and shows each reason, before a person approves");
    await page.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Approve", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await page.waitForTimeout(1200);
    await shoot(page, dialog, "01b-approve-dialog", "the dialog a person approves in says what the approval creates");
    note(`The dialog: ${await textOf(dialog)}`);
    await dialog.getByRole("button", { name: "Approve", exact: true }).click();
    await until("the proposal is approved", async () => (await asPerson(`/api/proposals/${run.proposal}`)).status === "approved");
    await ctx.close();
    const { taskSets } = await ok(lisa(), "chorus_get_proposal", { proposalUuid: run.proposal });
    block("After the approval, chorus_get_proposal lists the sets", taskSets.map(({ position, title, status, taskUuids }) => `Set ${position} "${title}": ${status}, ${taskUuids.length} tasks`).join("\n"));
    const c = await db();
    const { rows } = await c.query(`SELECT uuid, title FROM "Task" WHERE "proposalUuid" = $1`, [run.proposal]);
    const repos = await c.query(`SELECT repo, "hostId" FROM "IdeaRepository" WHERE "ideaUuid" = $1 ORDER BY "createdAt"`, [run.idea]);
    await c.end();
    remember({ tasks: Object.fromEntries(rows.map(({ uuid, title }) => [title, uuid])) });
    block("The idea's repositories, copied from the proposal", repos.rows.map(({ repo, hostId }) => `${repo} (${hostId})`).join("\n"));
    for (const { uuid } of rows) await ok(lisa(), "chorus_pm_assign_task", { taskUuid: uuid, agentUuid: run.agents.homer });
    const { featureBranchName } = await ok(lisa(), "chorus_get_idea", { ideaUuid: run.idea });
    remember({ branch: featureBranchName.name });
    note(`The idea's branch: \`${run.branch}\``);
  },

  /** Set 2 is refused while set 1 is open. */
  async refused() {
    heading("2. Set 2 is refused");
    block("chorus_get_unblocked_tasks, for Homer", (await unblocked()).join("\n"));
    block(`Homer tries to start "${T.endpoint}" (set 2)`, await whyNot(T.endpoint));
    block(`Where "${T.endpoint}" will go, from chorus_get_task`, await delivery(T.endpoint));
    await showSets();
  },

  /** Set 1 is built on the idea's branch in both repositories, and its tasks are verified. */
  async set1() {
    heading("3. Set 1 is built: one pull request in each repository");
    await start(T.quote);
    block(`Where "${T.quote}" goes`, await delivery(T.quote));
    const kitHead = commit(KIT, run.branch, "quote.js", "export const quote = (field) => `\"${field}\"`;\n", "Quote fields that contain commas");
    setHost(KIT, 14, { state: "OPEN", branch: run.branch, sha: kitHead });
    await record(T.quote, KIT, run.branch, 14);
    await finish(T.quote);
    await start(T.version);
    const kitHead2 = commit(KIT, run.branch, "package.json", '{ "name": "csv-kit", "version": "2.0.0" }\n', "Raise csv-kit to version 2.0");
    setHost(KIT, 14, { sha: kitHead2 });
    await record(T.version, KIT, run.branch);
    await finish(T.version);
    await start(T.permission);
    const appHead = commit(APP, run.branch, "permissions.js", "export const EXPORT = 'tasks:export';\n", "Add the export permission");
    setHost(APP, 31, { state: "OPEN", branch: run.branch, sha: appHead });
    await record(T.permission, APP, run.branch, 31);
    await finish(T.permission);
    block("The host has", hostState());
    await showSets("Every task of set 1 is done, both pull requests are open");
    block(`Homer tries to start "${T.endpoint}" again`, await whyNot(T.endpoint));
    block("chorus_get_unblocked_tasks, for Homer", (await unblocked()).join("\n") || "(none)");
    await showTold();
  },

  /** Only one pull request merges, and the other is closed without merging. */
  async closed() {
    heading("4. One pull request merges, the other is closed without merging");
    squashMerge(KIT, run.branch, 14, TITLE);
    setHost(APP, 31, { state: "CLOSED" });
    block("The host now has", hostState());
    // Nobody tells Chorus. Its timer reads the host every three minutes, and the section on the open page updates by itself.
    const { ctx, page } = await open();
    const section = await openIdea(page);
    await section.getByText("Closed without merging").first().waitFor({ timeout: 240000 });
    note(`The Sets section, without a reload: ${await textOf(section)}`);
    await shoot(page, section, "02-closed-pr", "set 2 keeps waiting for the pull request that was closed without merging; the merged one is no longer listed");
    await page.goto(ideaUrl(run.idea, "activity"), { waitUntil: "domcontentloaded" });
    const comment = page.getByText("was closed without merging").first();
    await comment.waitFor({ timeout: 120000 });
    await page.screenshot({ path: `${OUT}/02b-closed-pr-comment.png`, clip: { x: 740, y: 0, width: 700, height: 440 } });
    note("Picture: `02b-closed-pr-comment.png` — the same text as a comment from Chorus on the idea");
    await ctx.close();
    await showSets();
    block(`Homer tries to start "${T.endpoint}"`, await whyNot(T.endpoint));
    await showTold();
  },

  /** Homer opens a pull request that replaces the closed one. It takes the closed one's place, and its merge opens set 2. */
  async replace() {
    heading("5. A pull request replaces the closed one");
    const head = commit(APP, run.branch, "permissions.js", "export const EXPORT = 'tasks:export';\nexport const EXPORT_ALL = 'tasks:export-all';\n", "Add the permission to export every project");
    setHost(APP, 32, { state: "OPEN", branch: run.branch, sha: head });
    await record(T.permission, APP, run.branch, 32);
    const { ctx, page } = await open();
    let section = await openIdea(page);
    await section.getByText("#32").first().waitFor({ timeout: 120000 });
    note(`The Sets section: ${await textOf(section)}`);
    await shoot(page, section, "03-replacement-open", "set 2 now waits for the replacement, #32, and no longer for the closed #31");
    await showSets("With the replacement open");
    block(`Homer tries to start "${T.endpoint}"`, await whyNot(T.endpoint));

    squashMerge(APP, run.branch, 32, TITLE);
    await section.locator(":scope > ol > li").nth(1).getByText("Can start").waitFor({ timeout: 240000 });
    note(`The Sets section after the merge, without a reload: ${await textOf(section)}`);
    await shoot(page, section, "03b-replacement-merged", "the replacement is merged and set 2 can start");
    await shoot(page, page.locator(`section[aria-label="${KIT}"]`).locator(".."), "03c-branches", "Branches and PRs lists all three pull requests with what the host says");
    await ctx.close();
    await showSets();
    await showTold();
    block("What the fake host was asked", (await import("node:fs")).readFileSync(`${WORK}/github.log`, "utf8").trim().split("\n").slice(-12).join("\n"));
  },

  /** A task of set 2 starts on the new branch, from the updated main branch. */
  async start2() {
    heading("6. A task of set 2 starts on the new branch");
    block("chorus_get_unblocked_tasks, for Homer", (await unblocked()).join("\n"));
    const where = await delivery(T.endpoint);
    block(`Where "${T.endpoint}" goes`, where);
    block("chorus_update_task answers", await start(T.endpoint));
    const head = commit(APP, where.branch, "export.js", "export const exportTasks = () => 'id,title\\n';\n", "Export endpoint");
    setHost(APP, 33, { state: "OPEN", branch: where.branch, sha: head });
    await record(T.endpoint, APP, where.branch, 33);
    const dir = clone(APP);
    block(`git log --oneline --graph ${where.branch}, in ${APP}`, git(dir, "log", "--oneline", "--graph", "--decorate=short", where.branch));
    block("The new branch starts from the updated main branch", {
      mainOnTheHost: git(dir, "rev-parse", "--short", "origin/main"),
      whereTheBranchLeftMain: git(dir, "merge-base", where.branch, "origin/main").slice(0, 7),
      commitsOfTheOldIdeaBranchInIt: git(dir, "rev-list", "--count", `origin/main..${where.branch}`) + " (its own commit only)",
    });
    await showSets();
    await showTold();
  },

  /** Dana lets set 3 start while set 2 is still open, and says why. */
  async allow() {
    heading("7. A person lets a waiting set start");
    block(`Homer tries to start "${T.schedule}" (set 3)`, await whyNot(T.schedule));
    const { ctx, page } = await open();
    let section = await openIdea(page);
    const third = section.locator(":scope > ol > li").nth(2);
    await third.getByRole("button", { name: "Let this set start" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await dialog.getByRole("textbox").fill("The export endpoint is already deployed from a hotfix. Scheduled exports can be built against it now.");
    await shoot(page, dialog, "04-let-set-start-dialog", "the dialog says what the set waits for and asks for a reason");
    await dialog.getByRole("button", { name: /Let (it|this set) start|Let start|Confirm/ }).last().click();
    await dialog.waitFor({ state: "hidden", timeout: 60000 });
    await third.getByText("Dana Reyes").first().waitFor({ timeout: 60000 });
    note(`Set 3 on the page: ${await textOf(third)}`);
    await shoot(page, section, "04b-set-let-through", "set 3 can start and shows who allowed it, when and why");
    await ctx.close();
    await showSets();
  },

  /** The set no longer holds its tasks back. A task's own dependency still does, until that task is done. */
  async afterAllow() {
    block(`Homer tries to start "${T.schedule}": the set no longer refuses it, its own dependency on "${T.endpoint}" still does`, await whyNot(T.schedule));
    await finish(T.endpoint);
    block(`"${T.endpoint}" is done and verified. Homer starts "${T.schedule}"`, await start(T.schedule));
    block(`Where "${T.schedule}" goes`, await delivery(T.schedule));
    await showSets();
    await showTold();
    block("An agent can't do the same, whatever its permissions (Marge is an admin agent)", await (async () => {
      const res = await fetch(`${BASE}/api/task-sets/${(await sets())[1].uuid}/allow`, {
        method: "POST", headers: { Authorization: `Bearer ${marge()}`, "Content-Type": "application/json" }, body: JSON.stringify({ reason: "I want to" }),
      });
      return `HTTP ${res.status} ${JSON.stringify((await res.json()).error)}`;
    })());
  },

  /** Lisa asks for a fourth set, and Dana approves it in the Pending list. */
  async request() {
    heading("8. A new set, approved in the Pending list");
    const asked = await ok(lisa(), "chorus_pm_request_task_set", { proposalUuid: run.proposal, title: "Email delivery", reason: R4, taskUuids: [task(T.email)] });
    block("chorus_pm_request_task_set answers", {
      taskSet: { title: asked.taskSet.title, reason: asked.taskSet.reason, status: asked.taskSet.status },
      request: { question: asked.request.question, answers: asked.request.options.map(({ id }) => id), status: asked.request.status, askedBy: asked.request.createdByName },
      existing: asked.existing,
    });
    const before = (await ok(lisa(), "chorus_get_proposal", { proposalUuid: run.proposal })).taskSets;
    block("chorus_get_proposal before the answer", before.map(({ position, title, status, taskUuids }) => `${position ? `Set ${position}` : "Requested"} "${title}": ${status}, ${taskUuids.length} tasks`).join("\n"));
    const { ctx, page } = await open({ width: 1440, height: 1100 });
    await page.goto(`${BASE}/pending`, { waitUntil: "domcontentloaded" });
    const row = page.getByText("Email delivery").first();
    await row.waitFor({ timeout: 120000 });
    await page.waitForTimeout(1200);
    await shoot(page, page.locator("main").first(), "05-pending-request", "the request for the new set in the Pending list");
    remember({ pendingText: await textOf(page.locator("main").first()) });
    note(`The Pending list: ${run.pendingText.slice(0, 900)}`);
    await ctx.close();
  },

  /** Dana answers the request (run after looking at the picture of the Pending list). */
  async answer() {
    const { ctx, page } = await open({ width: 1440, height: 1100 });
    await page.goto(`${BASE}/pending`, { waitUntil: "domcontentloaded" });
    await page.getByText("Email delivery").first().waitFor({ timeout: 120000 });
    await page.getByText("Show more", { exact: true }).click();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(800);
    const foot = await page.getByRole("button", { name: "Decline", exact: true }).boundingBox();
    await page.screenshot({ path: `${OUT}/05-pending-request.png`, clip: { x: 0, y: 0, width: 1440, height: Math.ceil(foot.y + foot.height + 110) } });
    note(`The request, opened: ${(await textOf(page.locator("main").first())).slice(0, 900)}`);
    await page.getByRole("button", { name: /^approve$/i }).first().click();
    const confirm = page.getByTestId("approval-dialog-confirm");
    await confirm.waitFor({ timeout: 30000 });
    await shoot(page, page.getByRole("dialog"), "05a-pending-answer", "the answer is confirmed in a dialog");
    await confirm.click();
    await until("the set is active", async () => (await sets()).length === 4, 60000);
    await page.waitForTimeout(1500);
    await shoot(page, page.locator("main").first(), "05b-pending-after", "the Pending list after the answer");
    const section = await openIdea(page);
    await section.getByText("Set 4").first().waitFor({ timeout: 60000 });
    note(`The Sets section: ${await textOf(section)}`);
    await shoot(page, section, "05c-new-set", "the idea's page lists the new set 4 with its reason and its task");
    await ctx.close();
    const after = (await ok(lisa(), "chorus_get_proposal", { proposalUuid: run.proposal })).taskSets;
    block("chorus_get_proposal after the answer", after.map(({ position, title, status, taskUuids }) => `Set ${position} "${title}": ${status}, ${taskUuids.length} tasks`).join("\n"));
    await showSets();
    block(`Where "${T.email}" goes now`, await delivery(T.email));
    await showTold();
  },
  /** As before, 1: a proposal without sets. No Sets section, no wait and no message; the tasks go to the idea's branch. */
  async plain() {
    heading("9. As before: a proposal without sets");
    const f = await small("plain", "Dark mode for the task list", { sets: false });
    block("chorus_get_proposal: taskSets", JSON.stringify((await ok(lisa(), "chorus_get_proposal", { proposalUuid: f.proposal })).taskSets ?? []));
    block("GET /api/ideas/<idea>/task-sets", await asPerson(`/api/ideas/${f.idea}/task-sets`));
    block(`Where "${f.second}" goes: the idea's branch, and no set in the answer`, await f.delivery(f.second));
    block(`Homer tries to start "${f.second}" before "${f.first}" is done: only the dependency refuses`, await f.whyNot(f.second));
    await f.buildFirst();
    block(`"${f.first}" is done, its pull request is still open. Homer starts "${f.second}"`, await f.start(f.second));
    const { ctx, page } = await open({ width: 1440, height: 1300 });
    await page.goto(ideaUrl(f.idea), { waitUntil: "domcontentloaded" });
    await page.locator(`section[aria-label="${KIT}"]`).waitFor({ timeout: 120000 });
    await page.waitForTimeout(2500);
    note(`Sets sections on the idea's page: ${await page.getByTestId("task-sets-section").count()}`);
    await page.screenshot({ path: `${OUT}/06-no-sets.png`, clip: { x: 740, y: 0, width: 700, height: 1300 } });
    note("Picture: `06-no-sets.png` — the page of an idea whose proposal has no sets: no Sets section, Branches and PRs as before");
    await ctx.close();
    block("What Chorus told the idea's owner", (await toldLisa(f.idea)).join("\n\n") || "(nothing)");
  },

  /** As before, 2: an idea without its own branch. The sets hold nothing back, and every task gets a pull request of its own. */
  async nobranch() {
    heading("10. As before: an idea without its own branch");
    const f = await small("nobranch", "Keyboard shortcuts for the task list", { ownBranch: false });
    block("chorus_pm_validate_proposal said, before the proposal was submitted", f.issues.join("\n") || "(nothing)");
    block("The sets, as the idea's page gets them", (await asPerson(`/api/ideas/${f.idea}/task-sets`)).sets.map(setLine).join("\n"));
    block(`Where "${f.second}" (set 2) goes`, await f.delivery(f.second));
    block(`Homer tries to start "${f.second}" before "${f.first}" is done: only the dependency refuses`, await f.whyNot(f.second));
    await f.buildFirst("feature/shortcuts");
    block(`"${f.first}" is done, its pull request is still open. Homer starts "${f.second}"`, await f.start(f.second));
    block("What Chorus told the idea's owner", (await toldLisa(f.idea)).join("\n\n") || "(nothing)");
  },

  /** Without a Git host connection: set 2 opens from an agent's reports, and the page shows who reported them. */
  async nohost() {
    heading("11. Without a Git host connection");
    note("The server was started again without the Git host token for this part.");
    const f = await small("nohost", "Import tasks from CSV");
    await f.buildFirst(undefined, true);
    block(`Homer tries to start "${f.second}" (set 2)`, await f.whyNot(f.second));
    await ok(homer(), "chorus_record_branch", { taskUuid: f.task(f.first), repository: link(KIT), branch: f.branch, pullRequestUrl: PR(KIT, f.number), status: "merged" });
    const { ctx, page } = await open();
    const section = await openIdea(page, f.idea);
    await section.getByText(`#${f.number + 1}`).first().waitFor({ timeout: 60000 });
    note(`One of two reported as merged. The Sets section: ${await textOf(section)}`);
    await shoot(page, section, "07-no-connection-waiting", "without a connection the status comes from an agent's report, and the page says who reported it");
    block(`Homer tries to start "${f.second}" after the first report`, await f.whyNot(f.second));
    block("What Chorus told the idea's owner", (await toldLisa(f.idea)).join("\n\n") || "(nothing)");
    await ok(homer(), "chorus_record_branch", { taskUuid: f.task(f.first), repository: link(APP), branch: f.branch, pullRequestUrl: PR(APP, f.number + 1), status: "merged" });
    await section.locator(":scope > ol > li").nth(1).getByText("Can start").waitFor({ timeout: 120000 });
    note(`Both reported as merged. The Sets section, without a reload: ${await textOf(section)}`);
    await shoot(page, section, "07b-no-connection-can-start", "set 2 can start after the second report");
    await shoot(page, page.locator(`section[aria-label="${KIT}"]`).locator(".."), "07c-no-connection-branches", "Branches and PRs shows who reported each status");
    await ctx.close();
    block("The sets, as the idea's page gets them", (await asPerson(`/api/ideas/${f.idea}/task-sets`)).sets.map(setLine).join("\n"));
    block("What Chorus told the idea's owner", (await toldLisa(f.idea)).join("\n\n") || "(nothing)");
    block(`Where "${f.second}" goes`, await f.delivery(f.second));
    block(`Homer starts "${f.second}"`, await f.start(f.second));
    const fs = await import("node:fs");
    block("Reads of the fake host during this part", fs.existsSync(`${WORK}/github-nohost.log`) ? fs.readFileSync(`${WORK}/github-nohost.log`, "utf8") : "(none: this server start never called the host, so its log file was not created)");
  },

};

for (const name of process.argv.slice(2)) {
  if (!steps[name]) throw new Error(`unknown step: ${name}`);
  console.log(`\n===== ${name} =====`);
  await steps[name]();
}
await browser?.close();
void mcp;
