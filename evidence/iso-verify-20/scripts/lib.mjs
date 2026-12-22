// Shared helpers for the 20-agent iso verification (task 75e0640a).
import { chromium } from "/home/dev/worktrees/iso-verify-20/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

export const BASE = "http://localhost:8738";
export const IDEA = "f37cca43-bb0c-48ba-a3ce-9aa7d1e47299";
const PW = readFileSync("/home/dev/worktrees/iso-verify-20/.env", "utf8").match(/DEFAULT_PASSWORD="(.*)"/)[1];

export function sql(text) {
  return execFileSync("docker", ["exec", "-i", "marvin-iso-layout-pg", "psql", "-U", "postgres", "-d", "verify20", "-At", "-v", "ON_ERROR_STOP=1"], { input: text, encoding: "utf8" });
}

// Keep sessions and reported activities fresh (reported TTL is 15 min).
export const touch = () => sql(`UPDATE "AgentSession" SET "lastActiveAt"=now(), "reportedActivityAt"=now(), "updatedAt"=now(); UPDATE "Agent" SET "lastActiveAt"=now();`);

const STATES = ["working", "waiting", "researching", "planning", "idle"];
export const BASELINE = {
  Atlas: "working", Bob: "working", Marvin: "working", Homer: "working", Mario: "working", Bender: "working",
  Nova: "waiting", Juno: "waiting", Kepler: "waiting", Vega: "waiting",
  Orion: "researching", Lyra: "researching", Pixel: "researching", Echo: "researching",
  Sol: "planning", Iris: "planning", "Wintermute-Prime": "planning",
  Quill: "idle", Tycho: "idle", Zed: "idle",
};
export function setStates(map) {
  const rows = Object.entries(map).map(([n, s]) => `('${n}','${s}')`).join(",");
  sql(`UPDATE "AgentSession" s SET "reportedActivity"=v.act, "reportedWaitingOn"=CASE WHEN v.act='waiting' THEN 'human' ELSE NULL END, "reportedActivityAt"=now(), "lastActiveAt"=now(), "updatedAt"=now()
       FROM "Agent" a, (VALUES ${rows}) v(name,act) WHERE a.uuid=s."agentUuid" AND a.name=v.name;`);
}
/** Every agent moves `shift` states on from its baseline, so all 20 change zone. */
export const rotated = (shift) => Object.fromEntries(Object.entries(BASELINE).map(([n, s]) => [n, STATES[(STATES.indexOf(s) + shift) % STATES.length]]));

export async function launch({ dpr = 1, theme = "light", viewport = { width: 1440, height: 1000 }, args = [], headless = true, recordVideo } = {}) {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless, args });
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr, ...(recordVideo ? { recordVideo } : {}) });
  await ctx.addInitScript((t) => { localStorage.setItem("chorus-theme", t); }, theme);
  const r = await ctx.request.post(`${BASE}/api/auth/default-login`, { data: { email: "admin@chorus.local", password: PW } });
  if (!r.ok()) throw new Error(`login ${r.status()}`);
  return { browser, ctx };
}

/** A roster refresh in the open dialog: a comment emits a change event, and the view refetches about 1 s later. */
export async function ping(ctx) {
  const r = await ctx.request.post(`${BASE}/api/comments`, { data: { targetType: "idea", targetUuid: IDEA, content: "ping" } });
  if (!r.ok()) throw new Error(`ping ${r.status()}`);
}

export function watchConsole(page) {
  const log = [];
  page.on("pageerror", (e) => log.push({ type: "pageerror", text: String(e) }));
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) log.push({ type: m.type(), text: m.text().slice(0, 300), url: m.location()?.url ?? "" }); });
  page.on("requestfailed", (r) => log.push({ type: "requestfailed", text: `${r.url()} ${r.failure()?.errorText ?? ""}` }));
  return log;
}

export async function openWorkspace(page) {
  await page.goto(`${BASE}/projects`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Online agents — open details" }).click();
  await page.getByRole("button", { name: "Open pixel workspace" }).click();
  const dialog = page.getByRole("dialog", { name: /Workspace$/ });
  await dialog.waitFor();
  const canvas = dialog.locator('[data-testid="pixel-canvas"]');
  await canvas.waitFor();
  return { dialog, canvas };
}

export const caption = (dialog) => dialog.locator("span.pointer-events-none").first().innerText().catch(() => "");
