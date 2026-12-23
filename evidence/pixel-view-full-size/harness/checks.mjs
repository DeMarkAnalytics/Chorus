// AC-2, AC-3, AC-4 in the built app, with scrollbars that take layout space. usage: node checks.mjs [section...]
import { launch, openWorkspace, boxes, touch, BASE, SIZE_KEY, sql } from "./lib.mjs";
import { writeFileSync } from "node:fs";

const only = process.argv.slice(2);
const results = [];
let section = "";
function check(name, ok, detail = "") {
  results.push({ section, name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} [${section}] ${name}${detail ? ` — ${detail}` : ""}`);
}
const run = async (name, fn) => {
  if (only.length && !only.includes(name)) return;
  section = name;
  touch();
  try { await fn(); } catch (e) { check("section ran without an error", false, String(e).slice(0, 400)); }
};
const stored = (page) => page.evaluate((k) => localStorage.getItem(k), SIZE_KEY);
const size = (page) => page.evaluate(() => document.querySelector('[role="dialog"]')?.getAttribute("data-size") ?? null);
const regions = (dialog) => dialog.getByRole("region", { name: "Agent activity" });
const names = (dialog) => regions(dialog).locator("h3").allInnerTexts();
const sizeButton = (dialog) => dialog.getByRole("button", { name: /^(Full size|Normal size)$/ });
const same = (a, b) => a.w === b.w && a.h === b.h;
const sameBox = (a, b) => same(a, b) && a.x === b.x && a.y === b.y;
const fmt = (b) => (b ? `${b.w}x${b.h}@${b.x},${b.y}` : "none");
async function pick(page, dialog, name) {
  await dialog.getByRole("combobox", { name: "Inspect agent" }).click();
  await page.getByRole("option", { name, exact: true }).click();
  await page.waitForTimeout(400);
}
/**
 * Select several agents with one click. At desktop scale no two agents overlap, so the browser is shrunk to phone
 * size, where the minimum click targets do, clicked there, and resized back: the selection is kept across a resize.
 */
async function pickSeveral(page, dialog, want, back, at = { width: 320, height: 700 }) {
  await page.setViewportSize(at);
  await page.waitForTimeout(1200);
  const canvas = dialog.locator('[data-testid="pixel-canvas"]');
  // At normal size a selection scrolls the window, which moves the scene: go back to the top before each click.
  const toTop = () => page.evaluate(() => { document.querySelector('[role="dialog"]').scrollTop = 0; });
  await toTop();
  // Clickable points, found in the page with synthetic mouse moves; the clicks themselves are real.
  const points = await canvas.evaluate((c) => {
    const b = c.getBoundingClientRect();
    const out = [];
    for (let y = b.top + 4; y < b.bottom - 4; y += 4) for (let x = b.left + 4; x < b.right - 4; x += 4) {
      c.dispatchEvent(new MouseEvent("mousemove", { clientX: x, clientY: y, bubbles: true }));
      if (c.style.cursor === "pointer") out.push([x, y]);
    }
    return out;
  });
  let best = { n: 0, at: null };
  for (const [x, y] of points) {
    await toTop();
    await page.mouse.click(x, y);
    const n = await regions(dialog).count();
    if (n > best.n) best = { n, at: [x, y] };
    if (n >= want) break;
  }
  if (best.at) {
    await toTop();
    await page.mouse.click(...best.at);
  }
  if (back) await page.setViewportSize(back);
  await page.waitForTimeout(1200);
  return regions(dialog).count();
}

await run("size-button", async () => {
  const { browser, ctx } = await launch({ viewport: { width: 1440, height: 900 }, size: null });
  const page = await ctx.newPage();
  const { dialog, canvas } = await openWorkspace(page);
  await page.waitForTimeout(3000);
  check("opens at normal size with nothing stored", (await size(page)) === "normal" && (await stored(page)) === null, `size=${await size(page)} stored=${await stored(page)}`);
  check("button reads Full size", (await sizeButton(dialog).innerText()).trim() === "Full size");
  // Pick a project scope, select an agent, and mark the canvas node so a remount would show.
  await dialog.getByRole("combobox", { name: "Workspace scope" }).click();
  await page.getByRole("option", { name: "Pixel check project" }).click();
  await page.waitForTimeout(2500);
  const titleBefore = await dialog.getByRole("heading", { level: 2 }).first().innerText();
  const count = await dialog.locator("span.pointer-events-none").first().innerText();
  await pick(page, dialog, "Juno");
  await canvas.evaluate((c) => { c.__mark = "kept"; });
  const before = await names(dialog);
  // Keyboard: Tab to the button from the scope list, then Enter.
  await dialog.getByRole("combobox", { name: "Workspace scope" }).focus();
  await page.keyboard.press("Tab");
  const onButton = await page.evaluate(() => document.activeElement?.textContent?.trim());
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  const b = await boxes(page);
  check("Tab reaches the button and Enter switches to full size", onButton === "Full size" && b.size === "full" && b.dialog.w === 1440 && b.dialog.h === 900, `focused="${onButton}" window=${fmt(b.dialog)}`);
  check("the choice is stored", (await stored(page)) === "full");
  check("button now reads Normal size and still has focus", (await page.evaluate(() => document.activeElement?.textContent?.trim())) === "Normal size");
  check("scope kept across the switch", (await dialog.getByRole("heading", { level: 2 }).first().innerText()) === titleBefore && titleBefore.startsWith("Pixel check project"), titleBefore);
  check("selected agent kept across the switch", JSON.stringify(await names(dialog)) === JSON.stringify(before) && before.length === 1, before.join(","));
  check("same canvas element after the switch (scene not remounted)", (await canvas.evaluate((c) => c.__mark)) === "kept");
  check("agent count unchanged", (await dialog.locator("span.pointer-events-none").first().innerText()) === count, count);
  await page.keyboard.press("Space");
  await page.waitForTimeout(800);
  check("Space switches back to normal size and stores it", (await size(page)) === "normal" && (await stored(page)) === "normal");
  check("same canvas element after switching back", (await canvas.evaluate((c) => c.__mark)) === "kept");
  // Mouse, then reload.
  await sizeButton(dialog).click();
  await page.waitForTimeout(500);
  check("a mouse click switches to full size", (await size(page)) === "full" && (await stored(page)) === "full");
  await page.reload({ waitUntil: "networkidle" });
  await openWorkspace(page, { goto: false });
  await page.waitForTimeout(1500);
  const r = await boxes(page);
  check("after a reload the view opens at full size", r.size === "full" && r.dialog.w === 1440 && r.dialog.h === 900, fmt(r.dialog));
  await sizeButton(page.getByRole("dialog")).click();
  await page.reload({ waitUntil: "networkidle" });
  await openWorkspace(page, { goto: false });
  await page.waitForTimeout(1500);
  check("and at normal size after switching back and reloading", (await size(page)) === "normal");
  await browser.close();
});

await run("storage-throws", async () => {
  const { browser, ctx } = await launch({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((key) => {
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
    window.__threw = { get: 0, set: 0 };
    Storage.prototype.getItem = function (k) { if (k === key) { window.__threw.get++; throw new DOMException("blocked", "SecurityError"); } return get.call(this, k); };
    Storage.prototype.setItem = function (k, v) { if (k === key) { window.__threw.set++; throw new DOMException("blocked", "SecurityError"); } return set.call(this, k, v); };
  }, SIZE_KEY);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const { dialog } = await openWorkspace(page);
  await page.waitForTimeout(2000);
  check("opens at normal size when storage throws on read", (await size(page)) === "normal");
  await sizeButton(dialog).click();
  await page.waitForTimeout(500);
  const b = await boxes(page);
  check("the button still switches to full size", b.size === "full" && b.dialog.w === 1440 && b.dialog.h === 900);
  await sizeButton(dialog).click();
  await page.waitForTimeout(500);
  check("and back to normal size", (await size(page)) === "normal");
  const threw = await page.evaluate(() => window.__threw);
  check("storage did throw on read and on both writes, with no page error", threw.get >= 1 && threw.set === 2 && errors.length === 0, `${JSON.stringify(threw)} errors=${errors.length}`);
  await browser.close();
});

await run("esc-focus", async () => {
  const active = (page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
  for (const s of ["normal", "full"]) for (const how of ["mouse", "keyboard"]) {
    const { browser, ctx } = await launch({ viewport: { width: 1440, height: 900 }, size: s });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/projects`, { waitUntil: "networkidle" });
    const pill = page.getByRole("button", { name: "Online agents — open details" });
    const open = page.getByRole("button", { name: "Open pixel workspace" });
    if (how === "mouse") { await pill.click(); await open.click(); } else { await pill.focus(); await page.keyboard.press("Enter"); await open.focus(); await page.keyboard.press("Enter"); }
    const dialog = page.getByRole("dialog", { name: /Workspace$/ });
    await dialog.waitFor();
    await page.waitForTimeout(1500);
    const inside = await page.evaluate(() => document.querySelector('[role="dialog"]').contains(document.activeElement));
    if (s === "full") { await pick(page, dialog, "Juno"); await dialog.getByRole("button", { name: "Close details" }).focus(); }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForTimeout(400);
    const after = await active(page);
    check(`${s} size, opened by ${how}: Esc closes the view${s === "full" ? " (from the details panel)" : ""} and focus returns to the control that opened it`, inside && (await page.getByRole("dialog").count()) === 0 && after === "Online agents — open details", `focus after close: ${after}`);
    await browser.close();
  }
});

