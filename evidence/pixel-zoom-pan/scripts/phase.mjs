// Which frames of the steady zoom cycle are long: frame time by place in the cycle of 90 frames.
import { launch, openWorkspace, touch } from "./lib.mjs";
const dpr = Number(process.argv[2] ?? 2);
touch();
const { browser, ctx } = await launch({ dpr, viewport: { width: 1920, height: 1080 }, size: "full" });
await ctx.addInitScript(() => {
  const m = (window.__x = { input: null, n: 0, rows: [], last: 0, pictures: 0 });
  const raf = window.requestAnimationFrame.bind(window);
  const tick = (t) => { if (m.input) { m.rows.push([m.n % 90, t - m.last, m.pictures]); m.pictures = 0; m.input(m.n++); } m.last = t; raf(tick); };
  raf(tick);
  const create = document.createElement.bind(document);
  document.createElement = (tag, ...rest) => { const el = create(tag, ...rest); if (String(tag).toLowerCase() === "canvas") { m.pictures++; const at = m.n % 90; (m.made ??= []).push([at, el, new Error().stack.split("\n").slice(2, 6).map((l) => l.replace(/^.*\/([^/]+:\d+:\d+)\)?$/, "$1")).join(" < "), m.n]); } return el; };
});
const page = await ctx.newPage();
await openWorkspace(page);
await page.waitForTimeout(6000);
await page.evaluate(() => {
  const m = window.__x; m.n = 0;
  const box = document.querySelector('[data-slot="pixel-scene"]'), r = box.getBoundingClientRect();
  m.input = (n) => box.dispatchEvent(new WheelEvent("wheel", { deltaY: Math.floor(n / 45) % 2 === 0 ? -11 : 11, clientX: r.left + r.width * 0.45, clientY: r.top + r.height * 0.5, bubbles: true, cancelable: true }));
});
await page.waitForTimeout(12000);
const rows = await page.evaluate(() => window.__x.rows.slice(90));
const by = Array.from({ length: 90 }, () => ({ ms: [], made: 0 }));
for (const [i, ms, made] of rows) { by[i].ms.push(ms); by[i].made += made; }
const med = (l) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)] ?? 0;
console.log(`dpr ${dpr}: ${rows.length} frames, ${(rows.length * 1000 / rows.reduce((a, r) => a + r[1], 0)).toFixed(1)} fps; median frame ms by place in the cycle (canvases made there per cycle)`);
let line = "";
by.forEach((b, i) => { line += `${String(i).padStart(2)}:${med(b.ms).toFixed(0).padStart(3)}${b.made ? `(${(b.made / Math.max(1, b.ms.length)).toFixed(0)})` : ""} `; if (i % 15 === 14) { console.log(line); line = ""; } });
const sizes = await page.evaluate(() => { const by = {}; for (const [at, el] of window.__x.made ?? []) { const k = `${at}: ${el.width}x${el.height}`; by[k] = (by[k] ?? 0) + 1; } return by; });
console.log(Object.entries(sizes).sort((a, b) => parseInt(a[0]) - parseInt(b[0])).map(([k, n]) => `${k} (${n})`).join("\n"));
console.log((await page.evaluate(() => (window.__x.made ?? []).filter(([, el]) => el.width > 2000).map(([at, , stack, n]) => `n ${n} (place ${at}): ${stack}`))).join("\n"));
await browser.close();
