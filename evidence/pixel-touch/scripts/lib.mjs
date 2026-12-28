// Shared helpers for the Pixel View zoom and pan checks (task a9bdd335). Runs against a production build of the worktree.
import { chromium, firefox, webkit } from "/home/dev/worktrees/pixel-touch/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

export const BASE = process.env.PTOUCH_BASE ?? "http://localhost:8764";
const ENV = readFileSync("/home/dev/worktrees/pixel-touch/.env", "utf8");
const USER = ENV.match(/DEFAULT_USER="(.*)"/)[1];
const PW = ENV.match(/DEFAULT_PASSWORD="(.*)"/)[1];
export const SIZE_KEY = "chorus-pixel-view-size";

export function sql(text, vars = []) {
  return execFileSync("docker", ["exec", "-i", "marvin-ptouch-pg", "psql", "-U", "postgres", "-d", "postgres", "-At", "-v", "ON_ERROR_STOP=1", ...vars.flatMap((v) => ["-v", v])], { input: text, encoding: "utf8" });
}

// Keep sessions and reported activities fresh (the reported TTL is 15 min).
export const touch = () => sql(`UPDATE "AgentSession" SET "lastActiveAt"=now(), "reportedActivityAt"=now(), "updatedAt"=now() WHERE status='active'; UPDATE "Agent" SET "lastActiveAt"=now();`);

export async function launch({ engine = "chromium", dpr = 1, theme = "light", locale = "en", viewport = { width: 1440, height: 900 }, size = "normal", args = [], mobile = false, touchOnly = false, reducedMotion = "no-preference", firefoxUserPrefs = undefined } = {}) {
  const browser = engine === "firefox"
    ? await firefox.launch({ headless: true, firefoxUserPrefs })
    : engine === "webkit" ? await webkit.launch({ headless: true })
    : await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args });
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr, reducedMotion, ...(mobile ? { isMobile: true, hasTouch: true } : touchOnly ? { hasTouch: true } : {}) });
  await ctx.addInitScript(([t, key, s, l]) => {
    localStorage.setItem("chorus-theme", t);
    localStorage.setItem("chorus-locale", l);
    if (sessionStorage.getItem("pzp-seeded") === null) {
      localStorage.setItem(key, s);
      sessionStorage.setItem("pzp-seeded", "1");
    }
  }, [theme, SIZE_KEY, size, locale]);
  const r = await ctx.request.post(`${BASE}/api/auth/default-login`, { data: { email: USER, password: PW } });
  if (!r.ok()) throw new Error(`login ${r.status()} ${await r.text()}`);
  // WebKit does not send a Secure cookie over plain http, also not to localhost: the session cookie of this test
  // login is given back without the flag.
  if (engine === "webkit") await ctx.addCookies((await ctx.cookies()).map((c) => ({ ...c, secure: false })));
  return { browser, ctx };
}

export async function openWorkspace(page, { goto = true } = {}) {
  if (goto) await page.goto(`${BASE}/projects`, { waitUntil: "networkidle" });
  await page.locator('button[aria-label*="open details"], button[aria-label*="詳細"], button[aria-label*="详情"], button[aria-label*="세부"], button[aria-label*="상세"]').first().click();
  await page.locator('[data-pixel-open], button:has-text("pixel workspace"), button:has-text("ワークスペース"), button:has-text("工作区"), button:has-text("워크스페이스")').first().click();
  const dialog = page.locator('[data-slot="dialog-content"]');
  await dialog.waitFor();
  const canvas = dialog.locator('[data-testid="pixel-canvas"]');
  await canvas.waitFor();
  return { dialog, canvas, box: dialog.locator('[data-slot="pixel-scene"]') };
}

