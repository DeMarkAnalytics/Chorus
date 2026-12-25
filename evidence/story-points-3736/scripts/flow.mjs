// Before/after check for task 3736eb26 (story points in the dashboard). Local throwaway servers and database only.
// usage: node flow.mjs <before|after> <port>      needs DBURL
import pw from "/home/dev/worktrees/input-types-story-points/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.js";
import pg from "/home/dev/worktrees/input-types-story-points/node_modules/.pnpm/pg@8.18.0/node_modules/pg/lib/index.js";
const [label, port] = process.argv.slice(2);
const base = `http://localhost:${port}`;
const out = "/home/dev/design-gen/sp3736/out";
const db = new pg.Client({ connectionString: process.env.DBURL });
await db.connect();
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];

const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
await page.goto(base + "/login");
await page.getByRole("textbox").first().fill("dev@chorus.local");
await page.getByRole("button", { name: /continue/i }).click();
await page.getByLabel(/password/i).fill("chorus123");
await page.getByRole("button", { name: /sign in/i }).click();
await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 120000 });

// Seed: one project per run, two tasks of 0.1 and 0.2 hours in one column, one draft proposal whose task draft has 3 story points.
const user = await one('SELECT uuid, "companyUuid" FROM "User" ORDER BY id LIMIT 1');
const api = async (path, body) => {
  const res = await page.request.post(base + path, { data: body, headers: { origin: base } });
  const json = await res.json();
  if (!json.success) throw new Error(path + " " + JSON.stringify(json));
  return json.data;
};
const project = await api("/api/projects", { name: `Story points (${label})` });
for (const [title, storyPoints] of [["Write the importer", 0.1], ["Review the importer", 0.2]]) {
  await api(`/api/projects/${project.uuid}/tasks`, { title, storyPoints });
}
const idea = await one(
  `INSERT INTO "Idea" (uuid, "companyUuid", "projectUuid", title, status, "elaborationStatus", "createdByUuid", "assigneeType", "assigneeUuid", "updatedAt")
   VALUES (gen_random_uuid(), $1, $2, 'Importer', 'elaborated', 'resolved', $3, 'user', $3, now()) RETURNING uuid`,
  [user.companyUuid, project.uuid, user.uuid]);
const drafts = [{ uuid: "t1", title: "Build the importer", description: "Reads the export file.", storyPoints: 3, priority: "medium", acceptanceCriteriaItems: [{ description: "Imports the sample file", required: true }] }];
const proposal = await one(
  `INSERT INTO "Proposal" (uuid, "companyUuid", "projectUuid", title, "inputType", "inputUuids", "createdByUuid", "createdByType", "documentDrafts", "taskDrafts", status, "updatedAt")
   VALUES (gen_random_uuid(), $1, $2, 'Importer plan', 'idea', $3::jsonb, $4, 'user', '[]'::jsonb, $5::jsonb, 'draft', now()) RETURNING uuid`,
  [user.companyUuid, project.uuid, JSON.stringify([idea.uuid]), user.uuid, JSON.stringify(drafts)]);
const storedDraft = async () => JSON.stringify((await one('SELECT "taskDrafts" FROM "Proposal" WHERE uuid = $1', [proposal.uuid])).taskDrafts[0]);
const shot = async (name, clip) => { await page.mouse.move(0, 0); await page.screenshot({ path: `${out}/${label}-${name}.png`, ...(clip && { clip }) }); };
const BOARD = { x: 236, y: 16, width: 660, height: 440 };
const PANEL = { x: 960, y: 0, width: 480, height: 1000 };
const CARD = { x: 256, y: 590, width: 700, height: 300 };
const report = {};

// 1. Board: the column total and the page total.
await page.goto(`${base}/projects/${project.uuid}/tasks`);
await page.getByText("Review the importer").first().waitFor({ timeout: 120000 });
await page.getByText(/Agent Hours total/).waitFor({ timeout: 60000 });
report.boardHours = await page.getByText(/^[\d.e+-]+h$/).allTextContents();
report.pageTotal = (await page.getByText(/Agent Hours total/).first().textContent()).trim();
await shot("board", BOARD);
if (label === "after") {
  await page.evaluate(() => { localStorage.setItem("chorus-theme", "dark"); document.documentElement.classList.add("dark"); });
  await page.reload();
  await page.getByText("Review the importer").first().waitFor({ timeout: 120000 });
  await page.getByText(/Agent Hours total/).waitFor({ timeout: 60000 });
  await shot("board-dark", BOARD);
  await page.evaluate(() => { localStorage.setItem("chorus-theme", "light"); document.documentElement.classList.remove("dark"); });
}

// 2. Task panel: the limits of the story points field.
await page.getByText("Write the importer").first().click();
await page.getByRole("button", { name: "Edit", exact: true }).first().click();
const taskField = page.getByLabel("Story Points (hours)");
await taskField.waitFor({ timeout: 60000 });
report.taskPanelField = { min: await taskField.getAttribute("min"), max: await taskField.getAttribute("max") };

// 3. Draft panel: clear the story points and save.
await page.goto(`${base}/projects/${project.uuid}/proposals/${proposal.uuid}`);
await page.getByText("Build the importer").first().waitFor({ timeout: 120000 });
await page.getByText("Build the importer").first().click();
await page.getByRole("button", { name: "Edit", exact: true }).first().click();
const field = page.getByLabel("Story Points (hours)");
await field.waitFor({ timeout: 60000 });
report.draftPanelField = { min: await field.getAttribute("min"), max: await field.getAttribute("max") };
report.draftStoredAtStart = await storedDraft();
await shot("draft-1-loaded", PANEL);
await field.fill("");
await shot("draft-2-cleared", PANEL);
await page.getByRole("button", { name: "Save", exact: true }).click();
await field.waitFor({ state: "detached", timeout: 60000 });
await page.waitForTimeout(3000); // the page refresh after the save
report.draftStoredAfterClear = await storedDraft();
report.spBadgesAfterClear = await page.getByText(/^\s*3\s*SP\s*$/).count();
await shot("draft-3-saved");
// The page keeps its loaded drafts after a save (old and new build alike), so read the card again after a reload.
await page.reload();
await page.getByText("Build the importer").first().waitFor({ timeout: 120000 });
await page.waitForTimeout(1500);
report.spBadgesAfterReload = await page.getByText(/^\s*3\s*SP\s*$/).count();
await shot("draft-4-reloaded", CARD);
await page.getByText("Build the importer").first().click();

// 4. Save again without touching the field: the stored value stays (set 5 first through the form).
await page.getByRole("button", { name: "Edit", exact: true }).first().click();
await field.waitFor({ timeout: 60000 });
await field.fill("5");
await page.getByRole("button", { name: "Save", exact: true }).click();
await field.waitFor({ state: "detached", timeout: 60000 });
await page.waitForTimeout(3000);
report.draftStoredAfterSet5 = await storedDraft();
await page.getByRole("button", { name: "Edit", exact: true }).first().click();
await field.waitFor({ timeout: 60000 });
const title = page.getByLabel(/^Task Title/).first();
await title.fill("Build the importer v2");
await page.getByRole("button", { name: "Save", exact: true }).click();
await field.waitFor({ state: "detached", timeout: 60000 });
await page.waitForTimeout(3000);
report.draftStoredAfterTitleOnly = await storedDraft();
console.log(JSON.stringify({ label, ...report }, null, 2));
await browser.close();
await db.end();
