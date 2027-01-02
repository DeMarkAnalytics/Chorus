// Screenshots of the screens of the color task e4469f3e (Ideas and Projects), from the local build, in light and dark.
// Usage: node shots2.mjs <part,...>   Parts: tracker, lineage, stats, panel, menu, phone, projects, group, dialogs, sidebar, menus, editor, marks.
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
    const roots = dialog.length ? dialog : [document.querySelector("main")];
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

if (want("tracker")) {
  const { ctx, page } = await open({ width: 1440, height: 1500 });
  await go(page, dash, "A dark version of the site");
  await page.getByRole("button", { name: "Ideas", exact: true }).click();
  await page.waitForTimeout(800);
  say("tracker font", JSON.stringify(await font(page)));
  say("tracker text", await page.locator("main").innerText());
  await cut(page, "tracker");
  await facts(page, "idea marks", "main span.rounded-full.border");
  await facts(page, "group dots", "[data-testid^=idea-group-dot]");
  await facts(page, "questions mark", "[data-testid=questions-pending-badge]");
  await facts(page, "folder dots", "[data-testid=cwd-agent-dot]");
  await facts(page, "view switch", "main button", "main");
  await shot(page, "tracker");
  await ctx.close();
}

if (want("lineage")) {
  const { ctx, page } = await open({ width: 1440, height: 1300 });
  await go(page, dash, "A dark version of the site");
  await page.getByRole("button", { name: "Lineage", exact: true }).click();
  await page.waitForTimeout(800);
  say("lineage text", (await page.locator("main").innerText()).slice(0, 900));
  await cut(page, "lineage");
  await shot(page, "lineage");
  await page.getByRole("button", { name: /Stat/ }).click();
  await page.waitForTimeout(1200);
  say("stats text", await page.locator("main").innerText());
  await cut(page, "stats");
  await facts(page, "bar parts", "[data-testid^=pipeline-part]");
  await facts(page, "stat icons", "main svg[class*=text-kind]");
  await shot(page, "stats");
  await ctx.close();
}


const PANEL = "div.fixed.right-0.z-50";
const ideaOf = { images: seed.I.images, login: seed2.I.login, reviews: seed2.I.reviews, blog: seed.I.blog, dark: seed2.I.dark, shop: seed2.I.shop, faq: seed2.I.faq };
async function openPanel(page, key, title, tab) {
  await go(page, `${dash}?panel=${ideaOf[key]}${tab ? `&tab=${tab}` : ""}`, "New Idea");
  await page.locator(PANEL).getByText(title).first().waitFor({ timeout: 60000 });
  await page.waitForTimeout(1500);
}
if (want("panel")) {
  const { ctx, page } = await open({ width: 1440, height: 1500 });
  for (const [key, title, tab, name] of [
    ["images", "Product pages that load fast", "overview", "panel-overview"],
    ["images", "Product pages that load fast", "proposal", "panel-proposal"],
    ["images", "Product pages that load fast", "tasks", "panel-tasks"],
    ["images", "Product pages that load fast", "activity", "panel-activity"],
    ["reviews", "Customer reviews on product pages", "elaboration", "panel-questions-states"],
    ["login", "Sign in with a customer account", "elaboration", "panel-questions-open"],
    
    ["dark", "A dark version of the site", "overview", "panel-overview-open"],
    ["blog", "A blog for product news", "proposal", "panel-proposal-draft"],
    ["shop", "Everything for the shop", "overview", "panel-overview-theme"],
  ]) {
    await openPanel(page, key, title, tab);
    say(`${name} text`, (await page.locator(PANEL).innerText()).slice(0, 900));
    await cut(page, name);
    if (name === "panel-proposal") {
      await facts(page, "type tags", "[data-slot=badge]", PANEL);
      await facts(page, "task pills", "span.rounded-full.border", PANEL);
    }
    if (name === "panel-questions-states") await facts(page, "round states", "button span.rounded-full.border, button span.rounded-sm", PANEL);
    if (name === "panel-overview") await facts(page, "task bar", "[data-testid^=task-bar]", PANEL);
    await shot(page, name);
  }
  await ctx.close();
}

