// Shared settings for the Designs section checks (task e5195ea1). Local throwaway server and database only.
import pw from "/home/dev/worktrees/designs-section-build/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.js";
import pg from "/home/dev/worktrees/designs-section-build/node_modules/.pnpm/pg@8.18.0/node_modules/pg/lib/index.js";
export const { chromium } = pw;
export { pw, pg };
export const base = "http://localhost:8751";
export const dir = "/home/dev/design-gen/dsec/shots";
export const dbUrl = "postgresql://postgres:postgres@172.17.0.1:5473/postgres?sslmode=disable";
export const launch = () => chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
