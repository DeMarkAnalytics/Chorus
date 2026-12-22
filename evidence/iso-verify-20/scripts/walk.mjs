// Walkers: move some agents to another zone and capture them mid-walk.
// usage: node walk.mjs burst <dpr>      — still frames of 5 walkers among 15 stationary agents
//        node walk.mjs video            — a 10 s page video with agents walking throughout
import { launch, openWorkspace, watchConsole, caption, touch, setStates, ping, BASELINE, rotated } from "./lib.mjs";
import { writeFileSync, mkdirSync, renameSync, readdirSync } from "node:fs";

const [, , mode = "burst", dprArg = "2"] = process.argv;
const WALKERS = { Atlas: "idle", Zed: "working", Kepler: "planning", Orion: "working", Sol: "waiting" };
setStates(BASELINE);
touch();

if (mode === "burst") {
  const dpr = Number(dprArg);
  const { browser, ctx } = await launch({ dpr });
  const page = await ctx.newPage();
  const log = watchConsole(page);
  const { dialog, canvas } = await openWorkspace(page);
  await page.waitForTimeout(6000);
  mkdirSync("out/walk", { recursive: true });
  await canvas.screenshot({ path: "out/walk/before.png" });
  setStates({ ...BASELINE, ...WALKERS });
  await ping(ctx);
  const t0 = Date.now();
  const frames = [];
  await page.waitForTimeout(1300);
  for (let i = 0; i < 24; i++) {
    const at = Date.now() - t0;
    const path = `out/walk/f${String(i).padStart(2, "0")}.png`;
    await canvas.screenshot({ path });
    frames.push({ path, ms: at });
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(4000);
  await canvas.screenshot({ path: "out/walk/after.png" });
  writeFileSync("out/walk/frames.json", JSON.stringify({ dpr, walkers: WALKERS, caption: await caption(dialog), frames, console: log }, null, 2));
  console.log(JSON.stringify({ caption: await caption(dialog), frames: frames.length, span: frames.at(-1).ms - frames[0].ms, console: log }));
  await browser.close();
} else {
  mkdirSync("out/video", { recursive: true });
  const { browser, ctx } = await launch({ dpr: 1, viewport: { width: 1000, height: 760 }, recordVideo: { dir: "out/video", size: { width: 1000, height: 760 } } });
  const page = await ctx.newPage();
  const log = watchConsole(page);
  const { dialog } = await openWorkspace(page);
  await page.waitForTimeout(5000);
  // Every agent changes zone every 3.5 s, so walks overlap for the whole capture.
  const marks = [];
  const t0 = Date.now();
  for (let shift = 1; shift <= 4; shift++) {
    setStates(rotated(shift));
    await ping(ctx);
    marks.push({ shift, ms: Date.now() - t0 });
    await page.waitForTimeout(3500);
  }
  await page.waitForTimeout(1500);
  const cap = await caption(dialog);
  await ctx.close();
  const file = readdirSync("out/video").find((f) => f.endsWith(".webm") && f !== "walk-10s.webm");
  if (file) renameSync(`out/video/${file}`, "out/video/walk-page.webm");
  console.log(JSON.stringify({ caption: cap, marks, console: log, file }));
  await browser.close();
  setStates(BASELINE);
}