if (want("menu")) {
  const { ctx, page } = await open({ width: 1440, height: 1000 });
  await openPanel(page, "images", "Product pages that load fast", "");
  await page.locator(PANEL).getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menu").waitFor();
  await page.waitForTimeout(500);
  say("menu text", await page.getByRole("menu").innerText());
  await facts(page, "menu entries", "[role=menuitem]", "[role=menu]");
  await facts(page, "menu icons", "[role=menuitem] svg", "[role=menu]");
  await shot(page, "actions-menu");
  // The pointer on the red entry: the usual fill, and the stronger red.
  await page.getByRole("menuitem", { name: "Delete Idea" }).hover();
  await page.waitForTimeout(400);
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    await page.getByRole("menuitem", { name: "Delete Idea" }).hover();
    await page.waitForTimeout(300);
    const f = await page.getByRole("menuitem", { name: "Delete Idea" }).evaluate((el) => { const s = getComputedStyle(el); return [s.color, s.backgroundColor, getComputedStyle(el.querySelector("svg")).color]; });
    say(`menu Delete under the pointer ${t}`, f.map(hex).join(" fill ") );
    await page.getByRole("menu").screenshot({ path: `${OUT}/actions-menu-delete-hover-${t}.png` });
    await contrast(page, `actions-menu-delete-hover ${t}`);
  }
  await ctx.close();
}

if (want("phone")) {
  const { ctx, page } = await open({ width: 390, height: 1100 }, true);
  await go(page, dash, "New Idea");
  say("phone text", (await page.locator("main").innerText()).slice(0, 500));
  await cut(page, "phone tracker");
  await shot(page, "tracker-phone");
  await openPanel(page, "images", "Product pages that load fast", "");
  await shot(page, "panel-phone");
  await page.locator(PANEL).getByRole("button", { name: "Actions" }).click();
  await page.getByRole("dialog").last().waitFor();
  await page.waitForTimeout(700);
  say("sheet text", await page.getByRole("dialog").last().innerText());
  await facts(page, "sheet entries", "[role=dialog] button[aria-label]");
  await shot(page, "actions-sheet-phone");
  await ctx.close();
}


if (want("projects")) {
  const { ctx, page } = await open({ width: 1440, height: 1300 });
  // Every group open, the way the page stores it.
  await ctx.addInitScript((open) => localStorage.setItem("chorus_projects_expanded_groups", JSON.stringify(open)), ["__ungrouped__", ...Object.values(seed2.G)]);
  for (const mode of ["list", "grid"]) {
    await ctx.addInitScript((m) => localStorage.setItem("chorus_projects_view_mode", m), mode);
    await go(page, `${BASE}/projects`, "Online shop");
    say(`projects ${mode} text`, await page.locator("main").innerText());
    await cut(page, `projects ${mode}`);
    await facts(page, `projects ${mode} marks`, "main [data-slot=badge]");
    await facts(page, `projects ${mode} icons`, "main .project-icon");
    for (const t of ["light", "dark"]) {
      await theme(page, t);
      const bars = await page.evaluate(() => [...document.querySelectorAll("main [data-slot=progress]")].filter((b) => b.getBoundingClientRect().width > 0).map((b) => {
        const row = b.closest(".rounded-xl, .border-b, [class*=group]") ?? b.parentElement.parentElement;
        const number = [...(b.parentElement.parentElement.querySelectorAll("span"))].find((s) => /^\d+%$/.test(s.textContent.trim()));
        return `${number?.textContent.trim()}: bar ${getComputedStyle(b.querySelector("[data-slot=progress-indicator]")).backgroundColor} track ${getComputedStyle(b).backgroundColor} number ${number ? getComputedStyle(number).color : "-"}`;
      }));
      say(`projects ${mode} progress ${t}`, [...new Set(bars)].join(" ; "));
    }
    await theme(page, "light");
    await shot(page, `projects-${mode}`);
  }
  await ctx.close();
}

