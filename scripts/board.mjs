// Moves a card from To verify to Done with the keyboard. node board.mjs <label>
import { createRequire } from "node:module";
import { rest, state, W } from "./lib.mjs";
const { chromium } = createRequire("<folder with playwright-core>/")("playwright-core");
const label = process.argv[2], it = state.items[label], BASE = "http://localhost:8693";
const status = async () => (await rest("GET", `/api/tasks/${it.task}`)).status;
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 1800, height: 1000 } });
await ctx.addCookies(state.cookie.split("; ").map((c) => ({ name: c.slice(0, c.indexOf("=")), value: c.slice(c.indexOf("=") + 1), url: BASE })));
const page = await ctx.newPage(); await page.goto(`${BASE}/projects/${state.projects[it.project]}/tasks?view=kanban`);
const card = page.locator(`[data-rfd-draggable-id="${it.task}"]`); await card.waitFor({ timeout: 20000 }); await page.waitForTimeout(1500);
await card.focus(); await page.keyboard.press("Space"); await page.waitForTimeout(400); await page.keyboard.press("ArrowRight"); await page.waitForTimeout(700); await page.keyboard.press("Space"); await page.waitForTimeout(2500);
const dialog = page.getByTestId("verify-task-dialog"); const open = await dialog.count();
await page.screenshot({ path: `${W}/shots/${label}-board.png` });
console.log("dialog open:", Boolean(open), "| status after the drop:", await status(), open ? "| " + (await dialog.innerText()).replace(/\n+/g, " | ") : "");
if (open) { await page.getByTestId("verify-task-confirm").click(); await page.waitForTimeout(2500); console.log("status after Verify:", await status()); }
await browser.close();
