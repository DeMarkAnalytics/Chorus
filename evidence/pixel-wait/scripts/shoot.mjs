// Scene screenshots at normal and full size in one theme, about a minute after opening, when waiting agents are
// out of their seats. usage: node shoot.mjs <light|dark> <outdir> [seconds]
import { launch, openWorkspace, refresh } from "./lib.mjs";
const theme = process.argv[2] ?? "light";
const out = process.argv[3] ?? "out";
const wait = Number(process.argv[4] ?? "55");
refresh();
const { browser, ctx } = await launch({ theme });
const page = await ctx.newPage();
const problems = [];
page.on("pageerror", (e) => problems.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") problems.push(m.text().slice(0, 300)); });
const { dialog, canvas } = await openWorkspace(page);
await page.waitForTimeout(wait * 1000);
await page.mouse.move(5, 5);
await dialog.screenshot({ path: `${out}/scene-normal-${theme}.png` });
await dialog.getByRole("button", { name: "Full size" }).click();
await dialog.getByRole("button", { name: "Normal size" }).waitFor();
await page.waitForTimeout(8000);
await page.mouse.move(5, 5);
await page.screenshot({ path: `${out}/scene-full-${theme}.png` });
console.log(JSON.stringify({ theme, dark: await page.evaluate(() => document.documentElement.classList.contains("dark")), canvas: await canvas.boundingBox(), problems }));
await browser.close();
