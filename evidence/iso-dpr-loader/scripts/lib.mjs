// Shared helpers for the DPR-aware furniture loader check (task 0f594d1e).
import { chromium } from "/home/dev/worktrees/iso-furniture-dpr-loader/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

export const BASE = "http://localhost:8739";
const PW = readFileSync("/home/dev/worktrees/iso-furniture-dpr-loader/.env", "utf8").match(/DEFAULT_PASSWORD="(.*)"/)[1];

export function sql(text, vars = []) {
  return execFileSync("docker", ["exec", "-i", "marvin-iso-layout-pg", "psql", "-U", "postgres", "-d", "dprloader", "-At", "-v", "ON_ERROR_STOP=1", ...vars.flatMap((v) => ["-v", v])], { input: text, encoding: "utf8" });
}

// Keep sessions and reported activities fresh (reported TTL is 15 min).
export const touch = () => sql(`UPDATE "AgentSession" SET "lastActiveAt"=now(), "reportedActivityAt"=now(), "updatedAt"=now(); UPDATE "Agent" SET "lastActiveAt"=now();`);

export async function launch({ dpr = 1, theme = "light", viewport = { width: 1440, height: 1000 } } = {}) {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr });
  await ctx.addInitScript((t) => { localStorage.setItem("chorus-theme", t); }, theme);
  const r = await ctx.request.post(`${BASE}/api/auth/default-login`, { data: { email: "admin@chorus.local", password: PW } });
  if (!r.ok()) throw new Error(`login ${r.status()}`);
  return { browser, ctx };
}

export async function openWorkspace(page, { expectCanvas = true } = {}) {
  await page.goto(`${BASE}/projects`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Online agents — open details" }).click();
  await page.getByRole("button", { name: "Open pixel workspace" }).click();
  const dialog = page.getByRole("dialog", { name: /Workspace$/ });
  await dialog.waitFor();
  const canvas = dialog.locator('[data-testid="pixel-canvas"]');
  if (expectCanvas) await canvas.waitFor();
  return { dialog, canvas };
}

export const caption = (dialog) => dialog.locator("span.pointer-events-none").first().innerText().catch(() => "");

/** Record every response under /iso/ over CDP with the HTTP cache off: URL, status, body bytes and bytes on the wire. */
export async function recordIso(ctx, page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  const reqs = new Map();
  const asked = [];
  cdp.on("Network.requestWillBeSent", (e) => { if (e.request.url.includes("/iso/")) asked.push(e.request.url.split("/iso/")[1]); });
  cdp.on("Network.responseReceived", (e) => { if (e.response.url.includes("/iso/")) reqs.set(e.requestId, { file: e.response.url.split("/iso/")[1], status: e.response.status }); });
  cdp.on("Network.dataReceived", (e) => { const r = reqs.get(e.requestId); if (r) r.body = (r.body ?? 0) + e.dataLength; });
  cdp.on("Network.loadingFinished", (e) => { const r = reqs.get(e.requestId); if (r) r.wire = e.encodedDataLength; });
  return { cdp, rows: () => [...reqs.values()], asked: () => [...asked] };
}

/** Group recorded /iso/ responses and total the PNG bytes the budget caps count (prop frames plus the character PNGs). */
export function summarize(rows) {
  const sum = (list, k = "body") => list.reduce((n, r) => n + (r[k] ?? 0), 0);
  const pick = (test) => rows.filter((r) => test(r.file));
  const set = (list) => ({ files: list.length, bytes: sum(list), wire: sum(list, "wire"), not200: list.filter((r) => r.status !== 200).length });
  const p1 = pick((f) => f.startsWith("props/") && f.endsWith("@1x.png"));
  const p2 = pick((f) => f.startsWith("props/") && f.endsWith("@2x.png"));
  const cp = pick((f) => f.startsWith("characters/") && f.endsWith(".png"));
  const json = pick((f) => f.endsWith(".json"));
  const png = pick((f) => f.endsWith(".png"));
  return { props1x: set(p1), props2x: set(p2), characterPngs: set(cp), manifests: set(json), allPngs: set(png), everything: set(rows) };
}

/** Init script: note which image files are blitted to any 2D canvas (the scene and its cached floor). */
export function watchBlits(ctx) {
  return ctx.addInitScript(() => {
    const seen = (window.__blits = { "1x": 0, "2x": 0, characters: 0, other: 0 });
    const hook = (proto) => {
      const draw = proto.drawImage;
      proto.drawImage = function (img, ...a) {
        if (img instanceof HTMLImageElement) {
          const s = img.src;
          if (s.includes("/iso/props/")) seen[s.endsWith("@2x.png") ? "2x" : s.endsWith("@1x.png") ? "1x" : "other"]++;
          else if (s.includes("/iso/characters/")) seen.characters++;
          else seen.other++;
        }
        return draw.call(this, img, ...a);
      };
    };
    hook(CanvasRenderingContext2D.prototype);
    if (typeof OffscreenCanvasRenderingContext2D !== "undefined") hook(OffscreenCanvasRenderingContext2D.prototype);
  });
}
