// Baseline for the proof: how much does the scene differ from itself when it is moved by whole pixels?
// Drawn directly, the browser rasterises every edge again at the new place; from kept pictures, pixels are copied.
// usage: PZP_BASE=... node proof2.mjs <dpr>
import { launch, openWorkspace, sql, touch } from "./lib.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
const dpr = Number(process.argv[2] ?? 1);
mkdirSync("out/proof", { recursive: true });
async function session(direct) {
  touch();
  const { browser, ctx } = await launch({ dpr, viewport: { width: 1920, height: 1080 }, size: "full", reducedMotion: "reduce" });
  await ctx.addInitScript((direct) => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...a) { if (direct && window.__zoomed && !this.isConnected && a[0] === "2d") return null; return get.apply(this, a); };
  }, direct);
  const page = await ctx.newPage();
  const { canvas, box } = await openWorkspace(page);
  await page.waitForTimeout(5000);
  const b = await box.boundingBox();
  await page.evaluate(() => { window.__zoomed = true; });
  const wheel = async (fx, fy, n) => { await page.mouse.move(b.x + b.width * fx, b.y + b.height * fy); for (let i = 0; i < n; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(30); } };
  await wheel(0.45, 0.5, 2); await wheel(0.3, 0.45, 4);
  await page.waitForTimeout(1500);
  const shot = async (name) => { await page.waitForTimeout(1200); const d = await canvas.evaluate((c) => c.toDataURL("image/png")); writeFileSync(`out/proof/self-dpr${dpr}-${direct ? "direct" : "pictures"}-${name}.png`, Buffer.from(d.split(",")[1], "base64")); };
  await shot("a");
  const x = b.x + b.width * 0.5, y = b.y + b.height * 0.5;
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 8; i++) { await page.mouse.move(x - (37 * i) / 8 - (i < 8 ? 0.3 : 0), y - (23 * i) / 8); await page.waitForTimeout(20); }
  await page.mouse.move(x - 37, y - 23); await page.mouse.up();
  await shot("b");
  await browser.close();
}
await session(true);
await session(false);
