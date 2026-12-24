// Browser check for Chorus task 3464d168 ("Includes UI" on the idea opened from a proposal; waiver text on Activity).
// usage: SHOTS_DB=<url> node flow.mjs <login|seed|editor|mobile|readonly|off|tracker|activity>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
const WT = "/home/dev/worktrees/idea-panel-includes-ui";
const pw = (await import(`${WT}/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.js`)).default;
const pg = (await import(`${WT}/node_modules/.pnpm/pg@8.18.0/node_modules/pg/lib/index.js`)).default;
const { chromium } = pw;
const base = "http://localhost:8767";
const dir = "/home/dev/design-gen/iui";
const out = process.env.OUT_DIR ?? `${dir}/out`; mkdirSync(out, { recursive: true });
const phase = process.argv[2];
const db = new pg.Client({ connectionString: process.env.SHOTS_DB }); await db.connect();
const q = async (text, params = []) => (await db.query(text, params)).rows;
const seed = phase === "login" || phase === "seed" ? null : JSON.parse(readFileSync(`${dir}/seed.json`, "utf8"));
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const log = (...args) => console.log(...args);

async function open(theme, { width = 1440, height = 1000, locale = "en", mobile = false } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile,
    storageState: phase === "login" ? undefined : `${dir}/state.json`, timezoneId: "America/Phoenix",
  });
  await ctx.addCookies([{ name: "chorus-locale", value: locale, url: base }]);
  await ctx.addInitScript(([t, l]) => { localStorage.setItem("chorus-theme", t); localStorage.setItem("chorus-locale", l); }, [theme, locale]);
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${String(e).slice(0, 300)}`));
  const validates = [];
  const documents = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/validate")) validates.push(Date.now());
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents.push(r.url());
  });
  return { ctx, page, errors, validates, documents };
}
const resetMark = (uuid, includesUi = null, by = null) => q('UPDATE "Idea" SET "includesUi"=$2, "includesUiSetByType"=$3 WHERE uuid=$1', [uuid, includesUi, by]);
const mark = async (uuid) => (await q('SELECT "includesUi", "includesUiSetByType", title FROM "Idea" WHERE uuid=$1', [uuid]))[0];
const proposalUrl = () => `${base}/projects/${seed.projectUuid}/proposals/${seed.proposalUuid}`;
const card = (page) => page.getByTestId("includes-ui-card");
async function openProposal(page) {
  await page.goto(proposalUrl());
  await page.getByText("Submission Checklist").first().waitFor({ timeout: 90000 });
  await page.getByText(/\d+ errors?|All checks passed/).first().waitFor({ timeout: 30000 });
}
const expandChecklist = (page) => page.getByRole("button", { name: /Submission Checklist/ }).click();
async function openIdea(page, title) {
  await page.getByRole("button", { name: title }).click();
  await page.getByText("Assignee", { exact: true }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(700); // slide-in
}
const dark = (page) => page.evaluate(() => document.documentElement.classList.contains("dark"));
const styles = (locator, props) => locator.evaluate((el, props) => Object.fromEntries(props.map((p) => [p, getComputedStyle(el)[p]])), props);

if (phase === "login") {
  const { ctx, page } = await open("light");
  await page.goto(base + "/login");
  await page.getByRole("textbox").first().fill("admin@chorus.local");
  await page.getByRole("button", { name: /continue/i }).click();
  await page.getByLabel(/password/i).fill("chorus123");
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 90000 });
  log("logged in at", page.url());
  await ctx.storageState({ path: `${dir}/state.json` });
} else if (phase === "seed") {
  const api = await pw.request.newContext({ baseURL: base, storageState: `${dir}/state.json`, extraHTTPHeaders: { Origin: base } });
  const res = await api.post("/api/projects", { data: { name: "Storefront", description: "Checkout and reporting" } });
  const body = await res.json();
  if (!res.ok()) throw new Error(`create project: ${res.status()} ${JSON.stringify(body)}`);
  const projectUuid = body.data.uuid ?? body.data.project?.uuid;
  const user = (await q('SELECT uuid, "companyUuid", name FROM "User" ORDER BY id LIMIT 1'))[0];
  // The setting is turned on in the database: the switch on the page needs an enabled design plugin.
  await q('UPDATE "Project" SET "requireDesign"=true WHERE uuid=$1', [projectUuid]);
  const idea = async (title, content, includesUi, by) => {
    const uuid = randomUUID();
    await q(`INSERT INTO "Idea" (uuid, "companyUuid", "projectUuid", title, content, status, "elaborationDepth", "elaborationStatus", "includesUi", "includesUiSetByType", "createdByUuid", "updatedAt")
             VALUES ($1,$2,$3,$4,$5,'elaborated','minimal','resolved',$6,$7,$8, now())`, [uuid, user.companyUuid, projectUuid, title, content, includesUi, by, user.uuid]);
    return uuid;
  };
  const ideaUuid = await idea("Export wizard for monthly reports", "Let an accountant export a month of orders as CSV or PDF from the Reports page.\n\n- Pick the month and the format\n- Email the file when it is ready", null, null);
  const otherIdeaUuid = await idea("Keep audit log entries for 400 days", "Raise the retention of audit log entries from 90 to 400 days.", false, "agent");
  const proposalUuid = randomUUID();
  const long = (text) => `${text}\n\n${"This section describes the change in enough detail for a reviewer to judge it. ".repeat(3)}`;
  const documentDrafts = [
    { uuid: randomUUID(), type: "prd", title: "PRD: Export wizard", content: long("# Export wizard\n\nAccountants export a month of orders.") },
    { uuid: randomUUID(), type: "tech_design", title: "Tech Design: Export wizard", content: long("# Design\n\nA background job writes the file and emails a link.") },
  ];
  const taskDrafts = [{
    uuid: randomUUID(), title: "Build the export job and the wizard", description: "Add the job, the wizard on the Reports page and the email.", kind: "implementation",
    priority: "medium", storyPoints: 3, acceptanceCriteriaItems: [{ description: "A month of orders exports as CSV and as PDF.", required: true }],
  }];
  await q(`INSERT INTO "Proposal" (uuid, "companyUuid", "projectUuid", title, description, "inputType", "inputUuids", "documentDrafts", "taskDrafts", status, "createdByUuid", "createdByType", "updatedAt")
           VALUES ($1,$2,$3,$4,$5,'idea',$6,$7,$8,'draft',$9,'user', now())`,
    [proposalUuid, user.companyUuid, projectUuid, "Export wizard and audit log retention", "Monthly export for accountants, and longer audit log retention.",
      JSON.stringify([ideaUuid, otherIdeaUuid]), JSON.stringify(documentDrafts), JSON.stringify(taskDrafts), user.uuid]);
  const info = { projectUuid, proposalUuid, ideaUuid, otherIdeaUuid, ideaTitle: "Export wizard for monthly reports", otherIdeaTitle: "Keep audit log entries for 400 days", companyUuid: user.companyUuid, userUuid: user.uuid };
  writeFileSync(`${dir}/seed.json`, JSON.stringify(info, null, 2));
  log(info);
  await api.dispose();
} else if (phase === "editor") {
  for (const theme of ["light", "dark"]) {
    await resetMark(seed.ideaUuid);
    await q('UPDATE "Proposal" SET "designWaivedAt"=NULL, "designWaivedByUuid"=NULL, "designWaiverReason"=NULL WHERE uuid=$1', [seed.proposalUuid]);
    const activitiesBefore = (await q('SELECT count(*)::int AS n FROM "Activity" WHERE "targetUuid"=$1', [seed.ideaUuid]))[0].n;
    const { ctx, page, errors, validates, documents } = await open(theme);
    await openProposal(page);
    log(`\n== ${theme}: dark class = ${await dark(page)}`);
    await expandChecklist(page);
    const unmarkedRow = page.getByText(`Idea "${seed.ideaTitle}" doesn't say whether it includes UI.`, { exact: false });
    await unmarkedRow.waitFor();
    log("checklist before:", JSON.stringify(await page.locator('[data-slot="card-content"] .space-y-2 > div > span.flex-1').allTextContents()));
    log('"No design needed" button before:', await page.getByRole("button", { name: "No design needed" }).count());
    await openIdea(page, seed.ideaTitle);
    await card(page).waitFor();
    log("card radios:", JSON.stringify(await card(page).getByRole("radio").evaluateAll((items) => items.map((i) => `${i.textContent}=${i.getAttribute("aria-checked")}`))));
    await page.mouse.move(5, 5);
    await page.screenshot({ path: `${out}/1-unset-${theme}.png` });
    await card(page).screenshot({ path: `${out}/card-unset-${theme}.png` });
    log("card:", JSON.stringify(await styles(card(page), ["backgroundColor", "borderTopColor", "borderRadius", "paddingTop", "paddingLeft", "marginBottom"])), JSON.stringify(await card(page).boundingBox()));
    log("selected Not set:", JSON.stringify(await styles(card(page).getByRole("radio", { name: "Not set" }), ["backgroundColor", "color"])));

    // Set "Yes". The page must not load again: a value put on `window` survives, and no document is requested.
    await page.evaluate(() => { window.__noReload = "still here"; });
    const docsBefore = documents.length, validatesBefore = validates.length;
    await card(page).getByRole("radio", { name: "Yes" }).click();
    const missingRow = page.getByText(`Idea "${seed.ideaTitle}" includes UI, but no design frame is linked.`, { exact: false });
    await missingRow.waitFor({ timeout: 20000 });
    await unmarkedRow.waitFor({ state: "detached", timeout: 20000 });
    await card(page).getByText("Set by a person. Agents can't change it.").waitFor();
    await page.getByRole("button", { name: "No design needed" }).waitFor({ state: "attached", timeout: 20000 });
    log("after Yes -> window marker:", await page.evaluate(() => window.__noReload), "| document requests since:", documents.length - docsBefore, "| checklist requests since:", validates.length - validatesBefore);
    log("checklist after:", JSON.stringify(await page.locator('[data-slot="card-content"] .space-y-2 > div > span.flex-1').allTextContents()));
    log('"No design needed" button after:', await page.getByRole("button", { name: "No design needed" }).count());
    log("stored:", JSON.stringify(await mark(seed.ideaUuid)));
    const activitiesAfter = await q('SELECT action, value FROM "Activity" WHERE "targetUuid"=$1 ORDER BY id', [seed.ideaUuid]);
    log("idea activities before:", activitiesBefore, "after:", JSON.stringify(activitiesAfter));
    await page.mouse.move(5, 5);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/2-yes-${theme}.png` });
    await card(page).screenshot({ path: `${out}/card-yes-${theme}.png` });
    log("selected Yes:", JSON.stringify(await styles(card(page).getByRole("radio", { name: "Yes" }), ["backgroundColor", "color"])));

    // The other input idea opens with its own mark (No, set by an agent).
    await page.keyboard.press("Escape");
    await page.locator("div.fixed.inset-0.z-40").click({ position: { x: 20, y: 400 } });
    await card(page).waitFor({ state: "detached" });
    await openIdea(page, seed.otherIdeaTitle);
    log("other idea radios:", JSON.stringify(await card(page).getByRole("radio").evaluateAll((items) => items.map((i) => `${i.textContent}=${i.getAttribute("aria-checked")}`))), "|", await card(page).locator("p").allTextContents());
    await card(page).screenshot({ path: `${out}/card-no-agent-${theme}.png` });
    await page.locator("div.fixed.inset-0.z-40").click({ position: { x: 20, y: 400 } });
    await card(page).waitFor({ state: "detached" });

    if (theme === "light") {
      // Waive and undo through the page, so the Activity page has both entries.
      await page.getByRole("button", { name: "No design needed" }).click();
      await page.getByLabel("Reason").fill("Copy change only: the wizard reuses the existing export dialog, so no screen is added or moved.");
      await page.getByRole("button", { name: "Confirm" }).click();
      await page.getByTestId("design-waiver-notice").waitFor({ timeout: 20000 });
      await page.getByRole("button", { name: "Undo" }).click();
      await page.getByTestId("design-waiver-notice").waitFor({ state: "detached", timeout: 20000 });
      log("waiver activities:", JSON.stringify(await q('SELECT action, value FROM "Activity" WHERE "targetUuid"=$1 ORDER BY id', [seed.proposalUuid])));
    }
    log("console errors:", JSON.stringify(errors));
    await ctx.close();
  }
} else if (phase === "mobile") {
  for (const theme of ["light", "dark"]) {
    await resetMark(seed.ideaUuid);
    const { ctx, page, errors } = await open(theme, { width: 390, height: 844, mobile: true });
    await openProposal(page);
    await expandChecklist(page);
    await page.getByRole("button", { name: seed.ideaTitle }).scrollIntoViewIfNeeded();
    await openIdea(page, seed.ideaTitle);
    await card(page).waitFor();
    await page.screenshot({ path: `${out}/3-mobile-unset-${theme}.png` });
    const box = await card(page).boundingBox();
    log(`${theme} mobile card box:`, JSON.stringify(box), "| page scrolls sideways:", await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth));
    log("group fits card:", JSON.stringify(await card(page).getByRole("group").boundingBox()));
    await card(page).getByRole("radio", { name: "Yes" }).tap();
    await card(page).getByText("Set by a person. Agents can't change it.").waitFor();
    await page.waitForTimeout(1200);
    log("stored:", JSON.stringify(await mark(seed.ideaUuid)));
    await page.screenshot({ path: `${out}/3-mobile-yes-${theme}.png` });
    // 320px wide, the narrowest the approved drawing shows.
    await page.setViewportSize({ width: 320, height: 720 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/3-mobile-320-${theme}.png` });
    log("320 card box:", JSON.stringify(await card(page).boundingBox()), "group:", JSON.stringify(await card(page).getByRole("group").boundingBox()));
    log("console errors:", JSON.stringify(errors));
    await ctx.close();
  }
} else if (phase === "readonly") {
  // Make the signed-in person a viewer: a private project with another person as its admin.
  const other = randomUUID();
  await q(`INSERT INTO "User" (uuid, "companyUuid", "oidcSub", email, name) VALUES ($1,$2,$3,'owner@example.test','Project owner')`, [other, seed.companyUuid, `local-check-${other}`]);
  await q(`UPDATE "Project" SET visibility='private' WHERE uuid=$1`, [seed.projectUuid]);
  const ownRole = (await q(`SELECT role FROM "ProjectMember" WHERE "projectUuid"=$1 AND "userUuid"=$2`, [seed.projectUuid, seed.userUuid]))[0]?.role;
  if (!ownRole) throw new Error("expected the signed-in person to be a member already");
  await q(`UPDATE "ProjectMember" SET role='viewer' WHERE "projectUuid"=$1 AND "userUuid"=$2`, [seed.projectUuid, seed.userUuid]);
  await q(`INSERT INTO "ProjectMember" (uuid, "companyUuid", "projectUuid", "userUuid", role, "updatedAt") VALUES ($1,$2,$3,$4,'admin', now())`, [randomUUID(), seed.companyUuid, seed.projectUuid, other]);
  try {
    for (const theme of ["light", "dark"]) {
      for (const [name, includesUi, by] of [["yes-person", true, "user"], ["unset", null, null]]) {
        await resetMark(seed.ideaUuid, includesUi, by);
        const { ctx, page, errors } = await open(theme);
        await openProposal(page);
        await openIdea(page, seed.ideaTitle);
        await card(page).waitFor();
        log(`${theme} ${name}: radios=${await card(page).getByRole("radio").count()} text=${JSON.stringify(await card(page).locator("span, p").allTextContents())}`);
        log("  edit/move/delete buttons in panel footer:", await page.locator("div.fixed.right-0 button").count());
        if (name === "unset") log("  badge:", JSON.stringify(await styles(card(page).locator('[data-slot="badge"]'), ["backgroundColor", "color", "borderTopColor"])));
        await page.mouse.move(5, 5);
        if (name === "yes-person") await page.screenshot({ path: `${out}/4-readonly-${theme}.png` });
        await card(page).screenshot({ path: `${out}/card-readonly-${name}-${theme}.png` });
        log("  console errors:", JSON.stringify(errors));
        await ctx.close();
      }
    }
  } finally {
    await q(`DELETE FROM "ProjectMember" WHERE "projectUuid"=$1 AND "userUuid"=$2`, [seed.projectUuid, other]);
    await q(`UPDATE "ProjectMember" SET role=$3 WHERE "projectUuid"=$1 AND "userUuid"=$2`, [seed.projectUuid, seed.userUuid, ownRole]);
    await q(`UPDATE "Project" SET visibility='public' WHERE uuid=$1`, [seed.projectUuid]);
    await q(`DELETE FROM "User" WHERE uuid=$1`, [other]);
  }
} else if (phase === "off") {
  await q('UPDATE "Project" SET "requireDesign"=false WHERE uuid=$1', [seed.projectUuid]);
  try {
    await resetMark(seed.ideaUuid, true, "user");
    const { ctx, page } = await open("light");
    await openProposal(page);
    await openIdea(page, seed.ideaTitle);
    log('setting off: cards =', await card(page).count(), '| "Includes UI" text on page =', await page.getByText("Includes UI").count());
    await page.screenshot({ path: `${out}/5-setting-off-light.png` });
    await ctx.close();
  } finally {
    await q('UPDATE "Project" SET "requireDesign"=true WHERE uuid=$1', [seed.projectUuid]);
  }
} else if (phase === "tracker") {
  // The approved card as #181 built it, on the tracker's idea panel, next to the same card in the panel opened from the proposal.
  for (const theme of ["light", "dark"]) {
    await resetMark(seed.ideaUuid);
    const { ctx, page } = await open(theme);
    await page.goto(`${base}/projects/${seed.projectUuid}/dashboard?panel=${seed.ideaUuid}&tab=overview`);
    await card(page).waitFor({ timeout: 90000 });
    await page.waitForTimeout(800);
    const tracker = { html: await card(page).evaluate((el) => el.outerHTML), box: await card(page).boundingBox(),
      css: await styles(card(page), ["backgroundColor", "borderTopColor", "borderRadius", "paddingTop", "paddingLeft", "fontSize"]) };
    await card(page).screenshot({ path: `${out}/tracker-card-unset-${theme}.png` });
    await openProposal(page);
    await openIdea(page, seed.ideaTitle);
    await card(page).waitFor();
    const proposal = { html: await card(page).evaluate((el) => el.outerHTML), box: await card(page).boundingBox(),
      css: await styles(card(page), ["backgroundColor", "borderTopColor", "borderRadius", "paddingTop", "paddingLeft", "fontSize"]) };
    const strip = (html) => html.replace(/ id="radix-[^"]*"/g, "").replace(/radix-[A-Za-z0-9_:«»-]+/g, "radix");
    log(`${theme}: same markup = ${strip(tracker.html) === strip(proposal.html)} | same styles = ${JSON.stringify(tracker.css) === JSON.stringify(proposal.css)}`);
    log("  tracker box:", JSON.stringify(tracker.box), "proposal box:", JSON.stringify(proposal.box), JSON.stringify(proposal.css));
    if (strip(tracker.html) !== strip(proposal.html)) { writeFileSync(`${out}/tracker-${theme}.html`, strip(tracker.html)); writeFileSync(`${out}/proposal-${theme}.html`, strip(proposal.html)); }
    await ctx.close();
  }
} else if (phase === "activity") {
  const rows = async (page) => page.locator('[data-slot="card"]').evaluateAll((cards) => cards.slice(0, 4).map((c) => ({
    sentence: [...c.querySelectorAll(".text-sm > span")].map((s) => s.textContent), detail: c.querySelector("p")?.textContent ?? null,
    actionColor: getComputedStyle(c.querySelectorAll(".text-sm > span")[1]).color, height: Math.round(c.getBoundingClientRect().height),
  })));
  for (const [theme, locale, opts] of [["light", "en", {}], ["dark", "en", {}], ["light", "zh", {}], ["light", "ja", {}], ["light", "ko", {}], ["light", "en", { width: 390, height: 844, mobile: true }], ["dark", "en", { width: 390, height: 844, mobile: true }]]) {
    const { ctx, page, errors } = await open(theme, { locale, height: 700, ...opts });
    await page.goto(`${base}/projects/${seed.projectUuid}/activity`);
    await page.locator('[data-slot="card"]').first().waitFor({ timeout: 90000 });
    await page.waitForTimeout(800);
    const name = `6-activity-${opts.mobile ? "mobile-" : ""}${theme}-${locale}`;
    log(`\n${name}: dark=${await dark(page)} lang=${await page.evaluate(() => document.documentElement.lang)}`);
    for (const row of await rows(page)) log("  ", JSON.stringify(row));
    log("  sideways scroll:", await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), "| console errors:", JSON.stringify(errors));
    await page.screenshot({ path: `${out}/${name}.png` });
    await ctx.close();
  }
} else if (phase === "crossproject") {
  // An input idea that lives in another project: the card follows the rights of the idea's own project.
  const api = await pw.request.newContext({ baseURL: base, storageState: `${dir}/state.json`, extraHTTPHeaders: { Origin: base } });
  const res = await api.post("/api/projects", { data: { name: "Finance", description: "Audit and retention" } });
  const body = await res.json();
  if (!res.ok()) throw new Error(`create project: ${res.status()} ${JSON.stringify(body)}`);
  const otherProject = body.data.uuid ?? body.data.project?.uuid;
  await api.dispose();
  const other = randomUUID();
  await q(`INSERT INTO "User" (uuid, "companyUuid", "oidcSub", email, name) VALUES ($1,$2,$3,'owner@example.test','Project owner')`, [other, seed.companyUuid, `local-check-${other}`]);
  const role = async (project) => (await q(`SELECT role FROM "ProjectMember" WHERE "projectUuid"=$1 AND "userUuid"=$2`, [project, seed.userUuid]))[0]?.role;
  const ownRole = await role(seed.projectUuid);
  if (!ownRole || !(await role(otherProject))) throw new Error("expected the signed-in person to be a member of both projects");
  // One of the two projects is private with the signed-in person as a viewer and another person as its admin.
  const viewerOf = async (project) => {
    await q(`UPDATE "Project" SET visibility='private' WHERE uuid=$1`, [project]);
    await q(`UPDATE "ProjectMember" SET role='viewer' WHERE "projectUuid"=$1 AND "userUuid"=$2`, [project, seed.userUuid]);
    await q(`INSERT INTO "ProjectMember" (uuid, "companyUuid", "projectUuid", "userUuid", role, "updatedAt") VALUES ($1,$2,$3,$4,'admin', now())`, [randomUUID(), seed.companyUuid, project, other]);
  };
  const adminOf = async (project) => {
    await q(`DELETE FROM "ProjectMember" WHERE "projectUuid"=$1 AND "userUuid"=$2`, [project, other]);
    await q(`UPDATE "ProjectMember" SET role='admin' WHERE "projectUuid"=$1 AND "userUuid"=$2`, [project, seed.userUuid]);
    await q(`UPDATE "Project" SET visibility='public' WHERE uuid=$1`, [project]);
  };
  const radios = async (page, title) => {
    await openIdea(page, title);
    await card(page).waitFor();
    const found = { radios: await card(page).getByRole("radio").count(), text: await card(page).locator("span, p").allTextContents() };
    return found;
  };
  const close = async (page) => { await page.locator("div.fixed.inset-0.z-40").click({ position: { x: 20, y: 400 } }); await card(page).waitFor({ state: "detached" }); };
  try {
    await q('UPDATE "Idea" SET "projectUuid"=$2 WHERE uuid=$1', [seed.otherIdeaUuid, otherProject]);
    await resetMark(seed.ideaUuid);
    await resetMark(seed.otherIdeaUuid, false, "agent");

    // 1. Editor of the proposal's project, viewer of the idea's project.
    await viewerOf(otherProject);
    {
      const { ctx, page, errors } = await open("light");
      await openProposal(page);
      log("editor here, viewer there | idea in this project:", JSON.stringify(await radios(page, seed.ideaTitle)));
      await close(page);
      log("editor here, viewer there | idea in the other project:", JSON.stringify(await radios(page, seed.otherIdeaTitle)));
      await page.mouse.move(5, 5);
      await page.screenshot({ path: `${out}/7-other-project-readonly-light.png` });
      log("console errors:", JSON.stringify(errors));
      await ctx.close();
    }
    await adminOf(otherProject);

    // 2. Viewer of the proposal's project, editor of the idea's project.
    await viewerOf(seed.projectUuid);
    {
      const { ctx, page, errors } = await open("light");
      await openProposal(page);
      log("viewer here, editor there | idea in this project:", JSON.stringify(await radios(page, seed.ideaTitle)));
      await close(page);
      log("viewer here, editor there | idea in the other project:", JSON.stringify(await radios(page, seed.otherIdeaTitle)));
      await card(page).getByRole("radio", { name: "Yes" }).click();
      await card(page).getByText("Set by a person. Agents can't change it.").waitFor({ timeout: 20000 });
      await page.waitForTimeout(1200);
      log("stored for the idea in the other project:", JSON.stringify(await mark(seed.otherIdeaUuid)));
      log("console errors:", JSON.stringify(errors));
      await ctx.close();
    }
  } finally {
    await adminOf(seed.projectUuid);
    await q(`UPDATE "ProjectMember" SET role=$3 WHERE "projectUuid"=$1 AND "userUuid"=$2`, [seed.projectUuid, seed.userUuid, ownRole]);
    await q('UPDATE "Idea" SET "projectUuid"=$2 WHERE uuid=$1', [seed.otherIdeaUuid, seed.projectUuid]);
    await resetMark(seed.otherIdeaUuid, false, "agent");
    await q(`DELETE FROM "ProjectMember" WHERE "projectUuid"=$1`, [otherProject]);
    await q(`DELETE FROM "Project" WHERE uuid=$1`, [otherProject]);
    await q(`DELETE FROM "User" WHERE uuid=$1`, [other]);
  }
} else if (phase === "theme") {
  // An input idea that became a theme after its proposal was made, still unmarked.
  await q('UPDATE "Idea" SET "isContainer"=true WHERE uuid=$1', [seed.ideaUuid]);
  try {
    for (const theme of ["light", "dark"]) {
      await resetMark(seed.ideaUuid);
      await resetMark(seed.otherIdeaUuid, false, "agent");
      const { ctx, page, errors, documents } = await open(theme);
      await openProposal(page);
      await expandChecklist(page);
      const unmarkedRow = page.getByText(`Idea "${seed.ideaTitle}" doesn't say whether it includes UI.`, { exact: false });
      await unmarkedRow.waitFor();
      await openIdea(page, seed.ideaTitle);
      await card(page).waitFor();
      log(`${theme}: theme idea radios:`, JSON.stringify(await card(page).getByRole("radio").evaluateAll((items) => items.map((i) => `${i.textContent}=${i.getAttribute("aria-checked")}`))));
      await page.mouse.move(5, 5);
      await page.screenshot({ path: `${out}/8-theme-unset-${theme}.png` });
      const docsBefore = documents.length;
      await card(page).getByRole("radio", { name: "No", exact: true }).click();
      await unmarkedRow.waitFor({ state: "detached", timeout: 20000 });
      await page.getByText("All checks passed").first().waitFor({ timeout: 20000 });
      log("  after No -> checklist: All checks passed | document requests since:", documents.length - docsBefore, "| stored:", JSON.stringify(await mark(seed.ideaUuid)),
        "| isContainer:", (await q('SELECT "isContainer" FROM "Idea" WHERE uuid=$1', [seed.ideaUuid]))[0].isContainer);
      log("  console errors:", JSON.stringify(errors));
      await ctx.close();
    }
  } finally {
    await q('UPDATE "Idea" SET "isContainer"=false WHERE uuid=$1', [seed.ideaUuid]);
    await resetMark(seed.ideaUuid);
  }
} else if (phase === "lock") {
  // After a save the card must stay locked until the page's reload has landed ("No design needed" appears with it).
  for (const run of [1, 2, 3]) {
    await resetMark(seed.ideaUuid);
    await q('UPDATE "Proposal" SET "designWaivedAt"=NULL, "designWaivedByUuid"=NULL, "designWaiverReason"=NULL WHERE uuid=$1', [seed.proposalUuid]);
    const { ctx, page, errors } = await open("light");
    await openProposal(page);
    await openIdea(page, seed.ideaTitle);
    await card(page).waitFor();
    await page.evaluate(() => {
      window.__samples = [];
      const t0 = performance.now();
      const sample = () => {
        const el = document.querySelector('[data-testid="includes-ui-card"]');
        const radio = (name) => el && [...el.querySelectorAll('[role=radio]')].find((b) => b.textContent.trim() === name);
        const reloaded = [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "No design needed");
        window.__samples.push({ t: Math.round(performance.now() - t0), locked: radio("No")?.disabled ?? null, yes: radio("Yes")?.getAttribute("aria-checked"), reloaded });
        if (performance.now() - t0 < 8000) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await card(page).getByRole("radio", { name: "Yes" }).click();
    await page.getByRole("button", { name: "No design needed" }).waitFor({ state: "attached", timeout: 20000 });
    await page.waitForTimeout(600);
    const samples = await page.evaluate(() => window.__samples);
    const changes = samples.filter((s, i) => i === 0 || ["locked", "yes", "reloaded"].some((k) => s[k] !== samples[i - 1][k]));
    const firstLocked = samples.findIndex((s) => s.locked === true);
    const unlocked = samples.find((s, i) => firstLocked >= 0 && i > firstLocked && s.locked === false);
    log(`run ${run}: changes ${JSON.stringify(changes)}`);
    log(`  locked at all: ${firstLocked >= 0} | reload had landed when the card unlocked: ${unlocked ? unlocked.reloaded : "never unlocked"} | frames unlocked before the reload: ${samples.filter((s, i) => firstLocked >= 0 && i > firstLocked && s.locked === false && !s.reloaded).length} | console errors: ${JSON.stringify(errors)}`);
    await ctx.close();
  }
} else if (phase === "reopen") {
  // The lock is the page's: a panel closed and opened again while the save or the page's reload is under way stays locked.
  for (const stage of ["save", "reload"]) {
    await resetMark(seed.ideaUuid);
    await q('UPDATE "Proposal" SET "designWaivedAt"=NULL, "designWaivedByUuid"=NULL, "designWaiverReason"=NULL WHERE uuid=$1', [seed.proposalUuid]);
    const { ctx, page, errors } = await open("light");
    await openProposal(page);
    await openIdea(page, seed.ideaTitle);
    await card(page).waitFor();
    const isSave = (request) => request.method() === "POST" && (request.postData() ?? "").includes('"includesUi"');
    let saves = 0, held = 0, armed = false;
    page.on("request", (request) => { if (isSave(request)) saves += 1; });
    await page.route("**/*", async (route) => {
      const request = route.request();
      const slow = armed && (stage === "save" ? isSave(request) : request.method() === "GET" && request.headers()["rsc"] === "1");
      if (slow) { held += 1; await new Promise((resolve) => setTimeout(resolve, 2500)); }
      await route.continue();
    });
    armed = true;
    const saved = page.waitForResponse((response) => isSave(response.request()));
    await card(page).getByRole("radio", { name: "Yes" }).click();
    if (stage === "reload") await saved;
    await page.mouse.click(40, 500); // the backdrop, left of the panel
    await card(page).waitFor({ state: "detached" });
    await openIdea(page, seed.ideaTitle);
    await card(page).waitFor();
    const no = card(page).getByRole("radio", { name: "No", exact: true });
    const reopened = { locked: await no.isDisabled(), shown: await card(page).locator('[role=radio][aria-checked=true]').textContent(), reloaded: await page.getByRole("button", { name: "No design needed" }).count() };
    await no.click({ force: true }).catch(() => {});
    await page.getByRole("button", { name: "No design needed" }).waitFor({ state: "attached", timeout: 20000 });
    await page.waitForFunction(() => { const el = document.querySelector('[data-testid="includes-ui-card"]'); return el && [...el.querySelectorAll("[role=radio]")].every((b) => !b.disabled); });
    await page.waitForTimeout(800);
    const settled = { locked: await no.isDisabled(), shown: await card(page).locator('[role=radio][aria-checked=true]').textContent() };
    const stored = await mark(seed.ideaUuid);
    log(`${stage}: requests held back ${held} | on reopening ${JSON.stringify(reopened)} | settled ${JSON.stringify(settled)} | saves sent ${saves} | stored ${stored.includesUi}/${stored.includesUiSetByType} | console errors: ${JSON.stringify(errors)}`);
    if (!reopened.locked || reopened.shown.trim() !== "Yes" || settled.locked || settled.shown.trim() !== "Yes" || saves !== 1 || stored.includesUi !== true) { log("  FAILED"); process.exitCode = 1; }
    await ctx.close();
  }
}
await db.end();
await browser.close();
