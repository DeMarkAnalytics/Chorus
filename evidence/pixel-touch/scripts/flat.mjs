// The flat 2D view on a phone and a tablet, with real touches: the view opens without a canvas and without zoom
// buttons, a tap selects an agent, a drag scrolls the dialog as a page does, and nothing zooms. Then the preference
// is put back. usage: node flat.mjs
import { launch, BASE, touch as freshen, watchConsole } from "./lib.mjs";
import { DEVICES, tap, drag, pageState } from "./touchlib.mjs";
const URL_ = `${BASE}/api/users/me/preferences`;
let pass = 0, fail = 0;
const check = (name, ok, detail = {}) => { ok ? pass++ : fail++; console.log(ok ? "PASS" : "FAIL", name, JSON.stringify(detail)); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (const [device, size] of [["phone", "full"], ["tablet", "normal"]]) {
  freshen();
  const d = DEVICES[device];
  const { browser, ctx } = await launch({ dpr: d.dpr, viewport: d.viewport, mobile: true, size });
  const set = async (on) => { const r = await ctx.request.fetch(URL_, { method: "PATCH", headers: { origin: BASE }, data: { pixelViewFlat2d: on } }); return r.status(); };
  try {
    const status = await set(true);
    const page = await ctx.newPage();
    const errors = watchConsole(page);
    const cdp = await ctx.newCDPSession(page);
    await page.goto(`${BASE}/projects`, { waitUntil: "networkidle" });
    await page.locator('button[aria-label*="open details"]').first().click();
    await page.locator('[data-pixel-open], button:has-text("pixel workspace")').first().click();
    const dialog = page.locator('[data-slot="dialog-content"]');
    await dialog.waitFor();
    const flat = dialog.locator('[data-testid="pixel-flat-scene"]');
    await flat.waitFor({ timeout: 15000 });
    await wait(800);
    const st = await page.evaluate(() => {
      const dlg = document.querySelector('[data-slot="dialog-content"]');
      return { canvas: dlg.querySelectorAll("canvas").length, sceneBox: dlg.querySelectorAll('[data-slot="pixel-scene"]').length, zoomButtons: dlg.querySelectorAll('[data-testid="pixel-zoom-buttons"]').length, agents: dlg.querySelectorAll('[data-testid="pixel-flat-scene"] button').length, touchAction: getComputedStyle(dlg.querySelector('[data-testid="pixel-flat-scene"]')).touchAction, scrolls: dlg.scrollHeight > dlg.clientHeight, scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
    });
    check(`${device}: the flat view shows the agents as buttons, with no canvas, no scene box and no zoom buttons`, status < 300 && st.canvas === 0 && st.sceneBox === 0 && st.zoomButtons === 0 && st.agents === 20 && st.touchAction === "auto" && st.scrollW <= st.innerW, { status, ...st });
    const first = flat.getByRole("button").first();
    const name = (await first.innerText()).trim();
    const b = await first.boundingBox();
    await tap(cdp, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    await wait(500);
    const picked = await dialog.getByRole("region", { name: "Agent activity" }).locator("h3").allInnerTexts().catch(() => []);
    check(`${device}: a tap on an agent selects it`, picked.length === 1 && picked[0] === name && (await first.getAttribute("aria-pressed")) === "true", { tapped: name, selected: picked });
    // A finger dragged up over the view: the dialog scrolls when it is taller than its window, and the page never zooms.
    const scroller = () => page.evaluate(() => { const dlg = document.querySelector('[data-slot="dialog-content"]'); const all = [dlg, ...dlg.querySelectorAll("*")].filter((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY)); return all.map((e) => [e.getAttribute("data-slot") || e.tagName, e.scrollTop, e.scrollHeight - e.clientHeight]); });
    const s0 = await scroller();
    const fb = await flat.boundingBox();
    const from = { x: fb.x + fb.width / 2, y: Math.min(fb.y + fb.height - 20, d.viewport.height - 80) };
    await drag(cdp, from, { x: from.x, y: from.y - 220 });
    await wait(500);
    const s1 = await scroller();
    const p = await pageState(page);
    const moved = s0.some((e, i) => s1[i] && s1[i][1] > e[1] + 20);
    check(`${device}: a finger dragged over the flat view scrolls it when there is more below, and the page does not zoom`, (s0.length === 0 || moved) && p.vv.scale === 1, { before: s0, after: s1, page: p });
    check(`${device}: no console errors`, errors.length === 0, { errors });
  } catch (e) { check(`${device}: ran without an error`, false, { error: String(e).slice(0, 300) }); }
  finally { console.log("preference back to the isometric scene:", await set(false)); await browser.close(); }
}
console.log(`flat: ${pass} passed, ${fail} failed`);
