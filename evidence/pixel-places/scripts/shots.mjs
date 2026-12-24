// Scene screenshots at normal and full size. usage: node shots.mjs <light|dark> <dpr>
import { launch, openWorkspace, touch } from "./lib.mjs";

const [, , theme = "light", dprArg = "1"] = process.argv;
const dpr = Number(dprArg);
touch();
const { browser, ctx } = await launch({ dpr, theme, viewport: { width: 1600, height: 1000 } });
const page = await ctx.newPage();
const errors = [];
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(m.text().slice(0, 200)); });
const { dialog, canvas } = await openWorkspace(page);
// The scene has drawn its sprites once every image under /iso/ has arrived.
await page.waitForLoadState("networkidle");
await page.waitForTimeout(3000);
const tag = `${theme}-${dpr}x`;
const info = async () => ({ dark: await page.evaluate(() => document.documentElement.classList.contains("dark")), dpr: await page.evaluate(() => devicePixelRatio), canvas: await canvas.boundingBox() });
console.log("normal", JSON.stringify(await info()));
await dialog.screenshot({ path: `out/app-${tag}-normal.png` });
await canvas.screenshot({ path: `out/app-${tag}-normal-canvas.png` });
await dialog.getByRole("button", { name: "Full size" }).click();
await dialog.getByRole("button", { name: "Normal size" }).waitFor();
await page.waitForLoadState("networkidle");
await page.waitForTimeout(3000);
console.log("full", JSON.stringify(await info()));
await page.screenshot({ path: `out/app-${tag}-full.png` });
await canvas.screenshot({ path: `out/app-${tag}-full-canvas.png` });
console.log("console", JSON.stringify(errors));
await browser.close();
