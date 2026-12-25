// Before/after check for task 3736eb26, second part: the draft panel and the cards after a save, without a reload.
// Local throwaway servers and database only.
// usage: node flow2.mjs <before|after> <port>      needs DBURL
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

const user = await one('SELECT uuid, "companyUuid" FROM "User" ORDER BY id LIMIT 1');
const res = await page.request.post(base + "/api/projects", { data: { name: `Draft panel (${label})` }, headers: { origin: base } });
const project = (await res.json()).data;
const idea = await one(
  `INSERT INTO "Idea" (uuid, "companyUuid", "projectUuid", title, status, "elaborationStatus", "createdByUuid", "assigneeType", "assigneeUuid", "updatedAt")
   VALUES (gen_random_uuid(), $1, $2, 'Importer', 'elaborated', 'resolved', $3, 'user', $3, now()) RETURNING uuid`,
  [user.companyUuid, project.uuid, user.uuid]);
const criteria = [{ description: "Works on the sample file", required: true }];
const drafts = [
  { uuid: "t1", title: "Build the importer", description: "Reads the export file.", storyPoints: 5, priority: "medium", acceptanceCriteriaItems: criteria },
  { uuid: "t2", title: "Write the parser", priority: "medium", acceptanceCriteriaItems: criteria },
  { uuid: "t3", title: "Set up the test data", priority: "medium", acceptanceCriteriaItems: criteria },
];
const proposal = await one(
  `INSERT INTO "Proposal" (uuid, "companyUuid", "projectUuid", title, "inputType", "inputUuids", "createdByUuid", "createdByType", "documentDrafts", "taskDrafts", status, "updatedAt")
   VALUES (gen_random_uuid(), $1, $2, 'Importer plan', 'idea', $3::jsonb, $4, 'user', $6::jsonb, $5::jsonb, 'draft', now()) RETURNING uuid`,
  [user.companyUuid, project.uuid, JSON.stringify([idea.uuid]), user.uuid, JSON.stringify(drafts), JSON.stringify([{ uuid: "d1", type: "prd", title: "Importer PRD", content: "# Importer" }])]);
const storedDraft = async () => {
  const { acceptanceCriteriaItems: _criteria, ...rest } = (await one('SELECT "taskDrafts" FROM "Proposal" WHERE uuid = $1', [proposal.uuid])).taskDrafts[0];
  return JSON.stringify(rest);
};
const shot = async (name) => { await page.mouse.move(0, 0); await page.screenshot({ path: `${out}/${label}-${name}.png` }); };
const report = {};
const edit = () => page.locator(".fixed.right-0").getByRole("button", { name: "Edit", exact: true }).first().click();
const points = page.getByLabel("Story Points (hours)");
const description = page.getByLabel("Description", { exact: true });
const save = async () => {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await points.waitFor({ state: "detached", timeout: 60000 });
  await page.waitForTimeout(3000); // the page refresh after the save
};
// What the page shows for the first draft, card and panel together.
const shown = async () => ({
  "5 SP": await page.getByText(/^\s*5\s*SP\s*$/).count(),
  oldDescription: await page.getByText("Reads the export file.", { exact: true }).count(),
  newDescription: await page.getByText("Reads the export file and the index.", { exact: true }).count(),
});

await page.goto(`${base}/projects/${project.uuid}/proposals/${proposal.uuid}`);
await page.getByText("Build the importer").first().waitFor({ timeout: 120000 });

// 0. A document draft: change its title in the dialog and save. No reload.
await page.getByRole("button", { name: "Edit", exact: true }).first().click();
const dialog = page.getByRole("dialog");
await dialog.getByPlaceholder("Enter proposal title...").fill("Importer PRD, second version");
await dialog.getByRole("button", { name: "Save", exact: true }).click();
await dialog.waitFor({ state: "detached", timeout: 60000 });
await page.waitForTimeout(3000);
report.documentTitleStored = (await one('SELECT "documentDrafts" FROM "Proposal" WHERE uuid = $1', [proposal.uuid])).documentDrafts[0].title;
report.documentTitleShown = { old: await page.getByText("Importer PRD", { exact: true }).count(), new: await page.getByText("Importer PRD, second version", { exact: true }).count() };

await page.getByText("Build the importer").first().click();
await page.waitForTimeout(800);
report.shownAtStart = await shown();
await shot("panel-1-loaded");

// 1. Clear the story points, write a new description, save. No reload from here on.
await edit();
await points.waitFor({ timeout: 60000 });
await points.fill("");
await description.fill("Reads the export file and the index.");
await save();
report.storedAfterFirstSave = await storedDraft();
report.shownAfterFirstSave = await shown();
await shot("panel-2-saved");

// 2. Edit again in the same open panel and change only the priority.
await edit();
await points.waitFor({ timeout: 60000 });
report.formOnSecondEdit = { description: await description.inputValue(), storyPoints: await points.inputValue() };
await page.getByRole("combobox").filter({ hasText: "Medium" }).first().click();
await page.getByRole("option", { name: "High", exact: true }).click();
await save();
report.storedAfterPriorityOnly = await storedDraft();

// 3. Type the cleared story points again.
await edit();
await points.waitFor({ timeout: 60000 });
await points.fill("5");
await save();
report.storedAfterTyping5Again = await storedDraft();

// 4. Clear the description.
await edit();
await points.waitFor({ timeout: 60000 });
await description.fill("");
await save();
report.storedAfterClearingDescription = await storedDraft();

// 5. Two dependencies, one after the other.
for (const title of ["Write the parser", "Set up the test data"]) {
  // The only list in the view mode of the panel. On the old build it keeps showing the first choice.
  await page.getByRole("combobox").last().click();
  await page.getByRole("option", { name: title }).click();
  await page.waitForTimeout(3000);
}
report.storedAfterTwoDependencies = await storedDraft();
await shot("panel-3-dependencies");

console.log(JSON.stringify({ label, ...report }, null, 2));
await browser.close();
await db.end();
