// Shared setup for the task-set notice screen check (task de86925f). Local throwaway server and database only.
import { createRequire } from "node:module";
import { readdirSync } from "node:fs";
export const WT = "/home/dev/worktrees/task-sets";
export const BASE = "http://localhost:8771";
export const DB = "postgresql://postgres:postgres@172.17.0.21:5435/postgres?sslmode=disable";
export const DIR = "/home/dev/design-gen/tsn";
const require = createRequire(WT + "/package.json");
export const pg = require("pg");
const pwDir = readdirSync(WT + "/node_modules/.pnpm").find((d) => /^playwright@\d/.test(d));
export const pw = (await import(`${WT}/node_modules/.pnpm/${pwDir}/node_modules/playwright/index.js`)).default;
export async function db() {
  const client = new pg.Client({ connectionString: DB });
  await client.connect();
  return client;
}
export async function theme(page, name) {
  await page.evaluate((t) => {
    localStorage.setItem("chorus-theme", t);
    document.documentElement.classList.toggle("dark", t === "dark");
    document.documentElement.style.colorScheme = t;
  }, name);
  await page.waitForTimeout(400);
}
