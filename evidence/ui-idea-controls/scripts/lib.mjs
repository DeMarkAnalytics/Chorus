export const WT = "/home/dev/worktrees/ui-idea-controls-build";
export const base = "http://localhost:8767";
export const dir = "/tmp/uicb-scripts/shots";
export const dbUrl = "postgresql://postgres:postgres@172.17.0.1:55481/postgres?sslmode=disable";
export const pw = (await import(`${WT}/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.js`)).default;
export const pg = (await import(`${WT}/node_modules/pg/lib/index.js`)).default;