/** What the scene looks like from outside: boxes, focus, scroll, buttons. */
export const state = (page) => page.evaluate(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2) }; };
  const dialog = document.querySelector('[data-slot="dialog-content"]');
  const box = dialog?.querySelector('[data-slot="pixel-scene"]');
  const canvas = dialog?.querySelector('[data-testid="pixel-canvas"]');
  const buttons = [...(dialog?.querySelectorAll('[data-testid="pixel-zoom-buttons"] button') ?? [])].map((b) => ({ name: b.getAttribute("aria-label"), disabled: b.getAttribute("aria-disabled"), box: r(b) }));
  return {
    size: dialog?.getAttribute("data-size"),
    dialogScrollTop: dialog?.scrollTop ?? null,
    dialogScrolls: dialog ? dialog.scrollHeight > dialog.clientHeight : null,
    pageScroll: [window.scrollX, window.scrollY, document.scrollingElement?.scrollTop ?? 0],
    box: r(box), canvas: r(canvas), canvasPx: canvas ? { w: canvas.width, h: canvas.height } : null,
    canvasTop: canvas?.style.top, cursor: (box ?? canvas)?.style.cursor,
    panel: r(dialog?.querySelector("aside")),
    buttons,
    focus: document.activeElement ? (document.activeElement.getAttribute("aria-label") || document.activeElement.getAttribute("data-slot") || document.activeElement.tagName) : null,
    zoom: window.visualViewport ? +window.visualViewport.scale.toFixed(3) : null,
    dpr: window.devicePixelRatio,
  };
});

export function watchConsole(page) {
  const log = [];
  page.on("pageerror", (e) => log.push({ type: "pageerror", text: String(e) }));
  // Firefox's own notes, which the base build gets as well: an unused font preload, and its hint about scroll listeners.
  const noise = /preloaded with link preload was not used|scroll-linked positioning effect/;
  page.on("console", (m) => { if (["error", "warning"].includes(m.type()) && !noise.test(m.text())) log.push({ type: m.type(), text: m.text().slice(0, 300) }); });
  return log;
}

/** Records what the scene draws: the ellipse of the selection ring and the camera scale, read from the 2D calls. */
export const PROBE = () => {
  const m = (window.__pzp = { ellipses: [], frames: 0, images: 0, on: true });
  const P = CanvasRenderingContext2D.prototype;
  const clear = P.clearRect;
  P.clearRect = function (...a) { if (this.canvas?.dataset?.testid === "pixel-canvas") { m.frames++; m.last = { ellipses: [], images: 0, tags: [] }; } return clear.apply(this, a); };
  const ell = P.ellipse;
  P.ellipse = function (...a) { if (m.last && this.canvas?.dataset?.testid === "pixel-canvas") m.last.ellipses.push([+a[0].toFixed(2), +a[1].toFixed(2), +a[2].toFixed(2), this.strokeStyle]); return ell.apply(this, a); };
  const img = P.drawImage;
  P.drawImage = function (...a) { if (m.last && this.canvas?.dataset?.testid === "pixel-canvas") m.last.images++; return img.apply(this, a); };
};

/**
 * Records each frame of the scene: shadows (ellipses), name tags (fillText), the tallest image, and when it was drawn.
 * Zoomed or moved, the scene copies pictures it keeps on canvases of their own (the room in pieces, the area around
 * each agent). What is drawn into such a canvas is recorded with it, and counted for the frame that copies it.
 */
