// A recording of the wandering at full size: a video of the page, and canvas frames for an animation.
// usage: node record.mjs <light|dark> <outdir> [seconds] [everyMs]
import { mkdirSync, renameSync, readdirSync } from "node:fs";
import { launch, openWorkspace, refresh } from "./lib.mjs";
const theme = process.argv[2] ?? "light";
const out = process.argv[3] ?? "out";
const seconds = Number(process.argv[4] ?? "90");
const every = Number(process.argv[5] ?? "400");
mkdirSync(`${out}/frames-${theme}`, { recursive: true });
refresh();
const viewport = { width: 1280, height: 800 };
const { browser, ctx } = await launch({ theme, viewport, video: `${out}/video-${theme}` });
const page = await ctx.newPage();
const { dialog, canvas } = await openWorkspace(page);
await dialog.getByRole("button", { name: "Full size" }).click();
await dialog.getByRole("button", { name: "Normal size" }).waitFor();
await page.mouse.move(5, 5);
const start = Date.now();
const times = [];
for (let i = 0; Date.now() - start < seconds * 1000; i++) {
  const due = start + i * every;
  if (Date.now() < due) await page.waitForTimeout(due - Date.now());
  times.push(Date.now() - start);
  await canvas.screenshot({ path: `${out}/frames-${theme}/f${String(i).padStart(4, "0")}.png` });
}
console.log(JSON.stringify({ theme, frames: times.length, lastMs: times.at(-1), box: await canvas.boundingBox() }));
await ctx.close();
await browser.close();
const [file] = readdirSync(`${out}/video-${theme}`);
renameSync(`${out}/video-${theme}/${file}`, `${out}/wander-${theme}.webm`);
