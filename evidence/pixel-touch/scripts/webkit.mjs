// Layout and tap in WebKit at the phone and tablet sizes (tech design, "Tests"). Playwright cannot send a real pinch
// to WebKit, so this covers what it can: where things are, what `touch-action` says, a tap on an agent, a tap on a
// button. Real pinching in Safari is for the device test before the merge.
// usage: node webkit.mjs
import { launch, openWorkspace, PROBE2, frame, state, touch, watchConsole, selected } from "./lib.mjs";
import { DEVICES } from "./touchlib.mjs";
import { writeFileSync } from "node:fs";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, tol = 0.6) => Math.abs(a - b) <= tol;
const results = [];
const check = (name, ok, detail = {}) => { results.push({ name, ok: !!ok, detail }); console.log(ok ? "PASS" : "FAIL", name, JSON.stringify(detail)); };
const realTags = (f) => f.nameTags.map((r, i) => ({ r, name: f.tagNames[i] })).filter((t) => t.name);

for (const [label, device, size] of [["phone", "phone", "normal"], ["tablet, full size", "tablet", "full"], ["tablet, normal size", "tablet", "normal"]]) {
  touch();
  const d = DEVICES[device];
  const { browser, ctx } = await launch({ engine: "webkit", dpr: d.dpr, viewport: d.viewport, mobile: true, size });
  await ctx.addInitScript(PROBE2);
  const page = await ctx.newPage();
  const errors = watchConsole(page);
  await page.evaluate(() => 0).catch(() => {});
  const { dialog } = await openWorkspace(page);
  await page.waitForTimeout(3000);
  await page.evaluate(() => {
    window.__tips = [];
    new MutationObserver(() => { for (const t of document.querySelectorAll('[role="tooltip"]')) window.__tips.push(t.textContent); }).observe(document.body, { childList: true, subtree: true });
  });
  const css = () => page.evaluate(() => {
    const box = document.querySelector('[data-slot="pixel-scene"]'), canvas = document.querySelector('[data-testid="pixel-canvas"]');
    return { touchAction: [getComputedStyle(box).touchAction, getComputedStyle(canvas).touchAction], coarse: matchMedia("(pointer: coarse)").matches, scrollW: document.documentElement.scrollWidth, innerW: innerWidth, ua: navigator.userAgent };
  });
  const st0 = await state(page);
  const c0 = await css();
  const b = st0.box;
  const full = label !== "tablet, normal size";
  check(`WebKit, ${label}: touch-action is ${full ? "none" : "pan-y"} on the scene box and the canvas with the whole scene showing`, c0.touchAction.join() === (full ? "none,none" : "pan-y,pan-y"), { ...c0, size: st0.size });
  const bs = st0.buttons.map((x) => x.box);
  check(`WebKit, ${label}: three buttons of 44 px, 8 px from the left and bottom edge of the scene, 6 px apart`, bs.length === 3 && bs.every((r) => near(r.w, 44) && near(r.h, 44) && near(r.x - b.x, 8)) && near(b.y + b.h - (bs[2].y + bs[2].h), 8) && near(bs[1].y - (bs[0].y + bs[0].h), 6) && near(bs[2].y - (bs[1].y + bs[1].h), 6), { buttons: bs, box: b });
  check(`WebKit, ${label}: the page is not wider than the window`, c0.scrollW <= c0.innerW, { scrollWidth: c0.scrollW, innerWidth: c0.innerW });
  await page.screenshot({ path: new URL(`out/webkit-${device}-${size}.png`, import.meta.url).pathname });
  // A tap on a name tag selects that agent.
  const f = await frame(page);
  const t = realTags(f).filter((x) => x.r[0] > 70 && x.r[2] < b.w - 10).sort((p, q) => p.r[1] - q.r[1])[0];
  await page.touchscreen.tap(b.x + (t.r[0] + t.r[2]) / 2, b.y + (t.r[1] + t.r[3]) / 2);
  await wait(900);
  const names = await selected(dialog).catch(() => []);
  check(`WebKit, ${label}: a tap on a name tag selects that agent`, names.length >= 1 && names.includes(t.name), { tapped: t.name, selected: names });
  const st1 = await state(page);
  if (full) {
    const p = st1.panel;
    const side = p && p.w < st1.box.w - 1 ? "right" : p ? "bottom" : null;
    const last = st1.buttons[2]?.box;
    check(`WebKit, ${label}: the details panel is ${label === "phone" ? "along the bottom, at most 45% of the window high, with the buttons 8 px above it" : "on the right, and the buttons stay at the bottom left"}`,
      label === "phone" ? side === "bottom" && p.h <= 0.45 * d.viewport.height + 0.5 && !!last && near(p.y - (last.y + last.h), 8) : side === "right" && !!last && near(st1.box.y + st1.box.h - (last.y + last.h), 8) && last.x + last.w < p.x,
      { side, panel: p, buttons: st1.buttons.map((x) => x.box), box: st1.box });
    await page.screenshot({ path: new URL(`out/webkit-${device}-${size}-details.png`, import.meta.url).pathname });
    await page.getByRole("button", { name: "Close details" }).click();
    await wait(400);
  }
  // A tap on Zoom in zooms, and opens no tooltip.
  const before = await state(page);
  const zin = before.buttons[0].box;
  await page.evaluate(() => { window.__tips = []; });
  await page.touchscreen.tap(zin.x + zin.w / 2, zin.y + zin.h / 2);
  await wait(900);
  const after = await state(page);
  const c1 = await css();
  const tips = await page.evaluate(() => window.__tips);
  check(`WebKit, ${label}: a tap on Zoom in zooms the scene and opens no tooltip`, after.buttons[1].disabled === "false" && before.buttons[1].disabled === "true" && tips.length === 0, { zoomOutDisabled: [before.buttons[1].disabled, after.buttons[1].disabled], tooltips: tips });
  check(`WebKit, ${label}: zoomed in, touch-action is none`, c1.touchAction.join() === "none,none", { touchAction: c1.touchAction });
  await page.screenshot({ path: new URL(`out/webkit-${device}-${size}-zoomed.png`, import.meta.url).pathname });
  check(`WebKit, ${label}: no console errors`, errors.length === 0, { errors });
  results.push({ env: { label, ua: c0.ua, coarse: c0.coarse, viewport: d.viewport, dpr: d.dpr } });
  await browser.close();
}
writeFileSync(new URL("out/webkit.json", import.meta.url).pathname, JSON.stringify(results, null, 1));
const failed = results.filter((r) => r.ok === false).length;
console.log(`\nwebkit: ${results.filter((r) => r.ok).length} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
