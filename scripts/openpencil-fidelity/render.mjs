import { createRequire } from "node:module";
import fs from "node:fs";
const require = createRequire("/workspace/wt-chorus-openpencil-spike/package.json");
const { chromium } = require("playwright");
const jobs = JSON.parse(process.argv[2]);
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const res = [];
for (const j of jobs) {
  const long = 1200, s = long / Math.max(j.tw, j.th);
  const w = Math.round(j.tw * s), h = Math.round(j.th * s);
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1300 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = [], ext = [], failed = [];
  page.on("request", (r) => { if (!r.url().startsWith("http://127.0.0.1")) ext.push(r.url().slice(0,140)); });
  page.on("requestfailed", (r) => failed.push(r.url().slice(0,140)));
  page.on("pageerror", (e) => errs.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  await page.goto(`http://127.0.0.1:8791/login/openpencil-spike?src=${encodeURIComponent(j.src)}&fit=${j.fit}&view=${j.view ?? ""}&page=${j.page ?? 0}&bg=${j.bgq ?? ""}&w=${w}&h=${h}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Load design.pen" }).click();
  try {
    await page.waitForFunction(() => window.__opSpike || window.__opSpikeError, null, { timeout: 240000 });
  } catch (e) { errs.push("timeout"); }
  const r = await page.evaluate(() => ({ m: window.__opSpike ?? null, err: window.__opSpikeError ?? null }));
  await page.waitForTimeout(500);
  const box = page.locator("canvas");
  if (await box.count()) await box.screenshot({ path: `/tmp/homer-fid-out/${j.name}-op.png` });
  res.push({ name: j.name, w, h, ...r, errs, ext: [...new Set(ext)], failed: [...new Set(failed)] });
  console.error(j.name, r.err ? "ERR " + r.err.slice(0, 200) : JSON.stringify(r.m));
  await ctx.close();
}
await browser.close();
fs.writeFileSync(process.argv[3] ?? "/tmp/homer-fid-out/results.json", JSON.stringify(res, null, 1));
