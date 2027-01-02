// Screenshots of the screens of the color task f908351f (Agents, Pending, Settings and the rest), from the local build, in light and dark.
// Usage: node shotsc.mjs <part,...>   Parts: pending, agents, settings, key, comments, setup, notif, search, activity, branches, login.
// Each part prints facts it read from the page, so the images are not the only check.
import { readFileSync } from "node:fs";
import { pw, BASE, DIR, theme } from "./lib.mjs";
const seed = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const parts = (process.argv[2] ?? "board").split(",");
const want = (name) => parts.includes(name) || parts.includes("all");
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const OUT = `${DIR}/out`;

async function open(viewport = { width: 1440, height: 900 }, mobile = false) {
  const ctx = await browser.newContext({ viewport, storageState: DIR + "/state.json", deviceScaleFactor: 2, ...(mobile && { hasTouch: true, isMobile: true }) });
  await ctx.addInitScript(() => {
    localStorage.setItem("chorus-locale", "en");
    if (!localStorage.getItem("chorus-theme")) localStorage.setItem("chorus-theme", "light");
  });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) console.log("  console error:", m.text().slice(0, 300)); });
  page.on("pageerror", (e) => console.log("  page error:", String(e).slice(0, 300)));
  return { ctx, page };
}
const say = (name, text) => console.log(`[${name}]`, String(text).replace(/\n+/g, " | ").slice(0, 1200));
/** One picture per theme. The theme changes on the open page, without a reload. `keep` leaves the pointer where it is. */
async function both(page, name, target = page, options = {}, keep = false) {
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    if (!keep) { await page.mouse.move(0, 0); await page.waitForTimeout(300); }
    await target.screenshot({ path: `${OUT}/${name}-${t}.png`, ...options });
    await contrast(page, `${name} ${t}`);
  }
  await theme(page, "light");
}
/**
 * Contrast of every small text on the open page, from the computed colors: the text color against the nearest
 * filled background behind it, with see-through layers mixed in. Text in an element that is faded as a whole
 * (a disabled button, the page under a dialog's dimming layer is not in the list: only the top layer is read).
 */
