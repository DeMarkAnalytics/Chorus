// Touch devices, the sharper furniture set, and the whole scene before and after (task a9bdd335).
// usage: node checks2.mjs <chromium|firefox> [section...]
import { launch, openWorkspace, state, touch, PROBE2, frame, camera, selected, watchConsole, BASE } from "./lib.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";

const [, , engine = "chromium", ...only] = process.argv;
const OLD = "http://localhost:8764";
const results = [];
let section = "";
function check(name, ok, detail = "") {
  results.push({ engine, section, name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} [${engine} ${section}] ${name}${detail ? ` — ${detail}` : ""}`);
}
const j = (x) => JSON.stringify(x);
const browsers = [];
async function open(options = {}, base = BASE) {
  touch();
  const { browser, ctx } = await launch({ engine, ...options });
  browsers.push(browser);
  await ctx.addInitScript(PROBE2);
  if (options.init) await ctx.addInitScript(options.init);
  if (base !== BASE) {
    // The same account on the other build.
    const { readFileSync } = await import("node:fs");
    const env = readFileSync("/home/dev/worktrees/pixel-zoom-pan/.env", "utf8");
    const r = await ctx.request.post(`${base}/api/auth/default-login`, { data: { email: env.match(/DEFAULT_USER="(.*)"/)[1], password: env.match(/DEFAULT_PASSWORD="(.*)"/)[1] } });
    if (!r.ok()) throw new Error(`login on ${base}: ${r.status()}`);
  }
  const page = await ctx.newPage();
  const log = watchConsole(page);
  // Every console line, whatever its level: the prop loader's notes are debug lines.
  const notes = [];
  page.on("console", (m) => notes.push(m.text()));
  const requests = [];
  page.on("request", (r) => { if (r.url().includes("/iso/props/")) requests.push({ url: r.url().replace(/^.*\/iso\/props\//, ""), t: Date.now() }); });
  if (options.route) await options.route(page);
  await page.goto(`${base}/projects`, { waitUntil: "networkidle" });
  const opened = await openWorkspace(page, { goto: false }).catch((e) => ({ error: e }));
  await page.waitForTimeout(3500);
  return { browser, ctx, page, dialog: page.locator('[data-slot="dialog-content"]'), log, notes, requests, opened };
}
const run = async (name, fn) => {
  if (only.length && !only.includes(name)) return;
  section = name;
  try { await fn(); } catch (e) { check("section ran without an error", false, String(e.stack ?? e).slice(0, 600)); }
  for (const b of browsers.splice(0)) await b.close().catch(() => {});
};
const mid = (r) => [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];
const media = (page) => page.evaluate(() => ({ phone: matchMedia("(max-width: 639px)").matches, anyFine: matchMedia("(any-pointer: fine)").matches, fine: matchMedia("(pointer: fine)").matches, coarse: matchMedia("(any-pointer: coarse)").matches }));
const buttons = (dialog) => dialog.locator('[data-testid="pixel-zoom-buttons"] button').count();
const boxAt = async (page, x, y) => { const b = await page.evaluate(() => { const r = (document.querySelector('[data-slot="dialog-content"] [data-slot="pixel-scene"]') ?? document.querySelector('[data-slot="dialog-content"] [data-testid="pixel-canvas"]')).getBoundingClientRect(); return [r.left, r.top]; }); return [b[0] + x, b[1] + y]; };
// Wheel movements made in the page, one per frame, so no pause between them comes from the test's own delays.
const spin = (page, frames, deltaY) => page.evaluate(([n, d]) => new Promise((done) => {
  const box = document.querySelector('[data-slot="dialog-content"] [data-slot="pixel-scene"]'), r = box.getBoundingClientRect();
  let i = 0;
  const step = () => { box.dispatchEvent(new WheelEvent("wheel", { deltaY: d, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true })); if (++i < n) requestAnimationFrame(step); else done(performance.now()); };
  step();
}), [frames, deltaY]);

// In to the zoom limit and straight back out to the whole scene, a wheel movement on every frame and none after the
// limit is reached: a wheel step at the limit changes nothing, so the zoom would rest there.
const through = (page, deltaY) => page.evaluate((d) => new Promise((done) => {
  const dialog = document.querySelector('[data-slot="dialog-content"]');
  const box = dialog.querySelector('[data-slot="pixel-scene"]'), r = box.getBoundingClientRect();
  const off = (i) => dialog.querySelectorAll('[data-testid="pixel-zoom-buttons"] button')[i]?.getAttribute("aria-disabled") === "true";
  let back = false, n = 0, turnedAt = 0;
  const step = () => {
    if (!back && off(0)) { back = true; turnedAt = n; }
    if ((back && off(1)) || ++n > 200) return done({ frames: n, turnedAt });
    box.dispatchEvent(new WheelEvent("wheel", { deltaY: back ? d : -d, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }));
    requestAnimationFrame(step);
  };
  step();
}), deltaY);

await run("touch", async () => {
  const cases = engine === "chromium"
    ? [
        { name: "a phone (390 x 844, touch only)", options: { viewport: { width: 390, height: 844 }, mobile: true }, hidden: true },
        { name: "a tablet without a mouse (1024 x 768, touch only)", options: { viewport: { width: 1024, height: 768 }, mobile: true }, hidden: true },
        // Headless Chromium with touch reports no fine pointer at all, so this is a large screen without a mouse. A
        // touch screen with a mouse cannot be emulated here; the desktop runs of checks.mjs are the case with a mouse.
        { name: "a large touch screen without a mouse (1280 x 800)", options: { viewport: { width: 1280, height: 800 }, touchOnly: true }, hidden: true },
      ]
    : [
        { name: "a tablet without a mouse (1024 x 768, coarse pointers only)", options: { viewport: { width: 1024, height: 768 }, firefoxUserPrefs: { "ui.primaryPointerCapabilities": 1, "ui.allPointerCapabilities": 1 } }, hidden: true },
        { name: "a phone-size window with a mouse (390 x 844)", options: { viewport: { width: 390, height: 844 } }, hidden: true },
      ];
  for (const c of cases) {
    const { page, dialog, log } = await open(c.options);
    const m = await media(page);
    const n = await buttons(dialog);
    check(`on ${c.name} the zoom buttons are ${c.hidden ? "hidden" : "shown"}`, c.hidden ? n === 0 : n === 3, `${n} buttons; ${j(m)}`);
    const ref = await frame(page);
    const tap = async (x, y) => { const [px, py] = await boxAt(page, x, y); if (c.options.mobile || c.options.touchOnly) await page.touchscreen.tap(px, py); else await page.mouse.click(px, py); await page.waitForTimeout(600); };
    // A tap on an agent selects it, as today.
    const target = ref.chars[Math.floor(ref.chars.length / 2)];
    await tap(...mid(target));
    const names = await selected(dialog);
    check(`on ${c.name} a tap on an agent selects it`, names.length >= 1, j(names));
    if (c.hidden) {
      // Zoom with the wheel (a mouse plugged in later, or a trackpad the browser does not report), then pick from the list: the scene stays.
      await page.evaluate(() => { document.querySelector('[data-slot="dialog-content"]').scrollTop = 0; });
      await spin(page, 8, -100);
      const before = camera(ref, await frame(page));
      const trigger = dialog.getByRole("combobox", { name: "Inspect agent" });
      const all = ["Tamsin", "Ember", "Onyx", "Fig", "Hazel", "Piper"];
      let movedBy = null;
      for (const name of all) {
        if (c.options.mobile) { await trigger.tap(); await page.getByRole("option", { name, exact: true }).tap(); } else { await trigger.click(); await page.getByRole("option", { name, exact: true }).click(); }
        await page.waitForTimeout(700);
        const now = camera(ref, await frame(page));
        if (now.bx !== before.bx || now.by !== before.by || now.a !== before.a) movedBy = name;
      }
      const picked = await selected(dialog);
      check(`on ${c.name} picking agents from the list does not move the scene`, before.a > 1.5 && movedBy === null && picked[0] === all[all.length - 1], `zoomed ${before.a} times; six agents picked; last selected ${j(picked)}`);
    }
    if (engine === "chromium" && c.options.mobile) {
      // A finger dragged over the scene does not move it.
      const f0 = await frame(page);
      const c0 = camera(ref, f0);
      const cdp = await page.context().newCDPSession(page);
      const [x, y] = await boxAt(page, f0.box.w * 0.5, f0.box.h * 0.4);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let i = 1; i <= 6; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + i * 12, y: y + i * 4 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(500);
      const c1 = camera(ref, await frame(page));
      check(`on ${c.name} a finger dragged over the scene does not move it`, c1.a === c0.a && c1.bx === c0.bx && c1.by === c0.by, `${j(c0)} and ${j(c1)}`);
    }
    check(`on ${c.name}: no console errors or warnings`, log.length === 0, j(log.slice(0, 3)));
    await browsers.pop().close();
  }
});

await run("assets", async () => {
  // At DPR 2 the whole scene draws from the first set and the zoom limit needs the sharper one.
  const sharp = (requests) => requests.filter((r) => /@2x\.png/.test(r.url));
  {
    const { page, dialog, requests, log } = await open({ dpr: 2, size: "full", viewport: { width: 1920, height: 1080 } });
    const first = requests.filter((r) => /@1x\.png/.test(r.url)).length;
    check("with the whole scene showing only the first furniture set is requested (DPR 2, full size)", first > 20 && sharp(requests).length === 0, `${first} pictures of the first set, ${sharp(requests).length} of the sharper one`);
    // A zoom that only passes through: in to the limit and straight back out, a movement on every frame.
    const went = await through(page, 40);
    await page.waitForTimeout(1200);
    check("a zoom that passes through to the limit and back requests nothing", sharp(requests).length === 0 && went.turnedAt > 5 && (await state(page)).buttons[1].disabled === "true", `${sharp(requests).length} sharper pictures requested; ${went.turnedAt} frames in, ${went.frames - went.turnedAt} frames out`);
    // A zoom that rests: in to the limit, and no wheel step after it is reached. The time is that of the last step sent,
    // which can be one or two frames after the last step that still moved the zoom (the button reports the limit a frame late).
    const restedAt = await page.evaluate(() => new Promise((done) => {
      const dialog = document.querySelector('[data-slot="dialog-content"]');
      const box = dialog.querySelector('[data-slot="pixel-scene"]'), r = box.getBoundingClientRect();
      let last = Date.now(), n = 0;
      const step = () => {
        if (dialog.querySelectorAll('[data-testid="pixel-zoom-buttons"] button')[0]?.getAttribute("aria-disabled") === "true" || ++n > 200) return done(last);
        last = Date.now();
        box.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }));
        requestAnimationFrame(step);
      };
      step();
    }));
    await page.waitForTimeout(1500);
    const got = sharp(requests);
    check("a zoom that rests at the limit requests the sharper set, and not before the zoom has been still (150 ms in the code; 100 ms or more after the last wheel step sent)", got.length > 20 && got[0].t - restedAt >= 100, `${got.length} pictures; the first ${got.length ? got[0].t - restedAt : "-"} ms after the last wheel step`);
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `out/${engine}-sharper-set.png` });
    const n = sharp(requests).length;
    await spin(page, 6, 40);
    await spin(page, 6, -40);
    await page.waitForTimeout(1200);
    check("it is not requested again by later zooming", sharp(requests).length === n, `${n} then ${sharp(requests).length}`);
    check("no console errors or warnings", log.length === 0, j(log.slice(0, 3)));
    void dialog;
    await browsers.pop().close();
  }
  {
    // One picture of the sharper set fails.
    let failed = "";
    const { page, dialog, requests, log, notes } = await open({ dpr: 2, size: "full", viewport: { width: 1920, height: 1080 }, route: (page) => page.route(/\/iso\/props\/.*@2x\.png/, (route) => { if (!failed || route.request().url() === failed) { failed = route.request().url(); return route.abort(); } return route.continue(); }) });
    await spin(page, 24, -40);
    await page.waitForTimeout(4000);
    const flat = await dialog.locator('[data-testid="pixel-flat-scene"]').count();
    const canvas = await dialog.locator('[data-testid="pixel-canvas"]').count();
    const notice = await dialog.getByRole("status").filter({ hasText: /flat view/i }).count();
    const f = await frame(page);
    const warned = notes.filter((text) => /keeping the scale already drawn/.test(text));
    check("a picture of the sharper set that fails keeps the isometric view", failed !== "" && flat === 0 && canvas === 1 && notice === 0 && f.images > 20, `failed ${failed.replace(/^.*\/iso\/props\//, "")}; flat view ${flat}, canvas ${canvas}, notice ${notice}; ${f.images} pictures drawn in the last frame`);
    check("and it is logged, as a debug line", warned.length >= 1, j(warned.slice(0, 1).map((text) => text.replace(/https?:\/\/[^/]+/, "")).concat(log.slice(0, 2).map((l) => l.text))));
    const n = sharp(requests).length;
    await spin(page, 10, 40);
    await spin(page, 10, -40);
    await page.waitForTimeout(1500);
    check("the failed set is not requested again", sharp(requests).length === n, `${n} then ${sharp(requests).length}`);
    await page.screenshot({ path: `out/${engine}-sharper-set-failed.png` });
    await browsers.pop().close();
  }
  {
    // One picture of the first set fails: the flat view, as today.
    let failed = "";
    const { dialog, opened } = await open({ dpr: 1, size: "normal", route: (page) => page.route(/\/iso\/props\/.*@1x\.png/, (route) => { if (!failed) { failed = route.request().url(); return route.abort(); } return route.continue(); }) });
    const flat = await dialog.locator('[data-testid="pixel-flat-scene"]').count();
    check("a picture of the first set that fails still switches to the flat view", failed !== "" && flat === 1, `failed ${failed.replace(/^.*\/iso\/props\//, "")}; flat view ${flat}${opened.error ? " (no canvas)" : ""}`);
    await browsers.pop().close();
  }
});

await run("same", async () => {
  // The whole scene before (the base build) and after, with reduced motion so that nothing in the picture depends on time.
  const cases = [
    { name: "normal size, 1440 x 900", options: { viewport: { width: 1440, height: 900 }, size: "normal" } },
    { name: "full size, 1920 x 1080", options: { viewport: { width: 1920, height: 1080 }, size: "full" } },
    { name: "full size, 1920 x 1080, DPR 2", options: { viewport: { width: 1920, height: 1080 }, size: "full", dpr: 2 } },
    { name: "normal size, dark", options: { viewport: { width: 1440, height: 900 }, size: "normal", theme: "dark" } },
    ...(engine === "chromium" ? [{ name: "a phone, 390 x 844", options: { viewport: { width: 390, height: 844 }, size: "normal", mobile: true } }] : []),
  ];
  for (const c of cases) {
    const shots = {};
    for (const [label, base] of [["before", OLD], ["after", BASE]]) {
      const { page, dialog } = await open({ ...c.options, reducedMotion: "reduce" }, base);
      await page.waitForTimeout(1500);
      // The pixels themselves, not the PNG file: Firefox writes the same pixels as different PNG bytes from one session to the next.
      await page.evaluate(() => { window.__pixels = async (cv) => { const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data; return [...new Uint8Array(await crypto.subtle.digest("SHA-256", d))].map((v) => v.toString(16).padStart(2, "0")).join("").slice(0, 16); }; });
      const picture = await page.evaluate(async () => { const cv = document.querySelector('[data-testid="pixel-canvas"]'); const r = cv.getBoundingClientRect(); const d = document.querySelector('[data-slot="dialog-content"]').getBoundingClientRect(); return { data: cv.toDataURL("image/png"), pixels: await window.__pixels(cv), px: [cv.width, cv.height], rect: [r.left - d.left, r.top - d.top, r.width, r.height].map((v) => +v.toFixed(2)) }; });
      // Clicks: the same points select the same agents.
      const f = await frame(page);
      const picks = [];
      for (const r of f.chars.slice(0, 8)) {
        await page.evaluate(() => { document.querySelector('[data-slot="dialog-content"]').scrollTop = 0; });
        const [x, y] = await boxAt(page, ...mid(r));
        if (c.options.mobile) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
        await page.waitForTimeout(350);
        // The point as it lies on the canvas: the base build has no scene box around a canvas that is lower than it.
        picks.push([[mid(r)[0] - (f.canvas.x - f.box.x), mid(r)[1] - (f.canvas.y - f.box.y)].map(Math.round).join(","), (await selected(dialog)).join("+")]);
      }
      await page.evaluate(() => { document.querySelector('[data-slot="dialog-content"]').scrollTop = 0; });
      await page.waitForTimeout(300);
      const selectedPixels = await page.evaluate(() => window.__pixels(document.querySelector('[data-testid="pixel-canvas"]')));
      shots[label] = { hash: picture.pixels, px: picture.px, rect: picture.rect, picks, selectedHash: selectedPixels, data: picture.data };
      await browsers.pop().close();
    }
    const { before, after } = shots;
    if (before.hash !== after.hash) { writeFileSync(`out/same-${engine}-${c.name.replace(/\W+/g, "-")}-before.png`, Buffer.from(before.data.split(",")[1], "base64")); writeFileSync(`out/same-${engine}-${c.name.replace(/\W+/g, "-")}-after.png`, Buffer.from(after.data.split(",")[1], "base64")); }
    check(`${c.name}: the canvas has the same pixels as before`, before.hash === after.hash && j(before.px) === j(after.px), `${before.px.join(" x ")} px, sha256 of the pixels ${before.hash} and ${after.hash}`);
    check(`${c.name}: the canvas is in the same place in the window`, j(before.rect) === j(after.rect), `${j(before.rect)} and ${j(after.rect)}`);
    check(`${c.name}: clicks on the same points select the same agents, and the picture with a selection is the same`, j(before.picks) === j(after.picks) && before.picks.filter((p) => p[1]).length >= 4 && before.selectedHash === after.selectedHash, `${before.picks.filter((p) => p[1]).length} of ${before.picks.length} clicks selected; ${before.selectedHash} and ${after.selectedHash}${j(before.picks) === j(after.picks) ? "" : `; ${j(before.picks)} and ${j(after.picks)}`}`);
  }
  // The flat 2D view.
  for (const [label, flag] of [["on", true]]) {
    const pics = {};
    for (const [name, base] of [["before", OLD], ["after", BASE]]) {
      touch();
      const { browser, ctx } = await launch({ engine, reducedMotion: "reduce" });
      browsers.push(browser);
      const { readFileSync } = await import("node:fs");
      const env = readFileSync("/home/dev/worktrees/pixel-zoom-pan/.env", "utf8");
      await ctx.request.post(`${base}/api/auth/default-login`, { data: { email: env.match(/DEFAULT_USER="(.*)"/)[1], password: env.match(/DEFAULT_PASSWORD="(.*)"/)[1] } });
      const set = await ctx.request.patch(`${base}/api/users/me/preferences`, { data: { pixelViewFlat2d: flag }, headers: { origin: base } });
      const page = await ctx.newPage();
      await page.goto(`${base}/projects`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Online agents — open details" }).click();
      await page.getByRole("button", { name: "Open pixel workspace" }).click();
      const dialog = page.locator('[data-slot="dialog-content"]');
      await dialog.locator('[data-testid="pixel-flat-scene"]').waitFor();
      await page.waitForTimeout(2500);
      const focus = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
      const shot = await dialog.screenshot();
      pics[name] = { hash: createHash("sha256").update(shot).digest("hex").slice(0, 16), focus, ok: set.ok(), buttons: await buttons(dialog), shot };
      await ctx.request.patch(`${base}/api/users/me/preferences`, { data: { pixelViewFlat2d: false }, headers: { origin: base } });
      await browsers.pop().close();
    }
    if (pics.before.hash !== pics.after.hash) { writeFileSync(`out/same-${engine}-flat-before.png`, pics.before.shot); writeFileSync(`out/same-${engine}-flat-after.png`, pics.after.shot); }
    check(`the flat 2D view (${label}) looks the same as before, has no zoom buttons, and the first focus is where it was`, pics.before.ok && pics.before.hash === pics.after.hash && pics.after.buttons === 0 && pics.before.focus === pics.after.focus, `screenshot sha256 ${pics.before.hash} and ${pics.after.hash}; focus "${pics.before.focus}" and "${pics.after.focus}"`);
  }
});

mkdirSync("out", { recursive: true });
writeFileSync(`out/checks2-${engine}${only.length ? `-${only.join("+")}` : ""}.json`, JSON.stringify(results, null, 1));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} passed (${engine})${failed.length ? `; failed: ${failed.map((r) => `[${r.section}] ${r.name}`).join(" | ")}` : ""}`);
