// Does a pick from the agent list always select? usage: PZP_BASE=... node pickloop.mjs <engine> <dpr> <size>
import { launch, openWorkspace, touch, selected, pick } from "./lib.mjs";
const [, , engine = "chromium", dpr = "1", size = "full"] = process.argv;
touch();
const { browser, ctx } = await launch({ engine, dpr: +dpr, viewport: size === "full" ? { width: 1920, height: 1080 } : { width: 1440, height: 900 }, size, reducedMotion: "reduce" });
const page = await ctx.newPage();
const { dialog, box } = await openWorkspace(page);
await page.waitForTimeout(4000);
const b = await box.boundingBox();
await page.mouse.move(b.x + b.width * 0.4, b.y + b.height * 0.5);
for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -100);
await page.waitForTimeout(800);
const names = ["Sable", "Orion", "Ember", "Sable", "Wren", "Tamsin", "Orion", "Onyx", "Fig", "Basil"];
let bad = 0;
for (const name of names) {
  const t0 = Date.now();
  let err = "";
  try { await pick(page, dialog, name); } catch (e) { err = String(e).slice(0, 120); }
  await page.waitForTimeout(500);
  const now = await selected(dialog).catch(() => []);
  const open = await page.getByRole("listbox").count();
  const ok = now.length === 1 && now[0] === name;
  if (!ok) bad++;
  console.log(`${ok ? "ok " : "BAD"} pick ${name}: selected ${JSON.stringify(now)}, list open ${open}, ${Date.now() - t0} ms ${err}`);
  if (open) await page.keyboard.press("Escape");
}
console.log(`${engine} dpr ${dpr} ${size}: ${names.length - bad} of ${names.length} picks selected`);
await browser.close();