async function contrast(page, name) {
  const result = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const c2d = canvas.getContext("2d", { willReadFrequently: true });
    const rgba = (color) => {
      c2d.clearRect(0, 0, 1, 1);
      c2d.fillStyle = "#000";
      c2d.fillStyle = color;
      c2d.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = c2d.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3]));
    const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
    const background = (el) => {
      const layers = [];
      for (let node = el; node; node = node.parentElement) {
        const bg = rgba(getComputedStyle(node).backgroundColor);
        if (bg[3] > 0) layers.push(bg);
        if (bg[3] === 1) break;
      }
      let color = [255, 255, 255];
      for (const layer of layers.reverse()) color = over(layer, color);
      return color;
    };
    const dialog = [...document.querySelectorAll("[role=dialog], [role=alertdialog], [role=menu], div.fixed.right-0.z-50")].filter((el) => el.offsetParent !== null || getComputedStyle(el).position === "fixed");
    const roots = dialog.length ? dialog : [document.querySelector("main") ?? document.body];
    const rows = [];
    let faded = 0;
    for (const root of roots) for (const el of root.querySelectorAll("*")) {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(" ");
      if (!own || el.closest("svg, .react-flow__attribution")) continue;
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden") continue;
      let opacity = 1;
      for (let node = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
      if (opacity < 0.99) { faded++; continue; }
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const bg = background(el);
      const fg = rgba(style.color);
      rows.push({ text: own.slice(0, 40), ratio: Math.round(ratio(over(fg, bg), bg) * 100) / 100, need: large ? 3 : 4.5 });
    }
    const low = rows.filter((r) => r.ratio < r.need);
    return { texts: rows.length, faded, min: rows.reduce((m, r) => Math.min(m, r.ratio), 99), low: low.slice(0, 12), lowCount: low.length };
  });
  console.log(`[contrast ${name}] texts ${result.texts}, lowest ${result.min}, under the limit ${result.lowCount}, faded and left out ${result.faded}${result.lowCount ? " " + JSON.stringify(result.low) : ""}`);
}
/** Text that is cut with "…" by the page itself: elements whose content is wider or taller than their box. */
async function cut(page, name) {
  const list = await page.evaluate(() => [...document.querySelectorAll("main *, [role=dialog] *, [role=menu] *")].filter((el) => {
    const s = getComputedStyle(el);
    const clamps = s.textOverflow === "ellipsis" || s.webkitLineClamp !== "none";
    return clamps && el.childElementCount === 0 && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
  }).map((el) => el.textContent.trim().slice(0, 60)));
  say(`${name} cut`, list.length ? JSON.stringify(list) : "none");
}
async function font(page) {
  return page.evaluate(() => ({ family: getComputedStyle(document.body).fontFamily.slice(0, 80), loaded: [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family).filter((v, i, a) => a.indexOf(v) === i) }));
}
const project = `${BASE}/projects/${seed.web}`;
const go = async (page, url, text) => {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.getByText(text).first().waitFor({ timeout: 90000 });
  await page.waitForLoadState("networkidle").catch(() => {});
  // A notification toast would cover the top right corner.
  await page.addStyleTag({ content: "[data-sonner-toaster] { display: none !important; }" });
  await page.waitForTimeout(800);
};
const seed2 = JSON.parse(readFileSync(DIR + "/seed2.json", "utf8"));
const hex = (c) => { const m = c.match(/[\d.]+/g).map(Number); return m.length > 3 && m[3] === 0 ? "none" : "#" + m.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase() + (m.length > 3 && m[3] < 1 ? `@${m[3]}` : ""); };
/** For each element of the selector: its words, and the computed colors, outline width and corner radius, in both themes. */
async function facts(page, name, selector, root = "body") {
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    const rows = await page.evaluate(([sel, rootSel]) => [...document.querySelector(rootSel).querySelectorAll(sel)].filter((el) => el.getBoundingClientRect().width > 0).map((el) => {
      const s = getComputedStyle(el);
      return { text: (el.getAttribute("aria-label") ?? el.textContent).trim().slice(0, 28), color: s.color, bg: s.backgroundColor, border: s.borderTopWidth === "0px" ? "-" : s.borderTopColor, radius: s.borderTopLeftRadius, h: Math.round(el.getBoundingClientRect().height) };
    }), [selector, root]);
    const seen = new Set();
    const lines = rows.map((r) => `${r.text}: text ${hex(r.color)} fill ${hex(r.bg)} outline ${r.border === "-" ? "-" : hex(r.border)} radius ${r.radius} h${r.h}`).filter((l) => !seen.has(l) && seen.add(l));
    console.log(`[${name} ${t}] ${rows.length} found\n    ` + lines.slice(0, 40).join("\n    "));
  }
  await theme(page, "light");
}
const dash = `${project}/dashboard`;
const shot = async (page, name, options = {}, keep = false) => both(page, name, page, options, keep);
const seedc = JSON.parse(readFileSync(DIR + "/seedc.json", "utf8"));
const PANEL = "div.fixed.right-0.z-50";
/** Keeps the made-up connections online: the app reads "online" from a time that is at most 90 s old. */
async function alive() {
  const { db } = await import("./lib.mjs");
  const c = await db();
  await c.query(`UPDATE "DaemonConnection" SET "lastSeenAt" = now(), "updatedAt" = now() WHERE status = 'online'`);
  await c.end();
}
const text = async (page, name, root = "main", max = 1500) => say(`${name} text`, (await page.locator(root).first().innerText()).slice(0, max));

