// Screenshots of the screens of the color task 04d6c555, from the local build, in light and dark. Usage: node shots.mjs <part,...>
// Parts: board, phone, docs, doc, draft, gaps, pending, approved, closed, panel, form, filter, empty.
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
  await page.waitForTimeout(800);
};

if (want("board")) {
  const { ctx, page } = await open({ width: 1440, height: 1240 });
  await go(page, `${project}/proposals`, "Blog with categories");
  say("board font", JSON.stringify(await font(page)));
  say("board text", await page.locator("main").innerText());
  await cut(page, "board");
  await both(page, "board");
  await ctx.close();
}

if (want("phone")) {
  const { ctx, page } = await open({ width: 390, height: 1100 }, true);
  await go(page, `${project}/proposals`, "Blog with categories");
  say("phone text", (await page.locator("main").innerText()).slice(0, 400));
  await both(page, "board-phone");
  await go(page, `${project}/documents`, "Glossary of page names");
  await both(page, "documents-phone");
  await ctx.close();
}

if (want("docs")) {
  const { ctx, page } = await open({ width: 1440, height: 900 });
  await go(page, `${project}/documents`, "Glossary of page names");
  say("docs text", await page.locator("main").innerText());
  await cut(page, "docs");
  await both(page, "documents");
  // One filter tab chosen: the chosen tab and the others.
  await page.getByRole("link", { name: /^Tech Design/ }).or(page.getByRole("button", { name: /^Tech Design/ })).first().click();
  await page.waitForURL(/type=tech_design/).catch(() => {});
  await page.waitForTimeout(800);
  say("docs filter", await page.locator("main").innerText());
  await both(page, "documents-filter", page, { clip: { x: 220, y: 0, width: 1220, height: 420 } });
  await ctx.close();
}

if (want("doc")) {
  const { ctx, page } = await open({ width: 1440, height: 1300 });
  await go(page, `${project}/documents/${seed.D.tech}`, "Two components share the list of pages.");
  say("doc text", (await page.locator("main").innerText()).slice(0, 500));
  await both(page, "document-page");
  await go(page, `${project}/documents/${seed.D.adr}`, "Why the site stays static");
  await both(page, "document-page-adr", page, { clip: { x: 220, y: 0, width: 1220, height: 300 } });
  await go(page, `${project}/documents`, "Glossary of page names");
  await page.getByRole("button", { name: /New Document/ }).or(page.getByRole("link", { name: /New Document/ })).first().click();
  await page.getByRole("dialog").waitFor({ timeout: 15000 });
  await page.waitForTimeout(500);
  say("doc dialog", await page.getByRole("dialog").innerText());
  await both(page, "document-new-dialog");
  await ctx.close();
}

if (want("empty")) {
  const { ctx, page } = await open({ width: 1440, height: 700 });
  await go(page, `${BASE}/projects/${seed.empty}/documents`, "PRDs, specs, and project documentation");
  say("empty docs", await page.locator("main").innerText());
  await both(page, "documents-empty");
  await go(page, `${BASE}/projects/${seed.empty}/proposals`, "Review and approve AI-generated proposals");
  say("empty proposals", await page.locator("main").innerText());
  await both(page, "board-empty");
  await ctx.close();
}

/** Makes the window as tall as the page, so one picture shows all of it with the side bar in place. */
const tall = async (page) => {
  const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, ...[...document.querySelectorAll("main, main *")].map((el) => (el.scrollHeight > el.clientHeight + 4 && getComputedStyle(el).overflowY !== "visible" ? el.scrollHeight + el.getBoundingClientRect().top : 0))));
  await page.setViewportSize({ width: page.viewportSize().width, height: Math.ceil(height) + 8 });
  await page.waitForTimeout(600);
};
const proposalUrl = (key) => `${project}/proposals/${seed.P[key]}`;
const menu = async (page) => {
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menu").waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
};
/** Opens the entry of the Actions menu and waits for its dialog. */
const entry = async (page, name) => {
  await menu(page);
  await page.getByRole("menuitem", { name }).click();
  await page.locator("[role=dialog], [role=alertdialog]").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
};
const closeDialog = async (page) => {
  await page.keyboard.press("Escape");
  await page.locator("[role=dialog], [role=alertdialog]").first().waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);
};

