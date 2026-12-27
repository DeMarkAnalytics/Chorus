// Which events a canvas gets for a right drag where the left button goes down during it and comes up last. usage: node chorddbg.mjs <chromium|firefox>
import { launch, openWorkspace } from "./lib.mjs";
const engine = process.argv[2] ?? "chromium";
const { browser, ctx } = await launch({ engine, size: "full", viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
const page = await ctx.newPage();
const { box } = await openWorkspace(page);
await page.waitForTimeout(3000);
const b = await box.boundingBox();
const x = b.x + b.width * 0.45, y = b.y + b.height * 0.5;
await page.mouse.move(x, y);
for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(70); }
await page.waitForTimeout(600);
await page.evaluate(() => {
  window.__log = [];
  const c = document.querySelector('[data-testid="pixel-canvas"]');
  for (const t of ["pointerdown", "pointermove", "pointerup", "pointercancel", "gotpointercapture", "lostpointercapture", "mousedown", "mouseup", "click", "auxclick", "contextmenu"])
    document.addEventListener(t, (e) => window.__log.push(`${t} b${e.button} bs${e.buttons} id${e.pointerId ?? "-"} ${e.target === c ? "canvas" : e.target.tagName} cap${c.hasPointerCapture?.(1) ? 1 : 0} cur:${c.style.cursor}`), true);
});
const mark = (s) => page.evaluate((s) => window.__log.push(`-- ${s}`), s);
await mark("right down"); await page.mouse.down({ button: "right" });
await mark("move 30"); await page.mouse.move(x + 30, y, { steps: 3 });
await mark("left down"); await page.mouse.down({ button: "left" });
await mark("move 20 with both"); await page.mouse.move(x + 50, y, { steps: 2 });
await mark("right up"); await page.mouse.up({ button: "right" });
await page.waitForTimeout(300);
await mark("move 4 with left"); await page.mouse.move(x + 50, y + 4, { steps: 2 });
await mark("left up"); await page.mouse.up({ button: "left" });
await page.waitForTimeout(300);
console.log((await page.evaluate(() => window.__log)).join("\n"));
await browser.close();
