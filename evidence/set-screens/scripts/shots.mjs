// Screenshots of every state of the sets screens, from the local build. Usage: node shots.mjs <part,...> [locale]
// Parts: idea, dialog, task, kanban, paths, locales. Each prints the text it captured, so the images are not the only check.
import { readFileSync } from "node:fs";
import { pw, BASE, DIR, theme, db } from "./lib.mjs";
const seed = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const parts = (process.argv[2] ?? "idea").split(",");
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const OUT = `${DIR}/out`;
const DESKTOP = { width: 1440, height: 2400 };
const MOBILE = { width: 390, height: 2800 };

async function open(locale = "en", viewport = DESKTOP, mobile = false) {
  const ctx = await browser.newContext({ viewport, storageState: DIR + "/state.json", deviceScaleFactor: 2, ...(mobile && { hasTouch: true, isMobile: true }) });
  await ctx.addCookies([{ name: "chorus-locale", value: locale, url: BASE }]);
  await ctx.addInitScript((l) => {
    localStorage.setItem("chorus-locale", l);
    if (!localStorage.getItem("chorus-theme")) localStorage.setItem("chorus-theme", "light");
  }, locale);
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) console.log("  console error:", m.text().slice(0, 300)); });
  page.on("pageerror", (e) => console.log("  page error:", String(e).slice(0, 300)));
  return { ctx, page };
}
const say = (name, text) => console.log(`[${name}]`, text.replace(/\n+/g, " | ").slice(0, 700));
const ideaUrl = (idea) => `${BASE}/projects/${seed.project}/dashboard?panel=${idea.uuid}&tab=overview`;
const taskUrl = (uuid) => `${BASE}/projects/${seed.project}/tasks/${uuid}`;
async function openIdea(page, idea) {
  await page.goto(ideaUrl(idea), { waitUntil: "domcontentloaded" });
  const section = page.getByTestId("task-sets-section");
  await section.waitFor({ timeout: 90000 });
  await section.getByText(/Set 1|第 1 组|セット 1|세트 1/).first().waitFor();
  await page.waitForTimeout(800);
  await page.mouse.move(0, 0);
  return section;
}
async function both(page, target, name) {
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    await target.screenshot({ path: `${OUT}/${name}-${t}.png` });
  }
  await theme(page, "light");
}
/** The nearest ancestor that scrolls: the panel that holds `inner`. */
async function scroller(page, inner) {
  await inner.evaluate((el) => {
    document.querySelectorAll("[data-shot]").forEach((n) => n.removeAttribute("data-shot"));
    let node = el.parentElement;
    while (node && !/auto|scroll/.test(getComputedStyle(node).overflowY)) node = node.parentElement;
    (node ?? document.body).setAttribute("data-shot", "panel");
  });
  return page.locator("[data-shot='panel']");
}
/** Makes the default user a viewer of the project, or gives the full access back. */
async function access(role) {
  const c = await db();
  await c.query(`DELETE FROM "ProjectMember" WHERE "projectUuid" = $1`, [seed.project]);
  if (role) {
    // Without an admin member the first user of the company is the admin, so another person takes that place.
    await c.query(`INSERT INTO "User" (uuid, "oidcSub", name, "companyUuid", "avatarSeed") SELECT gen_random_uuid(), 'sets-owner', 'Sam Okafor', $1, 'sets-owner' WHERE NOT EXISTS (SELECT 1 FROM "User" WHERE "oidcSub" = 'sets-owner')`, [seed.company]);
    const owner = (await c.query(`SELECT uuid FROM "User" WHERE "oidcSub" = 'sets-owner'`)).rows[0].uuid;
    await c.query(`UPDATE "Project" SET visibility = 'private' WHERE uuid = $1`, [seed.project]);
    for (const [user, level] of [[owner, "admin"], [seed.me, role]]) {
      await c.query(`INSERT INTO "ProjectMember" (uuid, "companyUuid", "projectUuid", "userUuid", role, "updatedAt") VALUES (gen_random_uuid(), $1, $2, $3, $4, now())`, [seed.company, seed.project, user, level]);
    }
  } else await c.query(`UPDATE "Project" SET visibility = 'public' WHERE uuid = $1`, [seed.project]);
  await c.end();
}