export const PROBE2 = () => {
  const m = (window.__pzp = { frames: 0, hist: [], last: null });
  const mine = (ctx) => ctx.canvas?.dataset?.testid === "pixel-canvas";
  const isCanvas = (src) => (typeof HTMLCanvasElement !== "undefined" && src instanceof HTMLCanvasElement) || (typeof OffscreenCanvas !== "undefined" && src instanceof OffscreenCanvas);
  // By canvas, in that canvas's own device px: { ellipses: [x, y, r, style], chars: [[l, t, r, b], scale, frameW, stripW] }.
  const kept = new WeakMap();
  // The text last written on a canvas that is not the scene's: a name tag is drawn once and copied.
  const texts = new WeakMap();
  const keptFor = (ctx) => { const c = ctx.canvas; if (!c || c.isConnected) return null; let r = kept.get(c); if (!r) kept.set(c, (r = { ellipses: [], chars: [] })); return r; };
  const P = CanvasRenderingContext2D.prototype;
  // CSS px per device px of the scene's canvas.
  // Not from the canvas's box on the page: while the window opens it is scaled by the opening animation, and a scene
  // that stands still (reduced motion) is drawn only then.
  const css = () => 1 / (window.devicePixelRatio || 1);
  // A rectangle of the context's own units in device px of its canvas.
  const dev = (ctx, x, y, w, h) => { const t = ctx.getTransform(); const xs = [x, x + w].flatMap((px) => [y, y + h].map((py) => [t.a * px + t.c * py + t.e, t.b * px + t.d * py + t.f])); return [Math.min(...xs.map((q) => q[0])), Math.min(...xs.map((q) => q[1])), Math.max(...xs.map((q) => q[0])), Math.max(...xs.map((q) => q[1]))]; };
  const clear = P.clearRect;
  P.clearRect = function (...a) {
    if (mine(this)) {
      // The frame begins by clearing all of the canvas. A smaller rectangle is the place of an agent's area, cleared for the copy.
      const r = dev(this, a[0], a[1], a[2], a[3]);
      if (r[0] <= 0 && r[1] <= 0 && r[2] >= this.canvas.width && r[3] >= this.canvas.height) {
        m.frames++; m.last = { t: performance.now(), ellipses: [], tags: [], images: 0, tallest: 0 };
        // Every frame is kept as it is drawn, the last one too: a still scene draws no later frame.
        m.hist.push(m.last); if (m.hist.length > 900) m.hist.shift();
      }
    } else if (this.canvas && kept.has(this.canvas)) kept.set(this.canvas, { ellipses: [], chars: [] });
    return clear.apply(this, a);
  };
  const ell = P.ellipse;
  P.ellipse = function (...a) {
    if (mine(this)) { if (m.last) m.last.ellipses.push([+a[0].toFixed(2), +a[1].toFixed(2), +a[2].toFixed(2), String(this.strokeStyle)]); }
    else { const k = keptFor(this); if (k) { const t = this.getTransform(); k.ellipses.push([t.a * a[0] + t.e, t.d * a[1] + t.f, a[2] * t.a, String(this.strokeStyle)]); } }
    return ell.apply(this, a);
  };
  const img = P.drawImage;
  P.drawImage = function (...a) {
    const src = a[0];
    const here = mine(this) ? m.last : null;
    const into = here ? null : mine(this) ? null : keptFor(this);
    if (here) here.images++;
    if ((here || into) && isCanvas(src)) {
      const from = kept.get(src);
      if (from && (from.ellipses.length || from.chars.length)) {
        // A kept picture copied whole: what it holds lands here, moved and scaled as the copy is.
        const [dx, dy, dw, dh] = a.length === 3 ? [a[1], a[2], src.width, src.height] : a.length === 5 ? a.slice(1) : a.slice(5);
        const [sx0, sy0, sw, sh] = a.length === 9 ? a.slice(1, 5) : [0, 0, src.width, src.height];
        const t = this.getTransform();
        const fx = (dw / sw) * t.a, fy = (dh / sh) * t.d;
        const X = (x) => t.a * dx + t.e + (x - sx0) * fx, Y = (y) => t.d * dy + t.f + (y - sy0) * fy;
        if (here) {
          const k = css(this);
          for (const e of from.ellipses) here.ellipses.push([+(X(e[0]) * k).toFixed(2), +(Y(e[1]) * k).toFixed(2), +(e[2] * fx * k).toFixed(2), e[3]]);
          for (const [r, scale, frameW, stripW] of from.chars) {
            (here.chars ??= []).push([X(r[0]) * k, Y(r[1]) * k, X(r[2]) * k, Y(r[3]) * k].map((v) => +v.toFixed(2)));
            const shown = scale * fx * k;
            if (shown > here.tallest) { here.tallest = +shown.toFixed(4); here.frameW = +(frameW * fx * k).toFixed(2); here.stripW = stripW; }
          }
        } else {
          for (const e of from.ellipses) into.ellipses.push([X(e[0]), Y(e[1]), e[2] * fx, e[3]]);
          for (const [r, scale, frameW, stripW] of from.chars) into.chars.push([[X(r[0]), Y(r[1]), X(r[2]), Y(r[3])], scale * fx, frameW * fx, stripW]);
        }
      } else if (a.length === 9 || (a.length === 5 && here)) {
        // Characters are the nine-argument draws from a tinted strip, which is a canvas. `tallest` is how large one is drawn
        // against its strip: 1 is the art's own size (strips are kept at DPR 1).
        const [x, y, w, h] = a.length === 9 ? a.slice(5) : a.slice(1);
        const r = dev(this, x, y, w, h);
        if (here) {
          // Where it lands on the canvas in CSS px, through whatever transform is set.
          const k = css(this);
          const rect = r.map((v) => +(v * k).toFixed(2));
          (a.length === 9 ? (here.chars ??= []) : (here.nameTags ??= [])).push(rect);
          // The name written on a tag's own canvas, with the tag.
          if (a.length === 5) (here.tagNames ??= []).push(texts.get(src) ?? "");
          if (a.length === 9 && a[7] / a[3] > here.tallest) { here.tallest = +(a[7] / a[3]).toFixed(4); here.frameW = +a[7].toFixed(2); here.stripW = a[3]; }
        } else {
          // In device px of the kept canvas; the size against the strip in the units it was drawn in, device px here.
          const t = this.getTransform();
          into.chars.push([r, (a[7] / a[3]) * t.a, a[7] * t.a, a[3]]);
        }
      }
    }
    return img.apply(this, a);
  };
  const ft = P.fillText;
  P.fillText = function (...a) { if (mine(this)) { if (m.last) m.last.tags.push([String(a[0]), +a[1].toFixed(2), +a[2].toFixed(2)]); } else if (this.canvas) texts.set(this.canvas, String(a[0])); return ft.apply(this, a); };
  // Name tags are written on canvases that are not in the page, which have a context type of their own.
  if (typeof OffscreenCanvasRenderingContext2D !== "undefined") {
    const O = OffscreenCanvasRenderingContext2D.prototype, oft = O.fillText;
    O.fillText = function (...a) { if (this.canvas) texts.set(this.canvas, String(a[0])); return oft.apply(this, a); };
  }
  // What the page did with the events that reach the window: were they cancelled?
  window.__ev = [];
  for (const type of ["wheel", "contextmenu", "keydown"]) window.addEventListener(type, (e) => window.__ev.push({ type, prevented: e.defaultPrevented, key: e.key, ctrl: e.ctrlKey, target: e.target?.getAttribute?.("data-testid") || e.target?.getAttribute?.("aria-label") || e.target?.tagName }), { passive: true });
};