await run("notices", async () => {
  // Fallback notice: the scene's canvas gets no 2D context, the real "canvas" trigger.
  let { browser, ctx } = await launch({ viewport: { width: 1440, height: 900 }, size: "normal" });
  await ctx.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...a) { return this.dataset.testid === "pixel-canvas" ? null : get.apply(this, a); };
  });
  let page = await ctx.newPage();
  let { dialog } = await openWorkspace(page, { expectCanvas: false });
  await page.waitForTimeout(2000);
  const text = "Showing the flat view: this browser cannot draw the isometric scene.";
  const seen = async () => (await dialog.getByRole("status").filter({ hasText: text }).count()) === 1 && (await dialog.getByRole("status").filter({ hasText: text }).isVisible());
  check("fallback notice shows at normal size, above the flat view", (await seen()) && (await dialog.getByTestId("pixel-flat-scene").isVisible()));
  await sizeButton(dialog).click();
  await page.waitForTimeout(500);
  const b = await boxes(page);
  check("fallback notice shows at full size, inside the window", (await seen()) && b.size === "full" && !b.dialogScroll.scrolls);
  await browser.close();

  // Refresh message: the roster request fails after the first load; the view rechecks every 30 s.
  ({ browser, ctx } = await launch({ viewport: { width: 1440, height: 900 }, size: "normal" }));
  page = await ctx.newPage();
  ({ dialog } = await openWorkspace(page));
  await page.waitForTimeout(2000);
  await page.route("**/*", (route) => (route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort() : route.continue()));
  const msg = dialog.getByRole("status").filter({ hasText: "Could not refresh workspace activity." });
  await msg.waitFor({ timeout: 45_000 });
  const n = await boxes(page);
  check("refresh message shows at normal size without scrolling, scene still whole", (await msg.isVisible()) && !n.dialogScroll.scrolls && n.canvas.y + n.canvas.h <= n.area.y + n.area.h, `canvas ${fmt(n.canvas)}`);
  await sizeButton(dialog).click();
  await page.waitForTimeout(600);
  const f = await boxes(page);
  const m = await msg.boundingBox();
  check("refresh message shows at full size, inside the window", (await msg.isVisible()) && m.y + m.height <= 900 && f.size === "full" && !f.dialogScroll.scrolls, `message bottom ${m.y + m.height}`);
  await browser.close();
});