const notAllowed = async () => { const c = await db(); await c.query(`UPDATE "TaskSet" SET "allowedByUuid" = NULL, "allowedReason" = NULL, "allowedAt" = NULL WHERE uuid = $1`, [seed.branchOnly.sets[1]]); await c.end(); };
if (parts.includes("idea")) {
  await notAllowed();
  const { ctx, page } = await open();
  let section = await openIdea(page, seed.waiting);
  say("idea waiting", await section.innerText());
  // The whole panel, as the approved picture shows it.
  const panel = await scroller(page, section);
  await both(page, panel, "idea-waiting-panel");
  await both(page, section, "idea-waiting");
  for (const [name, idea] of [["can-start", seed.canStart], ["allowed", seed.allowed], ["finished", seed.finished], ["closed-pr", seed.closedPr], ["branch-without-pr", seed.branchOnly]]) {
    section = await openIdea(page, idea);
    say(`idea ${name}`, await section.innerText());
    await both(page, section, `idea-${name}`);
  }
  // An idea without sets: nothing new.
  await page.goto(ideaUrl(seed.noSets), { waitUntil: "domcontentloaded" });
  await page.getByText("Branches and PRs", { exact: true }).waitFor({ timeout: 90000 });
  await page.waitForTimeout(1500);
  console.log("[idea no sets] sets sections:", await page.getByTestId("task-sets-section").count(), "| 'Sets' headings:", await page.getByText("Sets", { exact: true }).count(),
    "| card text:", (await page.getByTestId("feature-branch-card").innerText()).split("\n").filter((l) => l.startsWith("On:")).join(""));
  await (await scroller(page, page.getByTestId("feature-branch-card"))).screenshot({ path: `${OUT}/idea-no-sets-light.png` });
  await ctx.close();

}
if (parts.includes("idea") || parts.includes("viewer")) {
  let section;
  // A person who can only view the project.
  await access("viewer");
  try {
    const viewer = await open();
    section = await openIdea(viewer.page, seed.waiting);
    console.log("[idea view-only] buttons in the section:", await section.getByRole("button").count());
    say("idea view-only", await section.innerText());
    await both(viewer.page, section, "idea-view-only");
    await viewer.ctx.close();
  } finally { await access(null); }
}
if (parts.includes("idea")) {
  let section;
  const phone = await open("en", MOBILE, true);
  section = await openIdea(phone.page, seed.waiting);
  const box = await section.boundingBox();
  console.log("[idea mobile] section width", Math.round(box.width), "page scroll width", await phone.page.evaluate(() => document.documentElement.scrollWidth));
  await both(phone.page, section, "idea-waiting-mobile");
  await phone.ctx.close();
}

