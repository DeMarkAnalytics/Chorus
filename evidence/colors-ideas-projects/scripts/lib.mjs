// Shared setup for the screen check of the color task e4469f3e (Proposals and Documents). Local throwaway server and database only.
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
export const WT = process.env.APP_DIR; // the checkout with the built app
export const PORT = 8783;
export const BASE = `http://localhost:${PORT}`;
export const DIR = import.meta.dirname; // this folder
// The address of the throwaway database is in the worktree's .env (not in git).
export const DB = readFileSync(WT + "/.env", "utf8").match(/^DATABASE_URL="([^"]+)"/m)[1];
export const PASSWORD = readFileSync(WT + "/.env", "utf8").match(/^DEFAULT_PASSWORD="([^"]+)"/m)[1];
const require = createRequire(WT + "/package.json");
export const pg = require("pg");
const pwDir = readdirSync(WT + "/node_modules/.pnpm").find((d) => /^playwright@\d/.test(d));
export const pw = (await import(`${WT}/node_modules/.pnpm/${pwDir}/node_modules/playwright/index.js`)).default;
export async function db() {
  const client = new pg.Client({ connectionString: DB });
  await client.connect();
  return client;
}
/** Switches the theme the way the app does: the class on <html>, no reload. */
export async function theme(page, name) {
  await page.evaluate((t) => {
    localStorage.setItem("chorus-theme", t);
    document.documentElement.classList.toggle("dark", t === "dark");
    document.documentElement.style.colorScheme = t;
  }, name);
  await page.waitForTimeout(500);
}