if (want("draft")) {
  const { ctx, page } = await open({ width: 1440, height: 1000 });
  await go(page, proposalUrl("blog"), "Data model for posts and categories");
  say("draft text", (await page.locator("main").innerText()).slice(0, 1600));
  await cut(page, "draft");
  // The task graph of the editor.
  await page.getByRole("button", { name: "DAG", exact: true }).click();
  await page.locator(".react-flow__node").first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  const frame = page.locator(".react-flow").first();
  await frame.scrollIntoViewIfNeeded();
  say("draft graph", JSON.stringify(await page.evaluate(() => ({ nodes: document.querySelectorAll(".react-flow__node").length, edges: document.querySelectorAll(".react-flow__edge").length, stroke: getComputedStyle(document.querySelector(".react-flow__edge-path")).stroke, flow: document.querySelector(".react-flow").className }))));
  await both(page, "proposal-draft-graph", frame);
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await page.waitForTimeout(500);
  // The panel of one task draft.
  await page.getByText("Data model for posts and categories").first().click();
  await page.getByText("The old address of a renamed category still works").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(600);
  const panel = page.locator("div.fixed.right-0.z-50").first();
  say("task panel", await panel.innerText());
  await both(page, "proposal-draft-task-panel");
  await panel.getByRole("button", { name: "Edit" }).first().click();
  await page.waitForTimeout(600);
  say("task edit", (await panel.innerText()).slice(0, 700));
  await both(page, "proposal-draft-task-edit");
  // The backdrop closes the panel; the page under it is to the left of the panel.
  await page.mouse.click(420, 520);
  await panel.waitFor({ state: "detached", timeout: 15000 });
  await page.waitForTimeout(400);
  // The Actions menu of a draft, with the pointer on Delete.
  await menu(page);
  say("draft menu", await page.getByRole("menu").innerText());
  await page.getByRole("menuitem", { name: /Delete/ }).hover();
  await both(page, "proposal-draft-menu", page, { clip: { x: 900, y: 0, width: 540, height: 420 } }, true);
  await page.keyboard.press("Escape");
  await entry(page, /Delete/);
  await both(page, "proposal-delete-dialog");
  await closeDialog(page);
  await entry(page, /Submit/);
  await both(page, "proposal-submit-dialog");
  await closeDialog(page);
  // The whole page last: the window grows for it.
  await tall(page);
  await both(page, "proposal-draft");
  await ctx.close();
}

if (want("gaps")) {
  const { ctx, page } = await open({ width: 1440, height: 1000 });
  await go(page, proposalUrl("print"), "Hide the menu and the footer on paper");
  await page.getByText("Submission Checklist").click();
  await page.waitForTimeout(600);
  say("gaps text", (await page.locator("main").innerText()).slice(0, 2400));
  await cut(page, "gaps");
  await tall(page);
  await both(page, "proposal-draft-gaps");
  await ctx.close();
}

if (want("pending")) {
  const { ctx, page } = await open({ width: 1440, height: 1000 });
  await go(page, proposalUrl("contact"), "Hidden field and time check");
  say("pending text", (await page.locator("main").innerText()).slice(0, 900));
  await menu(page);
  say("pending menu", await page.getByRole("menu").innerText());
  await page.getByRole("menuitem", { name: /Reject/ }).hover();
  await both(page, "proposal-pending-menu", page, { clip: { x: 900, y: 0, width: 540, height: 420 } }, true);
  await page.keyboard.press("Escape");
  for (const [name, file] of [[/Approve/, "approve"], [/Reject/, "reject"], [/Close/, "close"]]) {
    await entry(page, name);
    say(`${file} dialog`, await page.locator("[role=dialog], [role=alertdialog]").first().innerText());
    await both(page, `proposal-${file}-dialog`);
    await closeDialog(page);
  }
  await tall(page);
  await both(page, "proposal-pending");
  await ctx.close();
}

if (want("approved")) {
  const { ctx, page } = await open({ width: 1440, height: 1000 });
  await go(page, proposalUrl("images"), "Convert pictures at build time");
  say("approved text", (await page.locator("main").innerText()).slice(0, 900));
  await entry(page, /Revoke/);
  say("revoke dialog", await page.locator("[role=dialog], [role=alertdialog]").first().innerText());
  await both(page, "proposal-revoke-dialog");
  await closeDialog(page);
  await tall(page);
  await both(page, "proposal-approved");
  await ctx.close();
}

if (want("closed")) {
  const { ctx, page } = await open({ width: 1440, height: 1000 });
  await go(page, proposalUrl("chat"), "Two chat providers compared");
  say("closed text", (await page.locator("main").innerText()).slice(0, 700));
  await tall(page);
  await both(page, "proposal-closed");
  await ctx.close();
}