if (want("pending")) {
  await alive();
  const { ctx, page } = await open({ width: 1440, height: 2300 });
  await go(page, `${BASE}/pending`, "Everything currently waiting");
  await text(page, "pending", "main", 3000);
  await cut(page, "pending");
  await facts(page, "pending kinds", "main [data-slot=badge]");
  await facts(page, "pending buttons", "main button[data-testid^=pending-action]");
  await shot(page, "pending");
  // The first three cards at the size of the approved picture.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(500);
  await shot(page, "pending-top");
  await ctx.close();
  const phone = await open({ width: 390, height: 1400 }, true);
  await go(phone.page, `${BASE}/pending`, "Everything currently waiting");
  await cut(phone.page, "pending phone");
  await shot(phone.page, "pending-phone");
  await phone.ctx.close();
}

if (want("agents")) {
  await alive();
  const { ctx, page } = await open({ width: 1440, height: 1700 });
  await go(page, `${BASE}/agents`, "Atlas");
  await page.waitForTimeout(2500);
  await text(page, "agents", "main", 3000);
  await cut(page, "agents");
  await facts(page, "agents badges", "main [data-slot=badge]");
  await facts(page, "agents dots", "main span.rounded-full.h-2, main span.rounded-full.size-2, main span.rounded-full.h-2\\.5");
  await shot(page, "agents");
  await ctx.close();
}

if (want("settings")) {
  await alive();
  const { ctx, page } = await open({ width: 1440, height: 1700 });
  await go(page, `${BASE}/settings`, "Atlas");
  // Open the worker sessions of every key.
  for (const toggle of await page.getByRole("button", { name: /Sessions/ }).all()) { await toggle.click(); await page.waitForTimeout(400); }
  await page.waitForTimeout(800);
  await text(page, "settings keys", "main >> text=API Keys >> xpath=ancestor::*[self::section or self::div][2]", 2500).catch(() => {});
  await cut(page, "settings");
  await facts(page, "session dots", "main span.rounded-full.h-2, main span.rounded-full.size-2, main span[class*=rounded-full][class*=w-2]");
  await facts(page, "key tiles", "main div.rounded-lg.bg-secondary, main div.rounded-full.bg-secondary");
  await facts(page, "settings badges", "main [data-slot=badge]");
  await facts(page, "settings buttons", "main button");
  await shot(page, "settings");
  await ctx.close();
}

if (want("key")) {
  // The window "Create API Key" at a width of 390 px, with the new key.
  const { ctx, page } = await open({ width: 390, height: 900 }, true);
  await go(page, `${BASE}/settings`, "Atlas");
  await page.getByRole("button", { name: /Create API Key/i }).first().click();
  const WIN = "div.fixed.inset-0.z-50 > div";
  const dialog = page.locator(WIN).first();
  await dialog.waitFor();
  await dialog.getByRole("textbox").first().fill("Nova");
  await page.waitForTimeout(300);
  await shot(page, "key-form");
  await dialog.getByRole("button", { name: /^Create/i }).last().click();
  await dialog.getByText(/cho_/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  const read = () => page.evaluate(() => {
    const dialog = document.querySelector("div.fixed.inset-0.z-50 > div");
    const code = [...dialog.querySelectorAll("code")].find((el) => /^cho_/.test(el.textContent.trim()));
    const copy = [...code.parentElement.querySelectorAll("button")].at(-1);
    const box = (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) }; };
    return { window: innerWidth, pageScrollsSideways: document.documentElement.scrollWidth > innerWidth, dialog: box(dialog), key: box(code), keyLines: Math.round(code.getBoundingClientRect().height / parseFloat(getComputedStyle(code).lineHeight)), copy: box(copy), copyText: copy.textContent.trim(), dialogScrollsSideways: dialog.scrollWidth > dialog.clientWidth + 1 };
  });
  await page.evaluate(() => { document.querySelector("div.fixed.inset-0.z-50 > div").scrollTop = 0; });
  say("key window, the key as made", JSON.stringify(await read()));
  // A key is 43 letters, digits, "-" and "_" after "cho_". A line can break after "-", so a key without one is the hard case.
  await page.evaluate(() => {
    const code = [...document.querySelectorAll("div.fixed.inset-0.z-50 code")].find((el) => /^cho_/.test(el.textContent.trim()));
    code.textContent = "cho_" + "Xk3fQvTz7LmB2hWc8RdNp5YsJ4uGa6eV1oKiHtUwZx9".slice(0, 43);
  });
  say("key window, a key without a hyphen", JSON.stringify(await read()));
  // The same window with the old classes of the key, to see what the page did before.
  await page.evaluate(() => {
    const code = [...document.querySelectorAll("div.fixed.inset-0.z-50 code")].find((el) => /^cho_/.test(el.textContent.trim()));
    code.dataset.now = code.className;
    code.className = "flex-1 rounded bg-foreground px-3 py-2 font-mono text-sm text-background";
  });
  say("key window, a key without a hyphen, old classes", JSON.stringify(await read()));
  await page.screenshot({ path: `${OUT}/key-old-light.png` });
  await page.evaluate(() => { const code = document.querySelector("div.fixed.inset-0.z-50 code[data-now]"); code.className = code.dataset.now; });
  await facts(page, "key box", "div.fixed.inset-0.z-50 code, div.fixed.inset-0.z-50 button");
  await shot(page, "key-created");
  await ctx.close();
}

