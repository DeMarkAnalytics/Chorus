import pw from "/home/dev/worktrees/queue-manual-block/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.js";
export const { chromium } = pw;
export const BASE = "http://localhost:8773";
export const HERE = "/home/dev/design-gen/qmb";
export const launch = () => chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