if (want("group")) {
  const { ctx, page } = await open({ width: 1440, height: 1100 });
  for (const [key, name] of [["shop", "Online shop"], ["later", "Next year"]]) {
    await go(page, `${BASE}/project-groups/${seed2.G[key]}`, name);
    say(`group ${key} text`, await page.locator("main").innerText());
    await cut(page, `group ${key}`);
    await facts(page, `group ${key} dots`, "[data-testid=group-activity-dot]");
    await facts(page, `group ${key} numbers`, "main p.text-\\[32px\\]");
    await shot(page, `group-${key}`);
  }
  // A group where everything is done: the rate is green.
  await ctx.close();
}

if (want("sidebar")) {
  const { ctx, page } = await open({ width: 1440, height: 900 });
  const side = { clip: { x: 0, y: 0, width: 290, height: 900 } };
  const read = async (name) => {
    for (const t of ["light", "dark"]) {
      await theme(page, t);
      const rows = await page.evaluate(() => [...document.querySelectorAll("nav a button, aside a button, a[href='/settings'] button")].filter((b) => b.getBoundingClientRect().width > 0).map((b) => {
        const fill = b.querySelector("div.absolute");
        return `${b.textContent.trim().slice(0, 14)}: word ${getComputedStyle(b).color} icon ${getComputedStyle(b.querySelector("svg")).color} fill ${fill ? getComputedStyle(fill).backgroundColor : "-"} weight ${getComputedStyle(b).fontWeight}`;
      }));
      say(`${name} ${t}`, [...new Set(rows)].join(" ; "));
    }
    await theme(page, "light");
  };
  await go(page, `${project}/tasks`, "Convert pictures at build time");
  await read("sidebar in a project");
  await shot(page, "sidebar-in-project", side);
  await go(page, `${BASE}/projects`, "Online shop");
  await read("sidebar on Projects");
  await shot(page, "sidebar-projects", side);
  await go(page, `${BASE}/settings`, "Dana Reyes");
  await read("sidebar on Settings");
  await shot(page, "sidebar-settings", side);
  await ctx.close();
}

if (want("menus")) {
  const { ctx, page } = await open({ width: 1440, height: 900 });
  const redEntry = async (name, url, waitText, trigger, red) => {
    await go(page, url, waitText);
    await trigger().click();
    const menu = page.getByRole("menu");
    await menu.waitFor({ timeout: 20000 });
    await page.waitForTimeout(400);
    say(`${name} menu text`, await menu.innerText());
    for (const t of ["light", "dark"]) {
      await theme(page, t);
      const entry = menu.getByRole("menuitem", { name: red });
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
      const rest = await entry.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor, el.getAttribute("data-variant"), el.className.includes("text-destructive focus") ? "own class" : "shared style"]);
      await entry.hover();
      await page.waitForTimeout(400);
      const over = await entry.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
      say(`${name} red entry ${t}`, `at rest ${hex(rest[0])} on ${hex(rest[1])} (${rest[2]}, ${rest[3]}); under the pointer ${hex(over[0])} on ${hex(over[1])}`);
      const box = await menu.boundingBox();
      await page.screenshot({ path: `${OUT}/menu-${name}-${t}.png`, clip: { x: Math.max(0, box.x - 260), y: Math.max(0, box.y - 60), width: Math.min(1440 - Math.max(0, box.x - 260), box.width + 300), height: box.height + 90 } });
      await contrast(page, `menu-${name} ${t}`);
    }
    await theme(page, "light");
    await page.keyboard.press("Escape");
  };
  await redEntry("proposal-pending", `${project}/proposals/${seed.P.contact}`, "Contact form with spam protection", () => page.locator("main").getByRole("button", { name: /^Actions/ }).first(), /reject/i);
  await redEntry("proposal-draft", `${project}/proposals/${seed.P.print}`, "Print style sheet for articles", () => page.locator("main").getByRole("button", { name: /^Actions/ }).first(), /delete/i);
  await redEntry("teams", `${BASE}/settings/teams`, "Site builders", () => page.getByRole("button", { name: "Actions for team Site builders" }), /delete/i);
  // Not captured: the menus of the users page and of a schedule. In this made-up workspace the users page is closed
  // (it needs a local sign-in) and the schedules are view only.
  await ctx.close();
}