if (want("comments")) {
  await alive();
  const { ctx, page } = await open({ width: 1440, height: 1900 });
  await go(page, `${BASE}/projects/${seed.web}/tasks?task=${seedc.tasks.tConvert}&tab=activity`, "Convert pictures at build time");
  await page.locator(PANEL).getByText("the menu icons are SVG").first().waitFor({ timeout: 60000 });
  await page.waitForTimeout(1500);
  await text(page, "comments", PANEL, 3000);
  await cut(page, "comments");
  await facts(page, "author tags", `${PANEL} span.rounded-sm`);
  await facts(page, "mentions", `${PANEL} .mention, ${PANEL} [data-slot=badge], ${PANEL} a[href*=user], ${PANEL} span.text-link`);
  await facts(page, "send button", `${PANEL} button:has(svg.lucide-send)`);
  await facts(page, "activity dots", `${PANEL} div.h-2.w-2.rounded-full`);
  await facts(page, "code block", `${PANEL} pre, ${PANEL} [data-streamdown=code-block], ${PANEL} code`);
  await shot(page, "comments");
  // The editor with a mention while it is typed.
  const editor = page.locator(`${PANEL} [contenteditable=true]`).first();
  await editor.click();
  await page.keyboard.type("Thanks @Sc");
  await page.waitForTimeout(1500);
  await facts(page, "mention list", "[role=listbox] *, .tippy-box *, [data-mention-list] *");
  await shot(page, "comments-mention", {}, true);
  await ctx.close();
}

if (want("setup")) {
  // The setup steps in a window of 900 px height: the "Source code" line must not lie over "Skip for now".
  const { ctx, page } = await open({ width: 1440, height: 900 });
  await go(page, `${BASE}/onboarding`, "Skip for now");
  const read = () => page.evaluate(() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top + scrollY), bottom: Math.round(r.bottom + scrollY) }; };
    const skip = [...document.querySelectorAll("button")].find((el) => el.textContent.trim() === "Skip for now");
    const source = [...document.querySelectorAll("a")].find((el) => el.textContent.trim() === "Source code").parentElement;
    const links = [...document.querySelectorAll("a")].find((el) => el.textContent.trim() === "GitHub");
    const a = box(skip), b = box(source), l = links ? box(links) : null;
    return { window: innerHeight, page: document.documentElement.scrollHeight, skip: a, links: l, source: b, sourcePosition: getComputedStyle(source).position, overlapWithSkip: a.bottom > b.top && b.bottom > a.top, overlapWithLinks: l ? l.bottom > b.top && b.bottom > l.top : false };
  });
  const step = async (name) => {
    say(`setup ${name}`, JSON.stringify(await read()));
    // The old place of the line, to see that the reading can find an overlap.
    await page.evaluate(() => { const s = [...document.querySelectorAll("a")].find((el) => el.textContent.trim() === "Source code").parentElement; s.dataset.now = s.className; s.className += " fixed bottom-3 left-1/2 -translate-x-1/2"; });
    say(`setup ${name}, old place`, JSON.stringify(await read()));
    if (name === "install") await page.screenshot({ path: `${OUT}/setup-old-light.png` });
    await page.evaluate(() => { const s = document.querySelector("[data-now]"); s.className = s.dataset.now; delete s.dataset.now; });
  };
  await step("welcome");
  await shot(page, "setup-welcome");
  await page.getByRole("button", { name: /Get Started|Next|Start/i }).first().click();
  await page.waitForTimeout(800);
  await page.getByRole("textbox").first().fill("Nova");
  await step("create");
  await shot(page, "setup-create");
  await page.getByRole("button", { name: /Create/i }).last().click();
  await page.getByText(/cho_/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(600);
  await step("key");
  await facts(page, "setup key", "main code, code");
  await shot(page, "setup-key");
  await page.getByRole("button", { name: /Next|Continue|copied/i }).last().click();
  await page.getByText("Claude Code").first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  await step("install");
  await text(page, "setup install", "body", 1200);
  await facts(page, "setup code", "pre, [data-streamdown=code-block], [data-slot=tabs-trigger]");
  await shot(page, "setup-install");
  await ctx.close();
}

