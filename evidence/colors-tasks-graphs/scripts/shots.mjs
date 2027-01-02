// Screenshots of the screens of the color task, from the local build, in light and dark. Usage: node shots.mjs <part,...>
// Parts: board, list, panel, assign, dag, graph. Each prints facts it read from the page, so the images are not the only check.
import { readFileSync } from "node:fs";
import { pw, BASE, DIR, theme } from "./lib.mjs";
const seed = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const parts = (process.argv[2] ?? "board").split(",");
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
const say = (name, text) => console.log(`[${name}]`, String(text).replace(/\n+/g, " | ").slice(0, 900));
/** One picture per theme. The theme changes on the open page, without a reload. */
async function both(page, name, target = page, options = {}) {
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    await page.mouse.move(0, 0);
    await target.screenshot({ path: `${OUT}/${name}-${t}.png`, ...options });
  }
  await theme(page, "light");
}
async function font(page) {
  return page.evaluate(() => ({ family: getComputedStyle(document.body).fontFamily.slice(0, 80), loaded: [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family).filter((v, i, a) => a.indexOf(v) === i) }));
}
const tasksUrl = `${BASE}/projects/${seed.web}/tasks`;

if (parts.includes("board")) {
  const { ctx, page } = await open({ width: 1440, height: 1500 });
  await page.goto(tasksUrl, { waitUntil: "domcontentloaded" });
  await page.getByText("Mobile menu with a slide-in panel").first().waitFor({ timeout: 90000 });
  await page.waitForTimeout(1500);
  say("board font", JSON.stringify(await font(page)));
  say("board text", await page.locator("main").innerText());
  await both(page, "board");
  await ctx.close();
}

if (parts.includes("list")) {
  const { ctx, page } = await open({ width: 390, height: 1700 }, true);
  await page.goto(tasksUrl, { waitUntil: "domcontentloaded" });
  await page.getByText("Mobile menu with a slide-in panel").first().waitFor({ timeout: 90000 });
  await page.waitForTimeout(1500);
  say("list text", await page.locator("main").innerText());
  await both(page, "list");
  await ctx.close();
}

if (parts.includes("panel")) {
  const { ctx, page } = await open({ width: 1440, height: 2300 });
  for (const [name, key, wait] of [["panel-criteria", "crumbs", "The article itself is not a link"], ["panel-blocked", "cert", "Waits for the hosting provider"], ["panel-workers", "menu", "Focus stays inside the open panel"]]) {
    await page.goto(`${tasksUrl}?panel=${seed.T[key]}`, { waitUntil: "domcontentloaded" });
    await page.getByText(wait).first().waitFor({ timeout: 90000 });
    await page.waitForTimeout(2500);
    say(name, await page.getByText(wait).first().evaluate((el) => {
      let node = el;
      while (node.parentElement && node.getBoundingClientRect().height < 700) node = node.parentElement;
      return node.innerText;
    }));
    await both(page, name);
    if (key === "crumbs") {
      // The Activity tab: comments with the two review badges, and the list of activities.
      await page.getByRole("tab", { name: /Activity/ }).first().click().catch(async () => { await page.getByRole("button", { name: /^Activity/ }).last().click(); });
      await page.getByText("VERDICT").first().waitFor({ timeout: 30000 }).catch(() => console.log("  no verdict comment visible"));
      await page.waitForTimeout(1500);
      await both(page, "panel-activity");
    }
  }
  await ctx.close();
}