/** The last frame with its positions in the scene box's px. Waits for a new frame first, so it is never a stale one. */
export async function frame(page, { settle = 350 } = {}) {
  if (settle) await page.waitForTimeout(settle);
  return page.evaluate(async () => {
    const m = window.__pzp;
    const n = m.frames;
    await new Promise((r) => { const tick = () => (m.frames > n + 1 ? r() : requestAnimationFrame(tick)); setTimeout(r, 600); tick(); });
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    // The base build has no scene box: its canvas is the scene.
    const box = (dialog.querySelector('[data-slot="pixel-scene"]') ?? dialog.querySelector('[data-testid="pixel-canvas"]')).getBoundingClientRect();
    const canvas = dialog.querySelector('[data-testid="pixel-canvas"]').getBoundingClientRect();
    const ox = canvas.left - box.left, oy = canvas.top - box.top;
    const f = m.last;
    const once = (list) => { const seen = new Set(); return list.filter((e) => { const k = `${Math.round(e[0] * 2)},${Math.round(e[1] * 2)},${Math.round(e[2] * 2)}`; if (seen.has(k)) return false; seen.add(k); return true; }); };
    return {
      t: f.t, frames: m.frames, tallest: f.tallest, frameW: f.frameW, stripW: f.stripW, images: f.images,
      box: { x: box.left, y: box.top, w: box.width, h: box.height }, canvas: { x: canvas.left, y: canvas.top, w: canvas.width, h: canvas.height },
      // Once each: the pictures of two agents close together hold the same shadows and rings where they overlap.
      shadows: once(f.ellipses.filter((e) => e[3] === "#000000").map((e) => [e[0] + ox, e[1] + oy, e[2]])),
      rings: once(f.ellipses.filter((e) => e[3] !== "#000000").map((e) => [e[0] + ox, e[1] + oy, e[2], e[3]])),
      tags: f.tags.map((t) => [t[0], t[1] + ox, t[2] + oy]),
      // Characters as drawn, [left, top, right, bottom]; a seated one is drawn in parts, joined here.
      chars: (f.chars ?? []).reduce((list, r) => { const same = list.find((q) => Math.abs(q[0] - r[0]) < 0.6 && Math.abs(q[2] - r[2]) < 0.6 && r[1] <= q[3] + 2 && r[3] >= q[1] - 2); if (same) { same[1] = Math.min(same[1], r[1]); same[3] = Math.max(same[3], r[3]); } else list.push([...r]); return list; }, []).map((r) => [r[0] + ox, r[1] + oy, r[2] + ox, r[3] + oy]),
      // Name tags keep their size on screen (about 15 px high); the larger five-argument draws are furniture.
      nameTags: (f.nameTags ?? []).filter((r) => r[3] - r[1] <= 30).map((r) => [r[0] + ox, r[1] + oy, r[2] + ox, r[3] + oy]),
      // The names on them, in the same order.
      tagNames: (f.tagNames ?? []).filter((_, i) => f.nameTags[i][3] - f.nameTags[i][1] <= 30),
    };
  });
}

