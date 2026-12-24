// Screenshots of the three screens in Light and Dark, desktop and mobile. Usage: node shoot.mjs [only-prefix]
import { readFileSync, mkdirSync } from "node:fs";
import { pw, pg, base, dir, dbUrl } from "./lib.mjs";
const seed = JSON.parse(readFileSync(`${dir}/seed.json`, "utf8"));
const out = `${dir}/out`; mkdirSync(out, { recursive: true });
const only = process.argv[2] ?? "";
const db = new pg.Client({ connectionString: dbUrl }); await db.connect();
const plugin = (enabled) => db.query('UPDATE "DesignPluginConfig" SET enabled = $1', [enabled]);
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const facts = [];
const SIZES = { desktop: { width: 1440, height: 1500 }, mobile: { width: 390, height: 844 } };

async function context(theme, size, locale = "en") {
  const ctx = await browser.newContext({ viewport: SIZES[size], deviceScaleFactor: 2, storageState: `${dir}/state.json`, timezoneId: "America/Chicago", isMobile: size === "mobile", hasTouch: size === "mobile" });
  await ctx.addCookies([{ name: "chorus-locale", value: locale, url: base }]);
  await ctx.addInitScript(([t, l]) => { localStorage.setItem("chorus-theme", t); localStorage.setItem("chorus-locale", l); }, [theme, locale]);
  const page = await ctx.newPage();
  page.on("pageerror", (error) => facts.push({ pageerror: String(error) }));
  return { ctx, page };
}
const settle = (page, ms = 700) => page.waitForTimeout(ms);
const shot = async (target, name) => { await target.screenshot({ path: `${out}/${name}.png` }); console.log("shot", name); };
const wanted = (name) => name.startsWith(only);
const dark = (page) => page.evaluate(() => document.documentElement.classList.contains("dark"));

// ---- Project settings: Design section ----
async function settings(page, tag, project, name, act) {
  if (!wanted(`settings-${name}`)) return;
  await page.goto(`${base}/projects/${project}/dashboard?settings=agent-cwds`);
  const section = page.getByTestId("project-design-settings");
  await section.waitFor({ timeout: 60000 });
  // Loaded: the Save button is enabled, or the admin-only hint is shown.
  await page.waitForFunction(() => document.querySelector('[data-testid="settings-locked-hint"]') || [...document.querySelectorAll("button")].some((b) => /Save Changes/i.test(b.textContent ?? "") && !b.disabled), null, { timeout: 60000 });
  await section.scrollIntoViewIfNeeded();
  if (act) await act(section);
  await settle(page);
  await section.scrollIntoViewIfNeeded();
  await shot(section, `settings-${name}-${tag}`);
  if (!["designer-list", "no-candidates"].includes(name)) facts.push({ shot: `settings-${name}-${tag}`, dark: await dark(page), switch: await section.getByRole("switch").evaluate((el) => ({ checked: el.getAttribute("aria-checked"), disabled: el.disabled })),
    select: await section.getByRole("combobox").evaluate((el) => ({ text: el.textContent, disabled: el.disabled })), text: (await section.innerText()).replace(/\n+/g, " | ") });
  return section;
}
async function settingsAll(theme, size) {
  const tag = `${theme}-${size}`;
  const { ctx, page } = await context(theme, size);
  await settings(page, tag, seed.off, "off");
  await settings(page, tag, seed.on, "on-designer");
  await settings(page, tag, seed.offKept, "off-designer-kept");
  await settings(page, tag, seed.off, "on-no-designer", async (section) => { await section.getByRole("switch").click(); });
  if (size === "desktop") {
    await settings(page, tag, seed.on, "designer-list", async (section) => { await section.getByRole("combobox").click(); await settle(page, 500); });
    if (wanted("settings-designer-list")) await shot(page, `settings-designer-list-page-${tag}`);
    await page.keyboard.press("Escape");
  }
  if (size === "desktop") {
    // No agent can be the designer: the two designer agents lose their role while the form loads.
    await db.query(`UPDATE "Agent" SET roles = ARRAY['developer_agent'] WHERE uuid = ANY($1)`, [[seed.marvin, seed.homer]]);
    try {
      await settings(page, tag, seed.off, "no-candidates", async (section) => { await section.getByRole("switch").click(); await section.getByRole("combobox").click(); await settle(page, 500); });
      if (wanted("settings-no-candidates")) await shot(page, `settings-no-candidates-page-${tag}`);
      await page.keyboard.press("Escape");
    } finally { await db.query(`UPDATE "Agent" SET roles = ARRAY['designer_agent'] WHERE uuid = ANY($1)`, [[seed.marvin, seed.homer]]); }
  }
  await settings(page, tag, seed.viewer, "read-only");
  if (wanted("settings-dialog") ) {
    await page.goto(`${base}/projects/${seed.on}/dashboard?settings=agent-cwds`);
    await page.getByTestId("project-design-settings").waitFor();
    await page.getByTestId("project-design-settings").scrollIntoViewIfNeeded();
    await settle(page, 1500);
    await shot(page, `settings-dialog-${tag}`);
  }
  // No design plugin enabled.
  await plugin(false);
  try {
    await settings(page, tag, seed.off, "no-plugin");
    await settings(page, tag, seed.on, "no-plugin-stored-on");
  } finally { await plugin(true); }
  // The plugin is disabled between opening the form and saving it.
  if (wanted("settings-save-refused")) {
    await page.goto(`${base}/projects/${seed.off}/dashboard?settings=agent-cwds`);
    const section = page.getByTestId("project-design-settings");
    await section.waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => /Save Changes/i.test(b.textContent ?? "") && !b.disabled));
    await section.getByRole("switch").click();
    await plugin(false);
    try {
      await page.getByRole("button", { name: /Save Changes/i }).click();
      await section.getByRole("alert").waitFor({ timeout: 30000 });
      await section.scrollIntoViewIfNeeded();
      await settle(page);
      await shot(section, `settings-save-refused-${tag}`);
      facts.push({ shot: `settings-save-refused-${tag}`, alert: await section.getByRole("alert").innerText() });
    } finally { await plugin(true); }
  }
  await ctx.close();
}

