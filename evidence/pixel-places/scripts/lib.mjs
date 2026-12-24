// Shared helpers for the Pixel View place screenshots (task 875e7999).
import { chromium } from "/home/dev/worktrees/pixel-places/node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

export const BASE = "http://localhost:8745";
const PW = readFileSync("/home/dev/worktrees/pixel-places/.env", "utf8").match(/DEFAULT_PASSWORD="(.*)"/)[1];

export function sql(text, vars = []) {
  return execFileSync("docker", ["exec", "-i", "marvin-pxp-pg", "psql", "-U", "postgres", "-d", "pxp", "-At", "-v", "ON_ERROR_STOP=1", ...vars.flatMap((v) => ["-v", v])], { input: text, encoding: "utf8" });
}

/** Keep the seeded agents fresh: the reported-activity TTL is 15 min. */
export const touch = () => sql(`UPDATE "AgentSession" SET "lastActiveAt" = now(), "reportedActivityAt" = now(), "updatedAt" = now() WHERE status = 'active'; UPDATE "Agent" SET "lastActiveAt" = now();`);

export async function launch({ dpr = 1, theme = "light", viewport = { width: 1440, height: 1000 } } = {}) {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr });
  await ctx.addInitScript((t) => { localStorage.setItem("chorus-theme", t); }, theme);
  const r = await ctx.request.post(`${BASE}/api/auth/default-login`, { data: { email: "admin@chorus.local", password: PW } });
  if (!r.ok()) throw new Error(`login ${r.status()}`);
  return { browser, ctx };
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