if (want("notif")) {
  await alive();
  const { ctx, page } = await open({ width: 1440, height: 1300 });
  await go(page, `${BASE}/projects`, "Website relaunch");
  await page.locator("button:has(svg.lucide-bell):visible").first().click();
  await page.getByText("Mark all as read").first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(1200);
  const POP = "[data-slot=popover-content]";
  await text(page, "notifications", POP, 2500);
  await facts(page, "notification icons", `${POP} button svg:first-of-type`);
  await facts(page, "project names", `${POP} [data-slot=badge]`);
  await shot(page, "notifications");
  // The list scrolls inside the popup: one more picture per page of it.
  for (let n = 2; n <= 5; n++) {
    const moved = await page.evaluate((sel) => {
      const box = [...document.querySelectorAll(`${sel} *`)].find((e) => e.scrollHeight > e.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(e).overflowY));
      if (!box) return null;
      box.scrollTop += box.clientHeight - 10;
      return { top: box.scrollTop, height: box.clientHeight, all: box.scrollHeight };
    }, POP);
    console.log(`[notifications page ${n}]`, JSON.stringify(moved));
    if (!moved) break;
    await page.waitForTimeout(400);
    await shot(page, `notifications-${n}`);
  }
  await ctx.close();
}

if (want("search")) {
  const { ctx, page } = await open({ width: 1440, height: 1000 });
  await go(page, `${BASE}/projects`, "Website relaunch");
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(600);
  await page.keyboard.type("picture");
  await page.waitForTimeout(2500);
  await text(page, "search", "[role=dialog]", 1500);
  await facts(page, "search kinds", "[role=dialog] [data-slot=badge], [role=dialog] span.rounded-sm");
  await shot(page, "search");
  await ctx.close();
}

if (want("activity")) {
  const { ctx, page } = await open({ width: 1440, height: 1500 });
  await go(page, `${BASE}/projects/${seed.web}/activity`, "Website relaunch");
  await page.waitForTimeout(1200);
  await text(page, "activity", "main", 2500);
  await facts(page, "activity kinds", "main span.rounded-sm");
  await facts(page, "activity verbs", "main span[class^=text-]");
  await shot(page, "activity");
  await ctx.close();
}

if (want("branches")) {
  const { ctx, page } = await open({ width: 1440, height: 2600 });
  await go(page, `${BASE}/projects/${seed.web}/dashboard?panel=${seed.I.images}&tab=overview`, "New Idea");
  await page.locator(PANEL).getByText("northwind-studio/website").first().waitFor({ timeout: 60000 });
  await page.waitForTimeout(1500);
  await facts(page, "pull request states", `${PANEL} [data-slot=badge]`);
  await shot(page, "branches");
  await ctx.close();
}

await browser.close();