if (want("panel")) {
  const { ctx, page } = await open({ width: 1440, height: 1400 });
  await go(page, `${project}/dashboard/${seed.I.images}?tab=proposal`, "Convert pictures at build time");
  const panel = page.locator("[role=dialog], div.fixed.right-0").last();
  say("panel url", page.url().replace(BASE, ""));
  say("panel text", (await page.locator("body").innerText()).slice(-1500));
  await both(page, "idea-panel-proposal");
  // The small task graph of the panel.
  await page.getByRole("button", { name: /DAG|Graph/ }).last().click();
  await page.locator(".react-flow__node").first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  say("panel graph", JSON.stringify(await page.evaluate(() => ({ nodes: document.querySelectorAll(".react-flow__node").length, edges: document.querySelectorAll(".react-flow__edge").length, stroke: getComputedStyle(document.querySelector(".react-flow__edge-path")).stroke, flow: document.querySelector(".react-flow").className }))));
  await page.locator(".react-flow").first().scrollIntoViewIfNeeded();
  await both(page, "idea-panel-proposal-graph");
  // The same graph closer: zoom in with the wheel over the middle of the nodes, then the frame alone.
  const box = await page.locator(".react-flow__nodes").first().evaluate((el) => {
    const rects = [...el.children].map((n) => n.getBoundingClientRect());
    return { x: (Math.min(...rects.map((r) => r.left)) + Math.max(...rects.map((r) => r.right))) / 2, y: (Math.min(...rects.map((r) => r.top)) + Math.max(...rects.map((r) => r.bottom))) / 2 };
  });
  await page.mouse.move(box.x, box.y);
  for (let i = 0; i < 2; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(250); }
  await page.waitForTimeout(800);
  say("panel graph zoom", await page.locator(".react-flow__viewport").first().evaluate((el) => el.style.transform));
  await both(page, "idea-panel-proposal-graph-close", page.locator(".react-flow").first());
  // A draft proposal on the panel: rows without a task.
  await go(page, `${project}/dashboard/${seed.I.blog}?tab=proposal`, "Data model for posts and categories");
  await both(page, "idea-panel-proposal-draft");
  // One row open: the criteria with the mark "Required" (two required, one optional).
  await page.getByRole("button", { name: /Data model for posts and categories/ }).first().click();
  await page.getByText("A post without a category cannot be saved").first().waitFor({ timeout: 15000 });
  say("panel required marks", JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[data-slot="badge"]')].filter((el) => el.textContent.trim() === "Required").map((el) => { const cs = getComputedStyle(el); return { variant: el.dataset.variant, color: cs.color, border: cs.borderTopWidth + " " + cs.borderTopColor, background: cs.backgroundColor, radius: cs.borderTopLeftRadius }; }))));
  await both(page, "idea-panel-proposal-draft-criteria");
  await ctx.close();
}

if (want("form")) {
  const { ctx, page } = await open({ width: 1440, height: 1100 });
  await go(page, `${project}/proposals/new`, "Search on the site");
  await page.getByText("Search on the site").first().click();
  await page.waitForTimeout(400);
  say("form text", (await page.locator("main").innerText()).slice(0, 900));
  await both(page, "proposal-new-form");
  // The error box: send the form without a title.
  await page.getByRole("button", { name: /Create & Edit/ }).click({ force: true }).catch((e) => say("form send", e.message));
  await page.waitForTimeout(1200);
  say("form after send", (await page.locator("main").innerText()).slice(0, 600));
  await both(page, "proposal-new-form-error");
  await ctx.close();
}

if (want("filter")) {
  const { ctx, page } = await open({ width: 1440, height: 800 });
  await go(page, `${project}/tasks?proposalUuids=${seed.P.images}`, "Convert pictures at build time");
  await page.getByRole("combobox").first().click().catch(async () => { await page.getByText(/1 proposal|Filtered|selected/i).first().click(); });
  await page.waitForTimeout(600);
  say("filter text", (await page.locator("[role=dialog], [data-radix-popper-content-wrapper]").first().innerText().catch(() => "no popover")));
  await both(page, "tasks-proposal-filter", page, { clip: { x: 220, y: 0, width: 1220, height: 560 } });
  await ctx.close();
}

if (want("drawer")) {
  const { ctx, page } = await open({ width: 1440, height: 1000 });
  await go(page, proposalUrl("blog"), "Data model for posts and categories");
  await page.getByRole("button", { name: /Discussion/ }).click();
  await page.getByText("Fine, one category.").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(600);
  await both(page, "proposal-discussion");
  await ctx.close();
}

await browser.close();