const setTwo = (section) => section.locator("ol > li").nth(1);
const letStart = (scope) => scope.getByRole("button", { name: "Let this set start" });
const focused = (page) => page.evaluate(() => { const el = document.activeElement; return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`; });

if (parts.includes("dialog")) {
  const { ctx, page } = await open();
  let section = await openIdea(page, seed.waiting);
  // With the keyboard only: reach the button, open, try to send without a reason, close, and see where the focus is.
  await letStart(setTwo(section)).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await page.waitForTimeout(500);
  say("dialog", await dialog.innerText());
  console.log("[dialog] focus on open:", await focused(page));
  await both(page, dialog, "dialog");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  console.log("[dialog] focus after two Tabs:", await focused(page));
  await dialog.getByRole("button", { name: "Let it start" }).focus();
  await page.keyboard.press("Enter");
  await dialog.getByText("Give a reason before you let the set start.").waitFor();
  console.log("[dialog] reason missing: focus:", await focused(page), "| aria-invalid:", await dialog.getByRole("textbox").getAttribute("aria-invalid"));
  await both(page, dialog, "dialog-reason-missing");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  console.log("[dialog] focus after Escape:", await focused(page));
  // The focus ring of the button.
  await setTwo(section).screenshot({ path: `${OUT}/idea-button-focus-light.png` });

  // Let a set start, on another idea, and see who allowed it and why.
  { const c = await db(); await c.query(`UPDATE "TaskSet" SET "allowedByUuid" = NULL, "allowedReason" = NULL, "allowedAt" = NULL WHERE uuid = $1`, [seed.branchOnly.sets[1]]); await c.end(); }
  section = await openIdea(page, seed.branchOnly);
  await letStart(setTwo(section)).click();
  await dialog.waitFor();
  await dialog.getByRole("textbox").fill("The app can build against the csv-kit 2.0 release candidate. The final release changes no interface.");
  await dialog.screenshot({ path: `${OUT}/dialog-filled-light.png` });
  await dialog.getByRole("button", { name: "Let it start" }).click();
  await dialog.waitFor({ state: "detached" });
  console.log("[idea after allowing] focus when the dialog is gone:", await focused(page));
  await setTwo(section).getByText("Dana Reyes let this set start").waitFor({ timeout: 30000 });
  say("idea after allowing", await setTwo(section).innerText());
  console.log("[idea after allowing] buttons left in set 2:", await setTwo(section).getByRole("button").count(), "| focus:", await focused(page));
  await page.mouse.move(0, 0);
  await both(page, section, "idea-after-allowing");
  await ctx.close();

  const phone = await open("en", MOBILE, true);
  section = await openIdea(phone.page, seed.waiting);
  await letStart(setTwo(section)).click();
  const sheet = phone.page.getByRole("dialog");
  await sheet.waitFor();
  await phone.page.waitForTimeout(500);
  const box = await sheet.boundingBox();
  console.log("[dialog mobile] width", Math.round(box.width), "of 390; page scroll width", await phone.page.evaluate(() => document.documentElement.scrollWidth));
  await both(phone.page, sheet, "dialog-mobile");
  await phone.ctx.close();
}

async function openTask(page, uuid) {
  await page.goto(taskUrl(uuid), { waitUntil: "domcontentloaded" });
  const section = page.getByTestId("task-set-section");
  await section.waitFor({ timeout: 90000 });
  await page.waitForTimeout(800);
  await page.mouse.move(0, 0);
  return section;
}
const moveButton = (section) => section.getByRole("button", { name: "Move to another set" });
/** A screenshot of the section with the open menu under it. */
async function withMenu(page, section, name) {
  const a = await section.boundingBox();
  const b = await page.getByRole("menu").boundingBox();
  const x = Math.min(a.x, b.x) - 8, y = a.y - 8;
  const clip = { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x + 8, height: Math.max(a.y + a.height, b.y + b.height) - y + 8 };
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    await page.screenshot({ path: `${OUT}/${name}-${t}.png`, clip });
  }
  await theme(page, "light");
}

if (parts.includes("task")) {
  const { ctx, page } = await open();
  let section = await openTask(page, seed.waiting.tasks["Export endpoint"]);
  say("task waiting", await section.innerText());
  await both(page, await scroller(page, section), "task-waiting-panel");
  await both(page, section, "task-waiting");
  console.log("[task] link:", await section.getByRole("link", { name: "See the sets on the idea" }).getAttribute("href"));

  // The move is refused: "Export dialog" in set 2 depends on this task.
  await moveButton(section).click();
  await page.getByRole("menuitemcheckbox", { name: /Set 3/ }).click();
  await section.getByRole("alert").waitFor({ timeout: 30000 });
  say("task refused", await section.getByRole("alert").innerText());
  await page.mouse.move(0, 0);
  await both(page, section, "task-refused");

  // The menu, with the keyboard, where set 1 is finished and merged.
  section = await openTask(page, seed.canStart.tasks["Export endpoint"]);
  say("task can start", await section.innerText());
  await moveButton(section).focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await menu.waitFor();
  await page.waitForTimeout(400);
  say("task menu", await menu.innerText());
  console.log("[task menu] focus:", await focused(page), "| options:", JSON.stringify(await menu.getByRole("menuitemcheckbox").evaluateAll((items) => items.map((i) => [i.textContent.slice(0, 22), i.getAttribute("aria-checked"), i.getAttribute("aria-disabled")]))));
  await page.keyboard.press("Enter");
  console.log("[task menu] still open after Enter on the merged set:", await menu.count());
  await withMenu(page, section, "task-menu");
  // Move to set 3 with the keyboard, then back.
  // The menu moves the focus a moment after the key, so wait before reading it.
  for (let i = 0; i < 4 && !(await focused(page)).includes("Set 3"); i++) { await page.keyboard.press("ArrowDown"); await page.waitForTimeout(150); }
  console.log("[task menu] focus before the move:", await focused(page));
  await page.keyboard.press("Enter");
  await page.getByText("Moved to set 3.").waitFor({ timeout: 30000 });
  await section.getByText("Scheduled exports").waitFor();
  say("task moved", await section.innerText());
  await both(page, section, "task-moved");
  await page.screenshot({ path: `${OUT}/task-moved-toast-light.png`, clip: { x: 900, y: 0, width: 540, height: 900 } });
  await moveButton(section).click();
  await page.getByRole("menuitemcheckbox", { name: /Set 2/ }).click();
  await page.getByText("Moved to set 2.").waitFor({ timeout: 30000 });

  // A task that has started.
  section = await openTask(page, seed.waiting.tasks["Raise csv-kit to version 2.0"]);
  say("task started", await section.innerText());
  console.log("[task started] move buttons:", await moveButton(section).count());
  await both(page, section, "task-started");
  await ctx.close();

  await access("viewer");
  try {
    const viewer = await open();
    section = await openTask(viewer.page, seed.waiting.tasks["Export endpoint"]);
    say("task view-only", await section.innerText());
    console.log("[task view-only] buttons:", await section.getByRole("button").count());
    await both(viewer.page, section, "task-view-only");
    await viewer.ctx.close();
  } finally { await access(null); }

  const phone = await open("en", MOBILE, true);
  section = await openTask(phone.page, seed.waiting.tasks["Export endpoint"]);
  const box = await section.boundingBox();
  console.log("[task mobile] section width", Math.round(box.width), "page scroll width", await phone.page.evaluate(() => document.documentElement.scrollWidth));
  await both(phone.page, section, "task-waiting-mobile");
  await phone.ctx.close();
}

/** Drags a Kanban card to another column with the mouse, as a person does. */
async function drag(page, title, column) {
  const card = page.locator("[data-rfd-draggable-id]").filter({ hasText: title }).first();
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const from = await card.boundingBox();
  const to = await page.locator(`[data-rfd-droppable-id='${column}']`).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + 26, { steps: 4 });
  // After scrolling to a lower card the top of the column is above the window.
  await page.mouse.move(to.x + to.width / 2, Math.max(to.y, 200) + 80, { steps: 25 });
  await page.waitForTimeout(250);
  await page.mouse.up();
}
const boardUrl = (idea) => `${BASE}/projects/${seed.project}/tasks?proposalUuids=${idea.proposal}`;
async function openBoard(page, idea) {
  await page.goto(boardUrl(idea), { waitUntil: "domcontentloaded" });
  await page.locator("[data-rfd-draggable-id]").first().waitFor({ timeout: 90000 });
  await page.waitForTimeout(800);
}

if (parts.includes("kanban")) {
  const { ctx, page } = await open("en", { width: 1440, height: 1100 });
  await openBoard(page, seed.waiting);
  console.log("[kanban] columns:", JSON.stringify(await page.locator("[data-rfd-droppable-id]").evaluateAll((n) => n.map((c) => c.getAttribute("data-rfd-droppable-id")))));
  // A task whose set waits: the move is refused.
  await drag(page, "Export endpoint", "in_progress");
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  say("kanban refused", await dialog.innerText());
  console.log("[kanban refused] 'Start anyway' buttons:", await dialog.getByRole("button", { name: "Start anyway" }).count(), "| link:", await dialog.getByRole("link", { name: "Open the idea" }).getAttribute("href"));
  await page.mouse.move(0, 0);
  await both(page, dialog, "kanban-refused");
  await page.screenshot({ path: `${OUT}/kanban-refused-page-light.png` });
  // The task is still in its column.
  await dialog.getByRole("button", { name: "Close" }).last().click();
  await dialog.waitFor({ state: "detached" });
  const c = await db();
  console.log("[kanban refused] status in the database:", (await c.query(`SELECT status FROM "Task" WHERE uuid = $1`, [seed.waiting.tasks["Export endpoint"]])).rows[0].status);

  // A task that also depends on an unfinished task: both are named, each task once.
  await c.query(`UPDATE "Task" SET status = 'assigned', "assigneeType" = 'agent', "assigneeUuid" = $2, "assignedAt" = now() WHERE uuid = $1`, [seed.waiting.tasks["Export dialog"], seed.lisa]);
  await openBoard(page, seed.waiting);
  await drag(page, "Export dialog", "in_progress");
  await dialog.waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  say("kanban both", await dialog.innerText());
  console.log("[kanban both] 'Start anyway' buttons:", await dialog.getByRole("button", { name: "Start anyway" }).count());
  await page.mouse.move(0, 0);
  await both(page, dialog, "kanban-both");
  // The link opens the idea's page with its sets.
  await dialog.getByRole("link", { name: "Open the idea" }).click();
  await page.getByTestId("task-sets-section").waitFor({ timeout: 60000 });
  console.log("[kanban link] opened:", new URL(page.url()).pathname + new URL(page.url()).search, "| dialogs left:", await page.getByRole("dialog").count());
  await c.query(`UPDATE "Task" SET status = 'open', "assigneeType" = NULL, "assigneeUuid" = NULL, "assignedAt" = NULL WHERE uuid = $1`, [seed.waiting.tasks["Export dialog"]]);
  await c.end();
  await ctx.close();
}
// On a phone the board has no drag, so the same dialog opens from the Start button of a task that is assigned to the person.
if (parts.includes("kanban") || parts.includes("start")) {
  const mine = seed.waiting.tasks["CSV export service"];
  const c = await db();
  await c.query(`UPDATE "Task" SET status = 'assigned', "assigneeType" = 'user', "assigneeUuid" = $2, "assignedAt" = now() WHERE uuid = $1`, [mine, seed.me]);
  try {
    for (const [name, viewport, mobile] of [["task-start-refused", { width: 1440, height: 1100 }, false], ["kanban-refused-mobile", { width: 390, height: 1400 }, true]]) {
      const { ctx: own, page } = await open("en", viewport, mobile);
      await page.goto(taskUrl(mine), { waitUntil: "domcontentloaded" });
      await page.getByTestId("task-set-section").waitFor({ timeout: 90000 });
      await page.getByRole("button", { name: "Start Work" }).click();
      const sheet = page.getByRole("dialog", { name: "This task can't start yet" });
      await sheet.waitFor({ timeout: 30000 });
      await page.waitForTimeout(500);
      const box = await sheet.boundingBox();
      say(name, await sheet.innerText());
      console.log(`[${name}] dialog width`, Math.round(box.width), "of", viewport.width, "| scroll width", await page.evaluate(() => document.documentElement.scrollWidth),
        "| 'Start anyway' buttons:", await sheet.getByRole("button", { name: "Start anyway" }).count(), "| status:", (await c.query(`SELECT status FROM "Task" WHERE uuid = $1`, [mine])).rows[0].status);
      await both(page, sheet, name);
      await own.close();
    }
  } finally {
    await c.query(`UPDATE "Task" SET status = 'open', "assigneeType" = NULL, "assigneeUuid" = NULL, "assignedAt" = NULL WHERE uuid = $1`, [mine]);
    await c.end();
  }
}
/** Waits until `fn` gives something. */
async function until(label, fn, ms = 40000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const got = await fn(); if (got) return got; await new Promise((r) => setTimeout(r, 300)); }
  throw new Error("timed out: " + label);
}
/** From another page: open the bell, click the notification of this type for this idea, and say where it lands. */
async function fromBell(ctx, typeText, ideaTitle, name) {
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1440, height: 1100 });
  page.on("pageerror", (e) => console.log("  page error:", String(e).slice(0, 300)));
  await page.goto(`${BASE}/projects/${seed.project}/tasks`, { waitUntil: "domcontentloaded" });
  const bell = page.locator("button:has(svg.lucide-bell):visible").first();
  await bell.waitFor({ timeout: 90000 });
  await page.waitForTimeout(1200);
  await bell.click();
  const row = page.locator("button").filter({ hasText: ideaTitle }).filter({ hasText: typeText }).first();
  await row.waitFor({ timeout: 30000 });
  say(`${name} popup row`, await row.innerText());
  await page.locator("[data-radix-popper-content-wrapper]").first().screenshot({ path: `${OUT}/${name}-popup-light.png` });
  await row.click();
  await page.waitForURL(/panel=/, { timeout: 30000 });
  const section = page.getByTestId("task-sets-section");
  await section.waitFor({ timeout: 60000 });
  await section.getByText(/Set 1/).first().waitFor();
  await page.waitForTimeout(1200);
  const box = await section.boundingBox();
  const url = new URL(page.url());
  console.log(`[${name}] landed on:`, url.pathname + url.search, "| tab shown:", JSON.stringify(await page.getByRole("tab", { selected: true }).allInnerTexts()),
    "| section top", Math.round(box.y), "bottom", Math.round(box.y + box.height), "of window height 1100");
  say(`${name} set 2`, await setTwo(section).innerText());
  await page.mouse.move(0, 0);
  for (const t of ["light", "dark"]) { await theme(page, t); await page.screenshot({ path: `${OUT}/${name}-landing-${t}.png` }); }
  await theme(page, "light");
  await page.close();
}

/** Runs `body` on the waiting idea, with its last task of set 1 ready to be finished, and puts every row back afterwards. */
async function onWaitingIdea(viewport, body) {
  const c = await db();
  const A = seed.waiting;
  const taskUuid = A.tasks["Raise csv-kit to version 2.0"];
  const record = (await c.query(`SELECT b.uuid FROM "IdeaBranch" b JOIN "IdeaRepository" r ON r.uuid = b."repositoryUuid" WHERE r."ideaUuid" = $1 AND b."prNumber" = 14`, [A.uuid])).rows[0].uuid;
  // What the run changes, to put back afterwards.
  const rows = async () => ({
    Task: (await c.query(`SELECT * FROM "Task" WHERE uuid = $1`, [taskUuid])).rows,
    IdeaBranch: (await c.query(`SELECT * FROM "IdeaBranch" WHERE uuid = $1`, [record])).rows,
    TaskSet: (await c.query(`SELECT * FROM "TaskSet" WHERE "proposalUuid" = $1 ORDER BY position`, [A.proposal])).rows,
  });
  const before = await rows();
  const started = new Date();
  // The route finishes a task only with a passed acceptance criterion, as for a real task.
  await c.query(`INSERT INTO "AcceptanceCriterion" (uuid, "taskUuid", description, required, "devStatus", status, "markedByType", "markedBy", "markedAt", "updatedAt") VALUES (gen_random_uuid(), $1, 'csv-kit 2.0 is the version in the lock file', true, 'passed', 'passed', 'user', $2, now(), now())`, [taskUuid, seed.me]);
  const notes = async (action) => (await c.query(`SELECT uuid, message FROM "Notification" WHERE "entityUuid" = $1 AND action = $2 AND "createdAt" >= $3`, [A.uuid, action, started])).rows[0];
  const { ctx, page } = await open("en", viewport);
  const api = async (method, path, data) => {
    const r = await ctx.request.fetch(BASE + path, { method, data });
    const answer = await r.json().catch(() => null);
    console.log(`  ${method} ${path.replace(/[0-9a-f-]{36}/g, "…")} ${JSON.stringify(data)} -> ${r.status()}${answer?.success === false ? " " + JSON.stringify(answer.error) : ""}`);
  };
  try {
    await body({ ctx, page, api, A, taskUuid, record, notes });
  } finally {
    await ctx.close();
    // Give the server's own follow-up work a moment, then put the rows back.
    await new Promise((r) => setTimeout(r, 3000));
    const after = await rows();
    for (const [table, list] of Object.entries(before)) {
      for (const [i, row] of list.entries()) {
        const changed = Object.keys(row).filter((k) => JSON.stringify(row[k]) !== JSON.stringify(after[table][i][k]));
        if (!changed.length) continue;
        console.log(`  put back ${table}: ${changed.join(", ")}`);
        await c.query(`UPDATE "${table}" SET ${changed.map((k, n) => `"${k}" = $${n + 2}`).join(", ")} WHERE uuid = $1`,
          [row.uuid, ...changed.map((k) => (row[k] !== null && typeof row[k] === "object" && !(row[k] instanceof Date) ? JSON.stringify(row[k]) : row[k]))]);
      }
    }
    await c.query(`DELETE FROM "AcceptanceCriterion" WHERE "taskUuid" = $1`, [taskUuid]);
    const gone = [];
    for (const [table, column] of [["Notification", "entityUuid"], ["Comment", "targetUuid"], ["Activity", "targetUuid"]]) {
      const r = await c.query(`DELETE FROM "${table}" WHERE "${column}" = ANY($1) AND "createdAt" >= $2`, [[A.uuid, taskUuid], started]);
      gone.push(`${table} ${r.rowCount}`);
    }
    console.log("  removed rows of the run:", gone.join(", "));
    await c.end();
  }
}

if (parts.includes("live")) {
  await onWaitingIdea({ width: 1440, height: 1600 }, async ({ ctx, page, api, A, taskUuid, record, notes }) => {
    const section = await openIdea(page, A);
    // A mark on the window: a reload would remove it.
    await page.evaluate(() => { window.__sameLoad = true; });
    const loads = () => page.evaluate(() => window.__sameLoad === true);
    say("live 0 start", await section.innerText());
    await section.screenshot({ path: `${OUT}/live-0-start-light.png` });

    // 1. The last task of set 1 is finished, through the route that the screens use.
    await api("PATCH", `/api/tasks/${taskUuid}`, { status: "to_verify" });
    await api("PATCH", `/api/tasks/${taskUuid}`, { status: "done" });
    await until("the task leaves the list of set 2", async () => !(await setTwo(section).innerText()).includes("Raise csv-kit"));
    await page.waitForTimeout(600);
    say("live 1 task done", await section.innerText());
    console.log("[live 1] same page load:", await loads());
    await section.screenshot({ path: `${OUT}/live-1-task-done-light.png` });

    // 2. Its pull request is closed without merging.
    await api("PATCH", `/api/ideas/${A.uuid}/branches/${record}`, { status: "closed" });
    await until("the closed PR shows in set 2", async () => /closed/i.test(await setTwo(section).innerText()));
    await page.waitForTimeout(600);
    say("live 2 pr closed", await section.innerText());
    console.log("[live 2] same page load:", await loads());
    await both(page, section, "live-2-pr-closed");
    say("live 2 notification", (await until("the notification about the closed PR", () => notes("task_set_pr_closed"))).message);
    await fromBell(ctx, "closed without merging", "Bulk export of tasks to CSV", "path-pr-closed");

    // 3. The pull request is merged after all: set 2 can start.
    await api("PATCH", `/api/ideas/${A.uuid}/branches/${record}`, { status: "merged" });
    await until("set 2 can start", async () => /Can start/.test(await setTwo(section).innerText()));
    await page.waitForTimeout(600);
    say("live 3 merged", await section.innerText());
    console.log("[live 3] same page load:", await loads());
    await both(page, section, "live-3-can-start");
    say("live 3 notification", (await until("the notification that the set can start", () => notes("task_set_can_start"))).message);
    await fromBell(ctx, "can start", "Bulk export of tasks to CSV", "path-can-start");
  });
}

/** The same screens in another language. Selectors don't use the texts. */
if (parts.includes("locales")) {
  for (const locale of (process.argv[3] ?? "zh,ja,ko").split(",")) {
    const { ctx, page } = await open(locale, { width: 1440, height: 1100 });
    let section = await openIdea(page, seed.waiting);
    say(`${locale} idea waiting`, await section.innerText());
    await both(page, section, `${locale}-idea-waiting`);
    console.log(`[${locale}] wider than its box:`, await section.evaluate((el) => [...el.querySelectorAll("*")].filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX === "visible" && n.clientWidth > 0).length));
    // The dialog, and its error.
    await setTwo(section).getByRole("button").first().click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await page.waitForTimeout(300);
    await dialog.locator("button[type='submit']").click();
    await page.waitForTimeout(600);
    say(`${locale} dialog`, await dialog.innerText());
    await both(page, dialog, `${locale}-dialog-reason-missing`);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    for (const [name, idea] of [["can-start", seed.canStart], ["allowed", seed.allowed], ["closed-pr", seed.closedPr], ["finished", seed.finished]]) {
      section = await openIdea(page, idea);
      say(`${locale} idea ${name}`, await section.innerText());
      await section.screenshot({ path: `${OUT}/${locale}-idea-${name}-light.png` });
    }
    // The task panel: waiting, the menu, a refused move.
    section = await openTask(page, seed.waiting.tasks["Export endpoint"]);
    say(`${locale} task`, await section.innerText());
    await both(page, section, `${locale}-task-waiting`);
    await section.getByRole("button").first().click();
    const menu = page.getByRole("menu");
    await menu.waitFor();
    await page.waitForTimeout(400);
    say(`${locale} task menu`, await menu.innerText());
    await withMenu(page, section, `${locale}-task-menu`);
    await menu.getByRole("menuitemcheckbox").nth(2).click();
    await section.getByRole("alert").waitFor({ timeout: 30000 });
    say(`${locale} task refused`, await section.getByRole("alert").innerText());
    await page.mouse.move(0, 0);
    await both(page, section, `${locale}-task-refused`);
    // The Kanban dialog.
    await openBoard(page, seed.waiting);
    await drag(page, "Export endpoint", "in_progress");
    await dialog.waitFor({ timeout: 30000 });
    await page.waitForTimeout(500);
    say(`${locale} kanban`, await dialog.innerText());
    await page.mouse.move(0, 0);
    await both(page, dialog, `${locale}-kanban-refused`);
    const c = await db();
    console.log(`[${locale} kanban] status in the database:`, (await c.query(`SELECT status FROM "Task" WHERE uuid = $1`, [seed.waiting.tasks["Export endpoint"]])).rows[0].status);
    await c.end();
    await ctx.close();
  }
}
// A link about the sets that arrives while the idea is already open, and the focus after a move with the keyboard.
// The open panel covers the bell, so the link comes from the "View" button of the toast.
if (parts.includes("open")) {
  await onWaitingIdea({ width: 1440, height: 1000 }, async ({ page, api, A, taskUuid, record }) => {
    const section = page.getByTestId("task-sets-section");
    const where = async (name) => {
      await page.waitForTimeout(1500);
      const box = await section.boundingBox();
      const url = new URL(page.url());
      console.log(`[${name}] address: ?${url.searchParams.toString().replace(/[0-9a-f-]{36}/, "…")}${url.hash} | section shown: ${await section.isVisible()} | top ${box ? Math.round(box.y) : "-"} of window height 1000`);
    };
    const view = async (name) => {
      const toast = page.locator("[data-sonner-toast]").filter({ hasText: "A set of tasks can start" }).first();
      await toast.waitFor({ timeout: 40000 });
      say(`${name} toast`, await toast.innerText());
      await toast.screenshot({ path: `${OUT}/${name}-toast-light.png` });
      await toast.getByRole("button", { name: "View" }).click();
      await page.waitForURL(/tab=overview/, { timeout: 30000 }).catch(() => console.log(`  [${name}] the address did not change within 30 s`));
    };
    const tabs = page.getByRole("button", { name: "Elaboration" }).locator("..");
    // 1. The idea is open on its Tasks tab when the set can start.
    await page.goto(`${BASE}/projects/${seed.project}/dashboard?panel=${A.uuid}&tab=tasks`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /^Tasks/ }).first().waitFor({ timeout: 90000 });
    await where("open 1 on the Tasks tab");
    await api("PATCH", `/api/tasks/${taskUuid}`, { status: "to_verify" });
    await api("PATCH", `/api/tasks/${taskUuid}`, { status: "done" });
    await api("PATCH", `/api/ideas/${A.uuid}/branches/${record}`, { status: "merged" });
    await view("open-1");
    await where("open 1 after View");
    await page.mouse.move(0, 0);
    for (const t of ["light", "dark"]) { await theme(page, t); await page.screenshot({ path: `${OUT}/open-1-after-view-${t}.png` }); }
    await theme(page, "light");
    // 2. The idea is open on Overview, at the top, and the address no longer ends in "#sets".
    await tabs.getByRole("button", { name: /^Activity/ }).click();
    await tabs.getByRole("button", { name: "Overview" }).click();
    await (await scroller(page, section)).evaluate((el) => { el.scrollTop = 0; });
    await where("open 2 on Overview, at the top");
    await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    // The PR is open again and merged again: the owner is told a second time.
    await api("PATCH", `/api/ideas/${A.uuid}/branches/${record}`, { status: "open" });
    await page.waitForTimeout(2500);
    await api("PATCH", `/api/ideas/${A.uuid}/branches/${record}`, { status: "merged" });
    await view("open-2");
    await where("open 2 after View");
    await page.screenshot({ path: `${OUT}/open-2-after-view-light.png` });
  });

  // 3. Move a task with the keyboard, and see where the focus is afterwards.
  const { ctx, page } = await open("en", { width: 1440, height: 1000 });
  const part = await openTask(page, seed.canStart.tasks["Export endpoint"]);
  for (const target of ["Set 3", "Set 2"]) {
    await moveButton(part).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menu").waitFor();
    for (let i = 0; i < 4 && !(await focused(page)).includes(target); i++) { await page.keyboard.press("ArrowDown"); await page.waitForTimeout(150); }
    await page.keyboard.press("Enter");
    await page.getByText(`Moved to set ${target.slice(-1)}.`).waitFor({ timeout: 30000 });
    await page.waitForTimeout(600);
    console.log(`[open 3] focus after the move to ${target}:`, await focused(page));
  }
  await ctx.close();
}
await browser.close();
