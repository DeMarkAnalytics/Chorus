// Control: frame rate of the same page with the workspace dialog closed (no scene), 10 s.
import { launch, BASE } from "./lib.mjs";
const dpr = Number(process.argv[2] ?? "1");
const { browser, ctx } = await launch({ dpr });
const page = await ctx.newPage();
await page.goto(`${BASE}/projects`, { waitUntil: "networkidle" });
await page.waitForTimeout(2000);
const r = await page.evaluate(() => new Promise((res) => {
  const s = [];
  const tick = (t) => { s.push(t); if (t - s[0] < 10000) requestAnimationFrame(tick); else {
    const d = s.slice(1).map((x, i) => x - s[i]).sort((a, b) => a - b);
    res({ fps: +((d.length * 1000) / (s[s.length - 1] - s[0])).toFixed(1), p95: +d[Math.floor(d.length * 0.95)].toFixed(1), max: +d[d.length - 1].toFixed(1), over33: d.filter((x) => x > 33.4).length });
  } };
  requestAnimationFrame(tick);
}));
console.log(JSON.stringify({ dpr, baselineNoScene: r }));
await browser.close();
