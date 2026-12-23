// Shared helpers for the Pixel View full-size checks (task c7d190e5). Runs against a production build of the worktree.
import { chromium } from "/home/dev/worktrees/pixel-view-full-size/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

export const BASE = process.env.PVFS_BASE ?? "http://localhost:8741";
const PW = readFileSync("/home/dev/worktrees/pixel-view-full-size/.env", "utf8").match(/DEFAULT_PASSWORD="(.*)"/)[1];
export const SIZE_KEY = "chorus-pixel-view-size";

export function sql(text, vars = []) {
  return execFileSync("docker", ["exec", "-i", "marvin-iso-layout-pg", "psql", "-U", "postgres", "-d", "pvfs", "-At", "-v", "ON_ERROR_STOP=1", ...vars.flatMap((v) => ["-v", v])], { input: text, encoding: "utf8" });
}

// Keep sessions and reported activities fresh (the reported TTL is 15 min).
export const touch = () => sql(`UPDATE "AgentSession" SET "lastActiveAt"=now(), "reportedActivityAt"=now(), "updatedAt"=now() WHERE status='active'; UPDATE "Agent" SET "lastActiveAt"=now();`);

/**
 * A logged-in browser context. `scrollbars: "classic"` makes Chrome draw scrollbars that take layout space, as on
 * Windows and most Linux desktops; headless Chrome otherwise uses overlay scrollbars that take none.
 */
export async function launch({ dpr = 1, theme = "light", viewport = { width: 1440, height: 900 }, size, scrollbars = "classic", args = [], mobile = false } = {}) {
  const browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: [...(scrollbars === "classic" ? ["--disable-features=OverlayScrollbar,OverlayScrollbars", "--hide-scrollbars=false"] : []), ...args],
    ignoreDefaultArgs: scrollbars === "classic" ? ["--hide-scrollbars"] : [],
  });
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr, ...(mobile ? { isMobile: true, hasTouch: true } : {}) });
  await ctx.addInitScript(([t, key, s]) => {
    localStorage.setItem("chorus-theme", t);
    if (s !== undefined && sessionStorage.getItem("pvfs-seeded") === null) {
      if (s === null) localStorage.removeItem(key); else localStorage.setItem(key, s);
      sessionStorage.setItem("pvfs-seeded", "1");
    }
  }, [theme, SIZE_KEY, size]);
  const r = await ctx.request.post(`${BASE}/api/auth/default-login`, { data: { email: "admin@chorus.local", password: PW } });
  if (!r.ok()) throw new Error(`login ${r.status()}`);
  return { browser, ctx };
}

export async function openWorkspace(page, { expectCanvas = true, goto = true } = {}) {
  if (goto) await page.goto(`${BASE}/projects`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Online agents — open details" }).click();
  await page.getByRole("button", { name: "Open pixel workspace" }).click();
  const dialog = page.getByRole("dialog", { name: /Workspace$/ });
  await dialog.waitFor();
  const canvas = dialog.locator('[data-testid="pixel-canvas"]');
  if (expectCanvas) await canvas.waitFor();
  return { dialog, canvas };
}

export const caption = (dialog) => dialog.locator("span.pointer-events-none").first().innerText().catch(() => "");

/** Boxes of the window, the scene area and the canvas, the page's own scroll state, and whether the window scrolls. */
export const boxes = (page) => page.evaluate(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2) }; };
  const dialog = document.querySelector('[role="dialog"]');
  const area = dialog?.querySelector('[data-testid="pixel-scene-area"]');
  const canvas = dialog?.querySelector('[data-testid="pixel-canvas"]');
  const flat = dialog?.querySelector('[data-testid="pixel-flat-scene"]');
  return {
    viewport: { w: window.innerWidth, h: window.innerHeight, clientW: document.documentElement.clientWidth, clientH: document.documentElement.clientHeight },
    size: dialog?.getAttribute("data-size"),
    dialog: r(dialog),
    dialogScroll: dialog ? { scrollH: dialog.scrollHeight, clientH: dialog.clientHeight, clientW: dialog.clientWidth, offsetW: dialog.offsetWidth, scrolls: dialog.scrollHeight > dialog.clientHeight } : null,
    area: r(area),
    canvas: r(canvas),
    canvasPx: canvas ? { w: canvas.width, h: canvas.height } : null,
    flat: r(flat),
    flatScroll: flat?.parentElement ? { scrollH: flat.parentElement.scrollHeight, clientH: flat.parentElement.clientHeight } : null,
    panel: r(dialog?.querySelector("aside")),
    sizeButton: dialog ? [...dialog.querySelectorAll("button")].filter((b) => /Full size|Normal size/.test(b.textContent)).map((b) => b.textContent.trim()) : [],
  };
});

export function watchConsole(page) {
  const log = [];
  page.on("pageerror", (e) => log.push({ type: "pageerror", text: String(e) }));
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) log.push({ type: m.type(), text: m.text().slice(0, 300) }); });
  return log;
}