/**
 * The camera of frame `now` against the whole-scene frame `ref`: a point p of `ref` is drawn at a * p + (bx, by).
 * Solved from the furniture shadows, which do not move; furniture outside the canvas is not drawn, so it is a vote.
 */
export function camera(ref, now) {
  // The room labels first: five known points. Furniture shadows repeat on a grid, so a few of them can be taken for others.
  return fromLabels(ref, now) ?? fromShadows(ref, now);
}
/** From the room labels, which are placed for the whole room also when they are outside the canvas. */
export function fromLabels(ref, now) {
  const pairs = ref.tags.map((t) => [t, now.tags.find((n) => n[0] === t[0])]).filter((p) => p[1]);
  if (pairs.length < 2) return null;
  let best = null;
  for (const p of pairs) for (const q of pairs) { const d = Math.hypot(p[0][1] - q[0][1], p[0][2] - q[0][2]); if (!best || d > best.d) best = { d, p, q }; }
  const a = Math.hypot(best.p[1][1] - best.q[1][1], best.p[1][2] - best.q[1][2]) / best.d;
  const bx = pairs.reduce((sum, p) => sum + p[1][1] - a * p[0][1], 0) / pairs.length, by = pairs.reduce((sum, p) => sum + p[1][2] - a * p[0][2], 0) / pairs.length;
  return { a: +a.toFixed(4), bx: +bx.toFixed(2), by: +by.toFixed(2), hit: pairs.length, of: pairs.length, labels: true };
}
function fromShadows(ref, now) {
  const radii = [...new Set(ref.shadows.map((s) => s[2]))].sort((a, b) => a - b);
  const big = radii.filter((r) => r > radii[0] * 1.5);
  const refProps = ref.shadows.filter((s) => s[2] > radii[0] * 1.5);
  if (!now.shadows.length) return null;
  const rmin = Math.min(...now.shadows.map((s) => s[2]));
  let best = null;
  for (const r0 of radii) {
    const a = rmin / r0;
    const props = now.shadows.filter((s) => big.some((r) => Math.abs(s[2] - a * r) < 0.05 * a + 0.02));
    if (!props.length) continue;
    const n0 = props[0];
    for (const c of refProps) {
      if (Math.abs(n0[2] - a * c[2]) > 0.05 * a + 0.02) continue;
      const bx = n0[0] - a * c[0], by = n0[1] - a * c[1];
      let hit = 0;
      for (const p of props) if (refProps.some((q) => Math.abs(a * q[0] + bx - p[0]) < 0.75 && Math.abs(a * q[1] + by - p[1]) < 0.75)) hit++;
      if (!best || hit > best.hit) best = { a, bx, by, hit, of: props.length };
    }
  }
  // Too few pieces in view to be sure which they are.
  if (!best || best.hit < 4 || best.hit < best.of) return null;
  return { a: +best.a.toFixed(4), bx: +best.bx.toFixed(2), by: +best.by.toFixed(2), hit: best.hit, of: best.of };
}
export const selected = (dialog) => dialog.getByRole("region", { name: "Agent activity" }).locator("h3").allInnerTexts();
export async function pick(page, dialog, name) {
  await dialog.getByRole("combobox", { name: "Inspect agent" }).click();
  await page.getByRole("option", { name, exact: true }).click();
}