await run("details", async () => {
  // Normal size.
  let { browser, ctx } = await launch({ viewport: { width: 1440, height: 900 }, size: "normal" });
  let page = await ctx.newPage();
  let { dialog } = await openWorkspace(page);
  await page.waitForTimeout(3000);
  const gutter = await page.evaluate(() => { const d = document.querySelector('[role="dialog"]'); return d.offsetWidth - d.clientWidth - 2; });
  check("this browser's scrollbars take layout space", gutter > 0, `gutter ${gutter}px in total`);
  const n0 = await boxes(page);
  await pick(page, dialog, "Juno");
  const n1 = await boxes(page);
  const reg = await regions(dialog).first().boundingBox();
  check("normal: details are below the scene", reg.y >= n1.area.y + n1.area.h, `details top ${reg.y}, scene bottom ${n1.area.y + n1.area.h}`);
  check("normal: no panel and no close button", n1.panel === null && (await dialog.getByRole("button", { name: "Close details" }).count()) === 0);
  check("normal: selecting an agent does not change the scene's size", same(n0.canvas, n1.canvas) && same(n0.area, n1.area) && n0.canvas.x === n1.canvas.x, `${fmt(n0.canvas)} -> ${fmt(n1.canvas)}`);
  check("normal: the window scrolls for the details, and a scrollbar shows", n1.dialogScroll.scrolls && !n0.dialogScroll.scrolls, `scroll height ${n1.dialogScroll.scrollH} > ${n1.dialogScroll.clientH}`);
  check("normal: the window's own size is unchanged", sameBox(n0.dialog, n1.dialog));
  check("normal: the details are scrolled into view", reg.y + reg.height <= n1.dialog.y + n1.dialog.h && reg.y >= n1.dialog.y, `details ${reg.y}..${reg.y + reg.height}, window bottom ${n1.dialog.y + n1.dialog.h}`);
  // Grow the selection with one click at normal size. No two agents overlap in a wide window, so this uses the
  // narrowest browser that is not phone size, where the minimum click targets do, then goes back to 1440 x 900.
  const several = await pickSeveral(page, dialog, 3, null, { width: 640, height: 720 });
  const g = await boxes(page);
  const regs = await regions(dialog).all();
  const firstReg = await regs[0].boundingBox();
  const lastReg = await regs[regs.length - 1].boundingBox();
  check("normal, 640x720: the window is at normal size, not the phone layout", g.size === "normal" && g.panel === null, `size ${g.size}, window ${fmt(g.dialog)}`);
  check("normal: after the selection grows the details are still in view", several >= 2 && firstReg.y >= g.dialog.y && lastReg.y + lastReg.height <= g.dialog.y + g.dialog.h + 0.5, `${several} agents, details ${firstReg.y}..${lastReg.y + lastReg.height}, window ${g.dialog.y}..${g.dialog.y + g.dialog.h}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(1200);
  const n2 = await boxes(page);
  check("normal: several selected agents all appear", several >= 2 && (await regions(dialog).count()) === several, `${several} agents: ${(await names(dialog)).join(", ")}`);
  check("normal: the scene's size is still unchanged", same(n0.canvas, n2.canvas) && n0.canvas.x === n2.canvas.x, fmt(n2.canvas));
  // Switch to full size with the selection: the same agents move into the panel.
  const picked = await names(dialog);
  await sizeButton(dialog).click();
  await page.waitForTimeout(800);
  check("the same agents are listed in the panel after switching to full size", JSON.stringify(await dialog.locator("aside").getByRole("region").locator("h3").allInnerTexts()) === JSON.stringify(picked), picked.join(", "));
  // And back: a switch of size is not a selection, so the window does not scroll away from the button just pressed.
  await sizeButton(dialog).click();
  await page.waitForTimeout(800);
  const back = await boxes(page);
  const btn = await sizeButton(dialog).boundingBox();
  const top = await page.evaluate(() => document.querySelector('[role="dialog"]').scrollTop);
  check("back at normal size the window stays at its top, with the size button in view", back.size === "normal" && top === 0 && btn.y >= back.dialog.y && btn.y + btn.height <= back.dialog.y + back.dialog.h, `scroll top ${top}, button ${btn.y}..${btn.y + btn.height}`);
  check("back at normal size the same agents are below the scene, and the window scrolls to them", JSON.stringify(await names(dialog)) === JSON.stringify(picked) && back.panel === null && back.dialogScroll.scrolls, `scroll height ${back.dialogScroll.scrollH} > ${back.dialogScroll.clientH}`);
  await browser.close();

  // Full size.
  for (const [width, height] of [[1440, 900], [1920, 1080]]) {
    ({ browser, ctx } = await launch({ viewport: { width, height }, size: "full" }));
    page = await ctx.newPage();
    ({ dialog } = await openWorkspace(page));
    await page.waitForTimeout(3000);
    const f0 = await boxes(page);
    await pick(page, dialog, "Juno");
    const f1 = await boxes(page);
    const p = f1.panel;
    check(`full ${width}x${height}: details open in a panel over the right side of the scene`, p && Math.abs(p.x + p.w - (f1.area.x + f1.area.w - 1)) < 0.6 && p.w === 320 && p.y === f1.area.y + 1 && p.h === f1.area.h - 2 && p.x < f1.canvas.x + f1.canvas.w, `panel ${fmt(p)}, scene area ${fmt(f1.area)}`);
    check(`full ${width}x${height}: opening the panel does not resize or move the scene`, sameBox(f0.canvas, f1.canvas) && sameBox(f0.area, f1.area) && sameBox(f0.dialog, f1.dialog), `${fmt(f0.canvas)} -> ${fmt(f1.canvas)}`);
    check(`full ${width}x${height}: the window does not scroll`, !f1.dialogScroll.scrolls);
    await dialog.getByRole("button", { name: "Close details" }).click();
    await page.waitForTimeout(400);
    const f2 = await boxes(page);
    check(`full ${width}x${height}: the close button clears the selection`, f2.panel === null && (await regions(dialog).count()) === 0 && (await dialog.getByRole("combobox", { name: "Inspect agent" }).innerText()).trim() === "Inspect agent");
    check(`full ${width}x${height}: closing the panel does not resize or move the scene`, sameBox(f0.canvas, f2.canvas) && sameBox(f0.area, f2.area), fmt(f2.canvas));
    check(`full ${width}x${height}: focus moves to the agent list, and the view stays open`, (await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === "Inspect agent" && (await dialog.count()) === 1);
    await browser.close();
  }

  // Full size, a short window, several agents: the panel scrolls by itself.
  // Longer activity text for the desk agents, so a handful of entries is taller than the panel.
  const reasons = sql(`SELECT a.name || '|' || coalesce(s."reportedActivityReason", '') FROM "AgentSession" s JOIN "Agent" a ON a.uuid = s."agentUuid";`).trim().split("\n").map((l) => l.split("|"));
  sql(`UPDATE "AgentSession" SET "reportedActivityReason" = 'Working through the review comments on the pull request, one file at a time, and running the checks again after each change.' WHERE "reportedActivity" = 'working';`);
  ({ browser, ctx } = await launch({ viewport: { width: 1000, height: 520 }, size: "full" }));
  page = await ctx.newPage();
  ({ dialog } = await openWorkspace(page));
  await page.waitForTimeout(3000);
  const s0 = await boxes(page);
  const count = await pickSeveral(page, dialog, 5, { width: 1000, height: 520 });
  const s1 = await boxes(page);
  const list = dialog.locator("aside > div").nth(1);
  const sc = await list.evaluate((el) => ({ scrollH: el.scrollHeight, clientH: el.clientHeight }));
  check("full, short window: several selected agents all appear in the one panel", count >= 3, `${count} agents: ${(await names(dialog)).join(", ")}`);
  check("full, short window: the panel's list is taller than the panel", sc.scrollH > sc.clientH, `${sc.scrollH} > ${sc.clientH}`);
  const lastBefore = await regions(dialog).last().boundingBox();
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(200);
  const lastAfter = await regions(dialog).last().boundingBox();
  const s2 = await boxes(page);
  check("full, short window: the panel scrolls by itself to its last agent", lastAfter.y < lastBefore.y && lastAfter.y + lastAfter.height <= s2.panel.y + s2.panel.h + 0.5 && (await page.evaluate(() => document.querySelector('[role="dialog"]').scrollTop)) === 0, `last agent bottom ${lastBefore.y + lastBefore.height} -> ${lastAfter.y + lastAfter.height}, panel bottom ${s2.panel.y + s2.panel.h}`);
  check("full, short window: the scene did not resize or move", sameBox(s0.canvas, s1.canvas) && sameBox(s0.canvas, s2.canvas), fmt(s2.canvas));
  await browser.close();
  sql(`UPDATE "AgentSession" s SET "reportedActivityReason" = nullif(v.reason, '') FROM "Agent" a, (VALUES ${reasons.map(([n, r]) => `('${n}','${r.replace(/'/g, "''")}')`).join(",")}) v(name, reason) WHERE a.uuid = s."agentUuid" AND a.name = v.name;`);

  // Under 640 px wide: the panel sits at the bottom.
  ({ browser, ctx } = await launch({ viewport: { width: 600, height: 800 }, size: "full" }));
  page = await ctx.newPage();
  ({ dialog } = await openWorkspace(page));
  await page.waitForTimeout(3000);
  const w0 = await boxes(page);
  await pick(page, dialog, "Juno");
  const w1 = await boxes(page);
  const q = w1.panel;
  check("under 640 px wide: the panel sits along the bottom of the scene, full width", q && q.x === w1.area.x + 1 && q.w === w1.area.w - 2 && Math.abs(q.y + q.h - (w1.area.y + w1.area.h - 1)) < 0.6 && q.h < w1.area.h / 2, `panel ${fmt(q)}, scene area ${fmt(w1.area)}`);
  check("under 640 px wide: the scene did not resize or move", sameBox(w0.canvas, w1.canvas), fmt(w1.canvas));
  await dialog.getByRole("button", { name: "Close details" }).click();
  await page.waitForTimeout(300);
  check("under 640 px wide: the close button clears the selection", (await regions(dialog).count()) === 0 && sameBox(w0.canvas, (await boxes(page)).canvas));
  await browser.close();
});

await run("phones", async () => {
  for (const [width, height] of [[390, 844], [844, 390]]) for (const start of ["normal", "full", null]) {
    const { browser, ctx } = await launch({ viewport: { width, height }, size: start, mobile: true });
    const page = await ctx.newPage();
    const { dialog } = await openWorkspace(page);
    await page.waitForTimeout(2500);
    const b = await boxes(page);
    const d = await page.evaluate(() => {
      const c = document.querySelector('[role="dialog"] [data-testid="pixel-canvas"]');
      const a = c.parentElement.getBoundingClientRect(), r = c.getBoundingClientRect();
      return r.top >= a.top && r.bottom <= a.bottom && r.left >= a.left && r.right <= a.right;
    });
    check(`${width}x${height}, remembered ${start}: the window fills the screen`, b.dialog.x === 0 && b.dialog.y === 0 && b.dialog.w === width && b.dialog.h === height && !b.dialogScroll.scrolls, fmt(b.dialog));
    check(`${width}x${height}, remembered ${start}: no size button`, b.sizeButton.length === 0);
    check(`${width}x${height}, remembered ${start}: the whole scene is inside its area`, d, `canvas ${fmt(b.canvas)}`);
    await pick(page, dialog, "Juno");
    await dialog.getByRole("button", { name: "Close details" }).click();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    check(`${width}x${height}, remembered ${start}: the remembered size is unchanged after use`, (await stored(page)) === start, `stored=${await stored(page)}`);
    await browser.close();
  }
});

await run("flat", async () => {
  sql(`UPDATE "User" SET "pixelViewFlat2d"=true;`);
  try {
    for (const [width, height, s, mobile] of [[1440, 900, "normal", false], [1440, 900, "full", false], [1920, 1080, "normal", false], [1920, 1080, "full", false], [390, 844, null, true], [844, 390, null, true]]) {
      const { browser, ctx } = await launch({ viewport: { width, height }, size: s, mobile });
      const page = await ctx.newPage();
      const { dialog } = await openWorkspace(page, { expectCanvas: false });
      await page.waitForTimeout(2000);
      const label = `${width}x${height} ${mobile ? "phone" : s}`;
      // Every zone card and every agent chip can be brought fully into view, with details closed and open.
      const reach = () => page.evaluate(async () => {
        const dlg = document.querySelector('[role="dialog"]');
        const panel = dlg.querySelector("aside")?.getBoundingClientRect();
        const out = [];
        for (const el of dlg.querySelectorAll('[data-testid="pixel-flat-scene"] [role="group"], [data-testid="pixel-flat-scene"] button')) {
          el.scrollIntoView({ block: "center", inline: "nearest" });
          await new Promise((r) => requestAnimationFrame(r));
          const b = el.getBoundingClientRect();
          const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
          const top = document.elementFromPoint(cx, cy);
          const inView = b.left >= 0 && b.right <= innerWidth && (b.height > innerHeight || (b.top >= 0 && b.bottom <= innerHeight));
          const covered = !(top && (el.contains(top) || top.contains(el)));
          const underPanel = panel && cx >= panel.left && cx <= panel.right && cy >= panel.top && cy <= panel.bottom;
          if (!inView || (el.tagName === "BUTTON" && (covered || underPanel))) out.push(`${el.getAttribute("aria-label") ?? el.textContent.trim()}: inView=${inView} covered=${covered}`);
        }
        return out;
      });
      const b = await boxes(page);
      const zones = await dialog.getByTestId("pixel-flat-scene").getByRole("group").count();
      const chips = await dialog.getByTestId("pixel-flat-scene").getByRole("button").count();
      check(`flat ${label}: five zones and 20 agents listed`, zones === 5 && chips === 20, `${zones} zones, ${chips} agents`);
      check(`flat ${label}: window as specified`, mobile || s === "full" ? b.dialog.w === width && b.dialog.h === height : Math.abs(b.dialog.w - Math.min(0.9 * width, 1400)) < 0.51 && b.dialog.h <= 0.9 * height + 0.01, fmt(b.dialog));
      const miss0 = await reach();
      check(`flat ${label}: every zone and agent can be scrolled to`, miss0.length === 0, miss0.slice(0, 3).join("; ") || `cards ${b.flatScroll.scrollH} px in ${b.flatScroll.clientH} px`);
      await dialog.getByTestId("pixel-flat-scene").getByRole("button", { name: "Zed" }).click();
      await page.waitForTimeout(400);
      check(`flat ${label}: clicking an agent opens its details`, (await names(dialog)).join() === "Zed");
      const miss1 = await reach();
      check(`flat ${label}: with details open, every zone and agent can still be scrolled to and none sits under the panel`, miss1.length === 0, miss1.slice(0, 3).join("; "));
      await browser.close();
    }
  } finally {
    sql(`UPDATE "User" SET "pixelViewFlat2d"=false;`);
  }
});

writeFileSync(`out/checks${only.length ? `-${only.join("-")}` : ""}.json`, JSON.stringify(results, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