if (want("editor")) {
  const { ctx, page } = await open({ width: 1440, height: 1500 });
  await go(page, `${project}/proposals/${seed.P.blog}`, "Blog with categories");
  const rows = await page.evaluate(() => [...document.querySelectorAll("main .divide-y > * button.text-left")].map((b) => {
    const tile = b.querySelector("div.rounded-\\[10px\\]");
    const icon = tile?.querySelector("svg");
    return `${b.innerText.replace(/\n+/g, " / ")}: icon ${[...(icon?.classList ?? [])].find((c) => c.startsWith("lucide-"))} tile ${tile ? getComputedStyle(tile).backgroundColor : "-"} icon color ${icon ? getComputedStyle(icon).color : "-"}`;
  }));
  say("editor document rows", rows.join(" ; "));
  await cut(page, "editor");
  const card = page.locator("main .divide-y").first().locator("xpath=ancestor::*[@data-slot='card'][1]");
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    await card.screenshot({ path: `${OUT}/editor-documents-${t}.png` });
    await contrast(page, `editor ${t}`);
  }
  await ctx.close();
}


if (want("dialogs")) {
  const { ctx, page } = await open({ width: 1440, height: 1100 });
  const dialog = async (name, openIt, prepare) => {
    await openIt();
    const box = page.getByRole("dialog").last();
    await box.waitFor({ timeout: 30000 });
    await page.waitForTimeout(900);
    if (prepare) await prepare(box);
    say(`${name} text`, (await box.innerText()).slice(0, 700));
    await cut(page, name);
    await facts(page, `${name} buttons`, "[role=dialog] button:not([role=tab]):not([role=combobox])");
    await facts(page, `${name} boxes`, "[role=dialog] [class*=-surface], [role=dialog] [class*=border-error], [role=dialog] [class*=border-warning], [role=dialog] [class*=border-info]");
    await shot(page, name);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
  };
  await go(page, dash, "New Idea");
  await dialog("dialog-new-idea", () => page.getByRole("button", { name: "New Idea" }).click());
  await dialog("dialog-project-settings", () => page.locator("main").getByRole("button", { name: "Settings" }).click(), async (box) => { await box.evaluate((el) => { const s = [...el.querySelectorAll("*")].find((n) => n.scrollHeight > n.clientHeight + 40 && getComputedStyle(n).overflowY !== "visible"); if (s) s.scrollTop = s.scrollHeight; }); await page.waitForTimeout(400); });
  await openPanel(page, "images", "Product pages that load fast", "overview");
  const fromMenu = (entry) => async () => { await page.locator(PANEL).getByRole("button", { name: "Actions" }).click(); await page.getByRole("menuitem", { name: entry }).click(); };
  await dialog("dialog-move-idea", fromMenu("Move to project..."));
  await dialog("dialog-set-parent", fromMenu("Set parent idea"));
  await go(page, `${BASE}/projects`, "Online shop");
  await dialog("dialog-new-group", () => page.getByRole("button", { name: "New Project Group" }).click());
  await dialog("dialog-new-project", () => page.getByRole("button", { name: "New Project", exact: true }).first().click());
  await ctx.close();
}