// ---- Idea panel: Includes UI ----
async function ideaCard(page, tag, project, idea, name, expectCard = true) {
  if (!wanted(`idea-${name}`)) return;
  await page.goto(`${base}/projects/${project}/dashboard?panel=${idea}&tab=overview`);
  if (!expectCard) {
    await page.locator("#container-toggle").waitFor({ timeout: 60000 });
    await settle(page, 1500);
    await shot(page, `idea-${name}-${tag}`);
    facts.push({ shot: `idea-${name}-${tag}`, card: await page.getByTestId("includes-ui-card").count() });
    return;
  }
  const card = page.getByTestId("includes-ui-card");
  await card.waitFor({ timeout: 60000 });
  await settle(page, 1200);
  await card.scrollIntoViewIfNeeded();
  await shot(card, `idea-${name}-${tag}`);
  facts.push({ shot: `idea-${name}-${tag}`, dark: await dark(page), text: (await card.innerText()).replace(/\n+/g, " | "),
    selected: await card.getByRole("radio").evaluateAll((items) => items.filter((i) => i.getAttribute("aria-checked") === "true").map((i) => i.textContent)) });
  if (name === "yes-agent") await shot(page, `idea-panel-${tag}`);
}
async function ideasAll(theme, size) {
  const tag = `${theme}-${size}`;
  const { ctx, page } = await context(theme, size);
  await ideaCard(page, tag, seed.on, seed.ideas.unset, "not-set");
  await ideaCard(page, tag, seed.on, seed.ideas.ui, "yes-agent");
  await ideaCard(page, tag, seed.on, seed.ideas.noUi, "no-person");
  await ideaCard(page, tag, seed.viewer, seed.ideas.viewerYes, "read-only-yes");
  await ideaCard(page, tag, seed.viewer, seed.ideas.viewerUnset, "read-only-not-set");
  await ideaCard(page, tag, seed.viewer, seed.ideas.viewerNo, "read-only-no");
  if (size === "desktop" && theme === "light") await ideaCard(page, tag, seed.off, seed.ideas.offIdea, "setting-off", false);
  await ctx.close();
}

