// A look at a build while it zooms, rests and is dragged. usage: PZP_BASE=... node look.mjs <tag> [dpr]
import { launch, openWorkspace, touch } from "./lib.mjs";
const [, , tag = "look", dprArg = "1"] = process.argv;
touch();
const { browser, ctx } = await launch({ dpr: +dprArg, viewport: { width: 1440, height: 900 }, size: "normal" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const { canvas } = await openWorkspace(page);
await page.waitForTimeout(3000);
const box = await canvas.boundingBox();
const cx = box.x + box.width * 0.45, cy = box.y + box.height * 0.5;
const shot = (name) => canvas.screenshot({ path: `out/${tag}-${name}.png` });
await shot("0-whole");
await page.mouse.move(cx, cy);
for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(16); }
await shot("1-zooming-in");
await page.waitForTimeout(600);
await shot("2-rest");
await page.mouse.down();
for (let i = 1; i <= 10; i++) { await page.mouse.move(cx - i * 30, cy - i * 12); await page.waitForTimeout(16); }
await shot("3-dragging");
await page.mouse.up();
await page.waitForTimeout(400);
await shot("4-drag-rest");
for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(16); }
await page.waitForTimeout(600);
await shot("5-limit-rest");
for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 240); await page.waitForTimeout(8); }
await shot("6-zooming-out-fast");
await page.waitForTimeout(600);
await shot("7-out-rest");
console.log(JSON.stringify({ errors }));
await browser.close();