// The fix round after review 1: the places that the fix commit changes. Needs seed4.mjs.
if (want("fix")) {
  const seed4 = JSON.parse(readFileSync(DIR + "/seed4.json", "utf8"));
  const { ctx, page } = await open({ width: 1440, height: 1500 });
  // 1. Headings of the idea groups.
  await go(page, dash, "A dark version of the site");
  await page.getByRole("button", { name: "Ideas", exact: true }).click();
  await page.waitForTimeout(800);
  await facts(page, "group headings", "main button[data-slot=collapsible-trigger] > span:not([data-testid])");
  await cut(page, "fix-tracker");
  await shot(page, "fix-tracker-headings", { clip: { x: 240, y: 0, width: 1200, height: 900 } });
  // 2. Derived ideas on the panel of a theme.
  await openPanel(page, "shop", "Everything for the shop", "overview");
  say("theme panel text", (await page.locator(PANEL).innerText()).slice(0, 900));
  await facts(page, "derived idea pills", "button [data-slot=badge]", PANEL);
  await facts(page, "header pill", "h2 + div [data-slot=badge]", PANEL);
  await cut(page, "fix-panel-theme");
  await shot(page, "panel-overview-theme");
  // 3. Reports list, and the document panel that a report opens.
  await openPanel(page, "images", "Product pages that load fast", "overview");
  const report = page.locator(PANEL).getByRole("button", { name: /completion report/ });
  await report.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  say("reports text", await report.locator("xpath=ancestor::div[2]").innerText());
  await facts(page, "report type tag", "button [data-slot=badge]", PANEL);
  await cut(page, "fix-reports");
  await shot(page, "panel-overview-reports");
  await report.click();
  await page.getByRole("heading", { level: 2, name: /completion report/ }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(1200);
  await facts(page, "document panel tag (report)", "h2 + div [data-slot=badge]");
  await cut(page, "fix-document-report");
  await shot(page, "document-panel-report");
  // 4. The document panel that a document of the proposal opens.
  await openPanel(page, "images", "Product pages that load fast", "proposal");
  await facts(page, "proposal type tags", "button [data-slot=badge].rounded-sm", PANEL);
  const row = page.locator(PANEL).locator("button:visible").filter({ has: page.locator("[data-slot=badge].rounded-sm") }).nth(1);
  say("document row", await row.innerText());
  await row.click();
  await page.waitForTimeout(1500);
  await facts(page, "document panel tag (proposal)", "h2 + div [data-slot=badge]");
  await cut(page, "fix-document-proposal");
  await shot(page, "document-panel-proposal");
  await ctx.close();

  // 5. The handle that moves a project group.
  const second = await open({ width: 1440, height: 1300 });
  await second.ctx.addInitScript((open) => localStorage.setItem("chorus_projects_expanded_groups", JSON.stringify(open)), ["__ungrouped__", ...Object.values(seed2.G)]);
  await second.ctx.addInitScript(() => localStorage.setItem("chorus_projects_view_mode", "list"));
  await go(second.page, `${BASE}/projects`, "Online shop");
  await facts(second.page, "group handles", "[data-testid=group-drag-handle]");
  await shot(second.page, "fix-projects-handles", { clip: { x: 240, y: 0, width: 1200, height: 700 } });
  await second.ctx.close();

  // 6. The warning of the move dialog: the counts are small text on the warning fill.
  const third = await open({ width: 1440, height: 1100 });
  try {
    await go(third.page, `${dash}?panel=${seed4.idea}&tab=overview`, "New Idea");
    await third.page.locator(PANEL).getByText("A page about the team").first().waitFor({ timeout: 60000 });
    await third.page.locator(PANEL).getByRole("button", { name: "Actions" }).click();
    await third.page.getByRole("menuitem", { name: "Move to project..." }).click();
    const box = third.page.getByRole("dialog").last();
    await box.waitFor({ timeout: 30000 });
    await box.getByRole("combobox").click();
    await third.page.getByRole("option", { name: /Lab/ }).click();
    await third.page.getByTestId("move-blocked-assignees").waitFor({ timeout: 30000 });
    await third.page.waitForTimeout(800);
    say("move warning text", await third.page.getByTestId("move-blocked-assignees").innerText());
    await facts(third.page, "move warning", "[data-testid=move-blocked-assignees], [data-testid=move-blocked-assignees] span, [data-testid=move-blocked-assignees] p");
    await cut(third.page, "fix-move-warning");
    await shot(third.page, "dialog-move-idea-blocked");
  } catch (error) {
    console.log("[move warning] NOT TAKEN:", String(error).slice(0, 400));
    await third.page.screenshot({ path: `${OUT}/debug-move-warning.png` });
  }
  await third.ctx.close();
}

await browser.close();