// ---- Proposal page: checklist, Designs card, waiver ----
const cardOf = (page, text) => page.locator('[data-slot="card"]').filter({ has: page.getByText(text, { exact: true }) }).last();
async function openProposal(page, project, proposal, checklist = true) {
  await page.goto(`${base}/projects/${project}/proposals/${proposal}`);
  await cardOf(page, "Designs").waitFor({ timeout: 60000 });
  if (checklist) {
    const list = cardOf(page, "Submission Checklist");
    await list.waitFor({ timeout: 60000 });
    await list.locator("button").first().waitFor();
    if (!(await list.locator(".space-y-2 > div").count())) await list.locator("button").first().click();
    await settle(page, 600);
    return list;
  }
  await settle(page, 1200);
  return null;
}
async function proposalShots(page, tag, project, proposal, name, { checklist = true, page: full = false } = {}) {
  if (!wanted(`proposal-${name}`)) return false;
  const list = await openProposal(page, project, proposal, checklist);
  const designs = cardOf(page, "Designs");
  await settle(page, 1500);
  if (list) { await list.scrollIntoViewIfNeeded(); await shot(list, `proposal-${name}-checklist-${tag}`); }
  await designs.scrollIntoViewIfNeeded();
  await shot(designs, `proposal-${name}-designs-${tag}`);
  if (full) await page.screenshot({ path: `${out}/proposal-${name}-page-${tag}.png`, fullPage: true });
  facts.push({ shot: `proposal-${name}-${tag}`, dark: await dark(page), checklist: list ? (await list.innerText()).replace(/\n+/g, " | ") : null, designs: (await designs.innerText()).replace(/\n+/g, " | ") });
  return true;
}
async function proposalsAll(theme, size) {
  const tag = `${theme}-${size}`;
  const { ctx, page } = await context(theme, size);
  const p = seed.proposals;
  if (await proposalShots(page, tag, seed.on, p.missing, "missing", { page: true })) {
    // The dialog: empty, then with a reason.
    await page.getByRole("button", { name: "No design needed" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await settle(page, 600);
    await shot(size === "mobile" ? page : dialog, `proposal-dialog-empty-${tag}`);
    await dialog.getByRole("textbox").fill("Copy change only. The layout and the components stay as they are.");
    await settle(page, 300);
    await shot(size === "mobile" ? page : dialog, `proposal-dialog-filled-${tag}`);
    facts.push({ shot: `proposal-dialog-${tag}`, text: (await dialog.innerText()).replace(/\n+/g, " | "), confirmDisabled: await dialog.getByRole("button", { name: "Confirm" }).isDisabled() });
    // Saving: the request is held. Failed: the request is answered with an error. Both replies are replaced here.
    let release;
    await page.route("**/api/proposals/*/design-waiver", async (route) => { await new Promise((resolve) => { release = resolve; }); await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ success: false, error: { code: "INTERNAL_ERROR", message: "boom" } }) }); });
    await dialog.getByRole("button", { name: "Confirm" }).click();
    await settle(page, 500);
    await shot(size === "mobile" ? page : dialog, `proposal-dialog-saving-${tag}`);
    release();
    await dialog.getByRole("alert").waitFor();
    await settle(page, 300);
    await shot(size === "mobile" ? page : dialog, `proposal-dialog-failed-${tag}`);
    facts.push({ shot: `proposal-dialog-failed-${tag}`, alert: await dialog.getByRole("alert").innerText() });
    await page.unroute("**/api/proposals/*/design-waiver");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    // The collapsed header.
    const list = cardOf(page, "Submission Checklist");
    await list.locator("button").first().click();
    await settle(page, 400);
    await list.scrollIntoViewIfNeeded();
    await shot(list, `proposal-missing-checklist-collapsed-${tag}`);
  }
  await proposalShots(page, tag, seed.on, p.capture, "capture");
  await proposalShots(page, tag, seed.on, p.waived, "waived", { page: true });
  await proposalShots(page, tag, seed.on, p.waivedCaptured, "waived-captured");
  await proposalShots(page, tag, seed.on, p.waivedUnset, "waived-unset-idea");
  await proposalShots(page, tag, seed.on, p.passed, "passed");
  await proposalShots(page, tag, seed.viewer, p.viewerWaived, "waived-read-only", { checklist: false });
  // Not in the drawings: the checklist row for a deleted input idea, and the refusal of an approval.
  await proposalShots(page, tag, seed.on, p.deletedDraft, "deleted-idea", { page: true });
  if (wanted("proposal-approval-refused")) {
    await page.goto(`${base}/projects/${seed.on}/proposals/${p.deletedPending}`);
    await page.locator('[data-slot="dropdown-menu-trigger"]').filter({ has: page.locator("svg.lucide-ellipsis") }).first().click();
    await page.getByRole("menuitem", { name: "Approve" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Approve", exact: true }).click();
    const toast = page.locator("[data-sonner-toast]").first();
    await toast.waitFor({ timeout: 30000 });
    await settle(page, 600);
    await shot(page, `proposal-approval-refused-page-${tag}`);
    await shot(toast, `proposal-approval-refused-toast-${tag}`);
    facts.push({ shot: `proposal-approval-refused-${tag}`, toast: await toast.innerText(), status: (await db.query('SELECT status FROM "Proposal" WHERE uuid = $1', [p.deletedPending])).rows[0].status });
  }
  await ctx.close();
}

try {
  const combos = (process.env.COMBOS ?? "light-desktop,dark-desktop,light-mobile,dark-mobile").split(",");
  for (const size of ["desktop", "mobile"]) for (const theme of ["light", "dark"]) {
    if (!combos.includes(`${theme}-${size}`)) continue;
    await settingsAll(theme, size);
    await ideasAll(theme, size);
    await proposalsAll(theme, size);
  }
} finally {
  await plugin(true);
  console.log(JSON.stringify(facts, null, 1));
  await db.end();
  await browser.close();
}
