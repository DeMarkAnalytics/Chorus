// Yolo confirmation dialog after the sentence about the temporary branches (commit c572d797f, asked for on task 010d97d6). Local throwaway server and database only.
// Usage: DBURL=... node shoot.mjs   (server on :8763, built from the task's worktree)
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
const WT = "/home/dev/worktrees/idea-branch-t3";
const pw = (await import(`${WT}/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.js`)).default;
const pg = (await import(`${WT}/node_modules/.pnpm/pg@8.18.0/node_modules/pg/lib/index.js`)).default;
const base = "http://localhost:8763";
const out = "/home/dev/design-gen/t3-dialog/out";

const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const login = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const first = await login.newPage();
await first.goto(base + "/login");
await first.getByRole("textbox").first().fill("dev@chorus.local");
await first.getByRole("button", { name: /continue/i }).click();
await first.getByLabel(/password/i).fill("chorus123");
await first.getByRole("button", { name: /sign in/i }).click();
await first.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 120000 });
const state = await login.storageState();
await login.close();

const db = new pg.Client({ connectionString: process.env.DBURL });
await db.connect();
const user = (await db.query('SELECT uuid, "companyUuid" FROM "User" ORDER BY id LIMIT 1')).rows[0];
let seeded = (await db.query('SELECT uuid, "projectUuid", "assigneeUuid" FROM "Idea" ORDER BY id DESC LIMIT 1')).rows[0];
if (!seeded) {
  const api = await pw.request.newContext({ baseURL: base, storageState: state, extraHTTPHeaders: { Origin: base } });
  const made = await (await api.post("/api/projects", { data: { name: "Storefront", description: "Checkout redesign" } })).json();
  const projectUuid = made.data.uuid ?? made.data.project?.uuid;
  const [agentUuid, ideaUuid] = [randomUUID(), randomUUID()];
  await db.query('INSERT INTO "Agent" (uuid, "companyUuid", name, roles, "ownerUuid", "lastActiveAt") VALUES ($1,$2,$3,$4,$5, now())',
    [agentUuid, user.companyUuid, "Marvin", ["developer"], user.uuid]);
  await db.query(`INSERT INTO "DaemonConnection" (uuid, "companyUuid", "agentUuid", "clientType", host, cwd, status, "connectedAt", "lastSeenAt", "updatedAt")
    VALUES ($1,$2,$3,'claude_code','devbox','/work/storefront','online', now(), now(), now())`, [randomUUID(), user.companyUuid, agentUuid]);
  await db.query(`INSERT INTO "Idea" (uuid, "companyUuid", "projectUuid", title, content, status, "assigneeType", "assigneeUuid", "assignedAt", "assignedByType", "assignedByUuid", "createdByUuid", "updatedAt")
    VALUES ($1,$2,$3,$4,$5,'open','agent',$6, now(),'user',$7,$7, now())`,
    [ideaUuid, user.companyUuid, projectUuid, "Export orders as CSV", "Let a shop owner download the order list.", agentUuid, user.uuid]);
  await api.dispose();
  seeded = { uuid: ideaUuid, projectUuid, assigneeUuid: agentUuid };
}
const { uuid: ideaUuid, projectUuid, assigneeUuid: agentUuid } = seeded;
// The connection row stands in for a running daemon: it counts as online for 90 seconds after lastSeenAt.
const online = () => db.query('UPDATE "DaemonConnection" SET "lastSeenAt" = now(), status = \'online\', "disconnectedAt" = NULL WHERE "agentUuid" = $1', [agentUuid]);

const ACTIONS = { en: "Actions", zh: "操作", ja: "操作", ko: "작업" };
const results = [];
for (const theme of ["light", "dark"]) for (const locale of ["en", "zh", "ja", "ko"]) {
  await online();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2, storageState: state });
  await ctx.addCookies([{ name: "chorus-locale", value: locale, url: base }]);
  await ctx.addInitScript(([t, l]) => { localStorage.setItem("chorus-theme", t); localStorage.setItem("chorus-locale", l); }, [theme, locale]);
  const page = await ctx.newPage();
  await page.goto(`${base}/projects/${projectUuid}/ideas/${ideaUuid}`);
  // The stage actions are in the idea panel's "Actions" menu. Yolo is offered once the presence poll shows the agent online.
  const actions = page.locator('button[aria-haspopup="menu"]').filter({ hasText: ACTIONS[locale] }).first();
  await actions.waitFor({ timeout: 120000 });
  let opened = false;
  for (let attempt = 0; attempt < 12 && !opened; attempt++) {
    await online();
    await actions.click();
    const item = page.getByRole("menuitem", { name: "Yolo" }).first();
    if (await item.isVisible().catch(() => false) && await item.isEnabled()) { await item.click(); opened = true; break; }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(5000);
  }
  if (!opened) throw new Error(`Yolo is not offered for ${theme} ${locale}`);
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor({ timeout: 30000 });
  await dialog.locator('[data-slot="alert-dialog-description"]').waitFor();
  await page.waitForTimeout(600); // the open animation
  await page.mouse.move(5, 5);
  const info = await dialog.evaluate((el) => {
    const description = el.querySelector('[data-slot="alert-dialog-description"]');
    const box = el.getBoundingClientRect();
    return { title: el.querySelector('[data-slot="alert-dialog-title"]')?.textContent, description: description?.textContent,
      width: Math.round(box.width), height: Math.round(box.height), overflows: description.scrollWidth > description.clientWidth,
      insideViewport: box.top >= 0 && box.bottom <= innerHeight, color: getComputedStyle(description).color,
      background: getComputedStyle(el).backgroundColor, dark: document.documentElement.classList.contains("dark"), lang: document.documentElement.lang,
      buttons: [...el.querySelectorAll("button")].map((b) => `${b.textContent.trim()}${b.disabled ? " (disabled)" : ""}`) };
  });
  const file = `${out}/yolo-dialog-${theme}-${locale}.png`;
  await dialog.screenshot({ path: file });
  if (locale === "en") await page.screenshot({ path: `${out}/yolo-page-${theme}-en.png` });
  results.push({ theme, locale, ...info, file });
  await ctx.close();
}
writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
await db.end(); await browser.close();
