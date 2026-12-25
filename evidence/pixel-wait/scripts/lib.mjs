// Helpers for the waiting-agents screenshots and recording (task 535f8b70): a local production build on :8741.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

export const WORKTREE = "/home/dev/worktrees/pixel-wait";
const require = createRequire(`${WORKTREE}/package.json`);
export const { chromium } = require("playwright");
export const sharp = require("sharp");
export const BASE = "http://localhost:8741";
const PW = readFileSync(`${WORKTREE}/.env`, "utf8").match(/DEFAULT_PASSWORD=(.*)/)[1].trim();

export function sql(text, vars = []) {
  return execFileSync("docker", ["exec", "-i", "marvin-iso-layout-pg", "psql", "-U", "postgres", "-d", "pixelwait", "-At", "-v", "ON_ERROR_STOP=1", ...vars.flatMap((v) => ["-v", v])], { input: text, encoding: "utf8" });
}

/** Keeps every seeded agent online and its reported activity fresh (the reported-activity TTL is 15 min). */
export const refresh = () => sql(`
  UPDATE "AgentSession" SET status = 'active', "lastActiveAt" = now(), "reportedActivityAt" = now(), "updatedAt" = now();
  UPDATE "Agent" SET "lastActiveAt" = now();`);

export async function launch({ dpr = 1, theme = "light", viewport = { width: 1440, height: 1000 }, video } = {}) {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr, ...(video ? { recordVideo: { dir: video, size: viewport } } : {}) });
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

/** Init script: note the clip of every character frame drawn, so a capture can wait for agents that stand or sit. */
export function watchScene(ctx) {
  return ctx.addInitScript(() => {
    const seen = (window.__scene = { characters: 0, frames: 0 });
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (img, ...a) {
      if (img instanceof HTMLImageElement && img.src.includes("/iso/characters/")) seen.characters++;
      return draw.call(this, img, ...a);
    };
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) => raf((t) => { seen.frames++; cb(t); });
  });
}