if (parts.includes("assign")) {
  const { ctx, page } = await open({ width: 1440, height: 1100 });
  await page.goto(`${tasksUrl}?panel=${seed.T.video}`, { waitUntil: "domcontentloaded" });
  await page.getByText("The video on the start page has 14 MB.").nth(1).waitFor({ timeout: 90000 });
  await page.waitForTimeout(2000);
  say("assign buttons", (await page.getByRole("button").allInnerTexts()).filter(Boolean).join(" ; "));
  await page.getByRole("button", { name: /^Assign/ }).last().click();
  const dialog = page.getByRole("dialog").last();
  await dialog.getByText(/Assign/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  say("assign", await dialog.innerText());
  await both(page, "assign");
  // Choose an agent, so that the selected option and the notes show.
  await dialog.getByText("Assign to specific Agent").click();
  await page.waitForTimeout(1200);
  await dialog.getByText("Atlas").first().click({ timeout: 5000 }).catch(() => console.log("  no agent to choose"));
  await page.waitForTimeout(1500);
  say("assign chosen", await dialog.innerText());
  await both(page, "assign-chosen");
  await ctx.close();
}

if (parts.includes("dag")) {
  const { ctx, page } = await open({ width: 1440, height: 1100 });
  await page.goto(tasksUrl, { waitUntil: "domcontentloaded" });
  await page.getByText("Mobile menu with a slide-in panel").first().waitFor({ timeout: 90000 });
  await page.getByRole("button", { name: "DAG" }).click();
  await page.locator(".react-flow__node").first().waitFor({ timeout: 60000 });
  await page.waitForTimeout(2500);
  const facts = () => page.evaluate(() => {
    const css = (el, prop) => el ? getComputedStyle(el)[prop] : null;
    const edge = document.querySelector(".react-flow__edge-path");
    const marker = document.querySelector(".react-flow__arrowhead polyline, marker polyline, marker path");
    const dots = document.querySelector(".react-flow__background circle, .react-flow__background path");
    const node = document.querySelector(".react-flow__node");
    return {
      dark: document.documentElement.classList.contains("dark"),
      kindTask: getComputedStyle(document.documentElement).getPropertyValue("--kind-task").trim(),
      edgeStroke: css(edge, "stroke"), markerStroke: css(marker, "stroke"), markerFill: css(marker, "fill"),
      backgroundDots: dots ? css(dots, "fill") + " / " + css(dots, "stroke") : null,
      pane: css(document.querySelector(".react-flow"), "backgroundColor"),
      nodes: document.querySelectorAll(".react-flow__node").length, edges: document.querySelectorAll(".react-flow__edge").length,
      firstNode: node ? node.innerText.replace(/\n+/g, " | ").slice(0, 120) : null,
    };
  });
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    say(`dag ${t}`, JSON.stringify(await facts()));
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${OUT}/dag-${t}.png` });
  }
  // Nearer, so that the statuses, the priority dots and the arrow heads can be read.
  await theme(page, "light");
  for (let i = 0; i < 4; i++) { await page.locator(".react-flow__controls-zoomin").click(); await page.waitForTimeout(350); }
  await page.waitForTimeout(800);
  await both(page, "dag-near", page, { clip: { x: 252, y: 220, width: 1156, height: 850 } });
  await ctx.close();
}

if (parts.includes("graph")) {
  const { ctx, page } = await open({ width: 1440, height: 1000 });
  await page.goto(`${BASE}/projects/${seed.help}/graph`, { waitUntil: "domcontentloaded" });
  await page.locator("canvas").first().waitFor({ timeout: 90000 });
  await page.waitForTimeout(4000);
  // Count the pixels of the canvas that have exactly the value of a role, in the theme that is on. No reload between the themes.
  const ROLES = ["background", "card", "kind-idea", "kind-proposal", "kind-task", "kind-document", "muted-foreground",
    "status-open-surface", "status-assigned-surface", "status-in-progress-surface", "status-to-verify-surface", "status-done-surface", "status-closed-surface",
    "status-open-border", "status-in-progress-border", "info-surface", "warning-surface", "success-surface", "secondary"];
  const count = () => page.evaluate((roles) => {
    const canvas = document.querySelector("canvas");
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    const style = getComputedStyle(document.documentElement);
    // A build writes "#FFFFFF" as "#fff". Two roles can have one value: the pixel then counts for the role named last.
    const hex = (role) => { const v = style.getPropertyValue("--" + role).trim().slice(1); return parseInt(v.length === 3 ? v.replace(/./g, "$&$&") : v, 16); };
    const wanted = new Map(roles.map((role) => [hex(role), role]));
    const found = Object.fromEntries(roles.map((role) => [role, 0]));
    for (let i = 0; i < data.length; i += 4) {
      const role = wanted.get((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
      if (role) found[role] += 1;
    }
    return { dark: document.documentElement.classList.contains("dark"), found };
  }, ROLES);
  const filter = page.locator("div").filter({ hasText: /^Ideas/ }).last();
  say("graph filter box", JSON.stringify(await page.evaluate(() => {
    const label = [...document.querySelectorAll("label")].find((l) => l.textContent.trim() === "Documents");
    const card = label.closest("[data-slot='card']") ?? label.closest("div.shadow-sm");
    const l = label.getBoundingClientRect(), c = card.getBoundingClientRect();
    return { boxWidth: c.width, labelRight: l.right, boxRight: c.right, labelScrollWidth: label.scrollWidth, labelClientWidth: label.clientWidth };
  })));
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    await page.waitForTimeout(800);
    say(`graph ${t}`, JSON.stringify(await count()));
    await page.mouse.move(0, 0);
    await page.screenshot({ path: `${OUT}/graph-${t}.png` });
  }
  // Back to light on the same page: the first counts must come back.
  await theme(page, "light");
  await page.waitForTimeout(800);
  say("graph light again", JSON.stringify(await count()));
  // A search without a result, and a selected card with its bar.
  await page.getByPlaceholder(/Search nodes/).fill("zzzz");
  await page.waitForTimeout(800);
  say("graph no match", await page.getByTestId("graph-search-no-matches").innerText().catch(() => "not shown"));
  await both(page, "graph-no-match", page, { clip: { x: 1040, y: 100, width: 400, height: 260 } });
  await page.getByPlaceholder(/Search nodes/).fill("search");
  await page.waitForTimeout(1200);
  await both(page, "graph-search");
  await ctx.close();
}

if (parts.includes("start")) {
  // "Start Work" on a task of the signed-in person that waits for another task: the dialog with "Start anyway".
  const { ctx, page } = await open({ width: 1440, height: 1100 });
  await page.goto(`${tasksUrl}?panel=${seed.T.alt}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Start Work" }).waitFor({ timeout: 90000 });
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Start Work" }).click();
  const dialog = page.getByRole("dialog").last();
  await dialog.waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  say("start dialog", await dialog.innerText());
  await both(page, "start-dialog");
  await ctx.close();
}

if (parts.includes("gate")) {
  // Drag a task with a failed criterion from To Verify to Done: the board answers with the dialog of the criteria.
  const { ctx, page } = await open({ width: 1440, height: 1100 });
  await page.goto(tasksUrl, { waitUntil: "domcontentloaded" });
  const card = page.getByText("Breadcrumbs on article pages").first();
  await card.waitFor({ timeout: 90000 });
  await page.waitForTimeout(1500);
  const from = await card.boundingBox();
  const to = await page.getByText("Map old addresses to new ones").first().boundingBox();
  await page.mouse.move(from.x + 40, from.y + 10);
  await page.mouse.down();
  for (let i = 1; i <= 25; i++) {
    await page.mouse.move(from.x + 40 + ((to.x + 60 - from.x - 40) * i) / 25, from.y + 10 + ((to.y + 40 - from.y - 10) * i) / 25);
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(400);
  await page.mouse.up();
  const dialog = page.getByRole("dialog").last();
  await dialog.waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500);
  say("gate dialog", await dialog.innerText());
  await both(page, "gate-dialog");
  await ctx.close();
}
await browser.close();
