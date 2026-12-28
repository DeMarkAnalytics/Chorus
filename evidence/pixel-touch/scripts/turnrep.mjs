// Repeat of one step of the checks: zoomed in on a phone with an agent selected, the device is turned. Samples where
// the selected agent's ring and tag are at several times after the turn.
import { open, tap, drag, pinch, frame, camera, state, DEVICES } from "./touchlib.mjs";
import { selected, pick } from "./lib.mjs";
const [, , start = "phone", rounds = "6", byName = ""] = process.argv;
const other = start === "phone" ? "sideways" : "phone";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const realTags = (f) => f.nameTags.map((r, i) => ({ r, name: f.tagNames[i] })).filter((t) => t.name);
const s = await open(start, { size: "full" });
const { page, cdp, dialog } = s;
const ref = await frame(page);
let b = (await state(page)).box;
await pinch(cdp, { x: b.x + b.w * 0.55, y: b.y + b.h * 0.5 }, 60, 300);
await pinch(cdp, { x: b.x + b.w * 0.55, y: b.y + b.h * 0.5 }, 60, 110);
const inView = (fr) => realTags(fr).filter((t) => t.r[0] > 70 && t.r[2] < b.w - 8 && t.r[1] > 30 && t.r[3] < b.h - 8);
let visible = inView(await frame(page));
for (let i = 0; i < 12 && visible.length === 0; i++) {
  const m = { x: b.x + b.w * 0.6, y: b.y + b.h * 0.5 };
  await drag(cdp, m, { x: m.x + (i % 4 < 2 ? -110 : 110), y: m.y + (i < 6 ? -140 : 140) });
  visible = inView(await frame(page));
}
const target = [...visible].sort((p, q) => q.r[3] - p.r[3])[0];
await tap(cdp, { x: b.x + (target.r[0] + target.r[2]) / 2, y: b.y + (target.r[1] + target.r[3]) / 2 });
if (byName) await pick(page, dialog, byName);
await wait(800);
const who = (await selected(dialog))[0];
console.log("selected", who, "tapped", target.name);
const look = async (label) => {
  const st = await state(page);
  const f = await frame(page, { settle: 0 });
  const t = realTags(f).find((x) => x.name === who);
  const ring = f.rings.filter((e) => e[3] === "#ffd54a").map((e) => e.slice(0, 3).map((v) => Math.round(v)));
  const p = st.panel;
  const side = p && p.w < st.box.w - 1 ? "right" : p ? "bottom" : null;
  const open = { right: side === "right" ? p.x - st.box.x : st.box.w, bottom: side === "bottom" ? p.y - st.box.y : st.box.h };
  const c = camera(ref, f);
  const ok = !!t && t.r[0] >= -0.5 && t.r[1] >= -0.5 && t.r[2] <= open.right + 0.5 && t.r[3] <= open.bottom + 0.5;
  console.log(` ${label} ${ok ? "ok " : "OUT"} tag ${t ? t.r.map((v) => Math.round(v)) : "-"} ring ${JSON.stringify(ring)} open ${Math.round(open.right)}x${Math.round(open.bottom)} box ${Math.round(st.box.w)}x${Math.round(st.box.h)} scale ${c?.a?.toFixed(3)} load ${(await import("node:fs")).readFileSync("/proc/loadavg", "utf8").split(" ")[0]}`);
  return ok;
};
await look("before");
let bad = 0;
for (let i = 0; i < +rounds; i++) {
  const to = i % 2 === 0 ? other : start;
  await page.setViewportSize(DEVICES[to].viewport);
  console.log(`round ${i}: turned to ${to}`);
  const t0 = Date.now();
  let last = false;
  for (const at of [150, 300, 450, 600, 800, 1200, 2500]) { await wait(Math.max(0, at - (Date.now() - t0))); last = await look(`+${Date.now() - t0}ms`); }
  if (!last) { bad++; await page.screenshot({ path: `out/turnrep-${start}-${i}.png` }); }
}
console.log("rounds not in view at the end:", bad);
await s.browser.close();
