// Reads what the live scene actually draws: each character's clip, atlas view and flip, its position, and every name tag.
// usage: node probe.mjs <dpr>
import { launch, openWorkspace, watchConsole, caption, touch, setStates, ping, BASELINE, BASE } from "./lib.mjs";
import { writeFileSync } from "node:fs";

const dpr = Number(process.argv[2] ?? "1");
const WALKERS = { Atlas: "idle", Zed: "working", Kepler: "planning", Orion: "working", Sol: "waiting" };
setStates(BASELINE);
touch();
const { browser, ctx } = await launch({ dpr });
await ctx.addInitScript(() => {
  const P = (window.__probe = { frames: [], strips: {}, on: false, minGap: 80 });
  const ids = new WeakMap();
  let next = 1;
  const idOf = (o) => { if (!ids.has(o)) ids.set(o, next++); return ids.get(o); };
  const isPixel = (c) => c?.canvas?.dataset?.testid === "pixel-canvas";
  let cur = null;
  let last = -1e9;
  const hookBlit = (proto) => {
    const draw = proto.drawImage;
    proto.drawImage = function (img, ...a) {
      if (!isPixel(this)) {
        // A tinted strip being built: remember which atlas cell its first frame came from.
        if (a.length === 8 && img instanceof HTMLImageElement && img.src.endsWith("/characters.png")) {
          const id = idOf(this.canvas);
          P.strips[id] ??= { sx: a[0], sy: a[1], w: this.canvas.width, h: this.canvas.height };
        }
      } else if (cur) {
        const t = this.getTransform();
        if (a.length === 8) {
          cur.chars.push({ strip: idOf(img), srcX: a[0], cellW: a[2], flip: t.a < 0, x: t.e / Math.abs(t.a), y: t.f / t.d, dx: a[4], dy: a[5], dw: a[6], dh: a[7], seq: cur.seq++ });
        } else if (a.length === 4) {
          if (img instanceof HTMLImageElement) { cur.props++; if (cur.leaders) cur.propsAfterTags++; cur.seq++; }
          else if (cur.leaders) cur.tags.push({ x: a[0], y: a[1], w: a[2], h: a[3], seq: cur.seq++ });
          else { cur.placeholders++; cur.seq++; }
        }
      }
      return draw.call(this, img, ...a);
    };
  };
  hookBlit(CanvasRenderingContext2D.prototype);
  if (typeof OffscreenCanvasRenderingContext2D !== "undefined") hookBlit(OffscreenCanvasRenderingContext2D.prototype);
  const C = CanvasRenderingContext2D.prototype;
  const clear = C.clearRect;
  C.clearRect = function (...a) {
    if (isPixel(this)) {
      const now = performance.now();
      if (P.on && now - last >= P.minGap) { last = now; cur = { t: now, chars: [], tags: [], pills: [], props: 0, placeholders: 0, propsAfterTags: 0, leaders: false, seq: 0, cssW: this.canvas.clientWidth }; P.frames.push(cur); }
      else cur = null;
    }
    return clear.apply(this, a);
  };
  const stroke = C.stroke;
  C.stroke = function (...a) { if (cur && isPixel(this)) cur.leaders = true; return stroke.apply(this, a); };
  const fillRect = C.fillRect;
  C.fillRect = function (...a) { if (cur && isPixel(this) && this.fillStyle === "rgba(255, 255, 255, 0.85)") cur.pills.push({ x: a[0], y: a[1], w: a[2], h: a[3] }); return fillRect.apply(this, a); };
});
const page = await ctx.newPage();
const log = watchConsole(page);
const { dialog, canvas } = await openWorkspace(page);
await page.waitForTimeout(7000);
const sheet = await (await ctx.request.get(`${BASE}/iso/characters/characters.json`)).json();

await page.evaluate(() => { window.__probe.on = true; });
await page.waitForTimeout(3000);
const tWalk = await page.evaluate(() => performance.now());
setStates({ ...BASELINE, ...WALKERS });
await ping(ctx);
await page.waitForTimeout(21000);
const data = await page.evaluate(() => { const p = window.__probe; p.on = false; return { frames: p.frames, strips: p.strips }; });
const box = await canvas.boundingBox();
writeFileSync(`out/probe-${dpr}x.json`, JSON.stringify({ dpr, tWalk, canvas: box, caption: await caption(dialog), walkers: WALKERS, sheet: { frameSize: sheet.frameSize, anchor: sheet.anchor, clips: sheet.clips }, ...data, console: log }));
console.log(JSON.stringify({ frames: data.frames.length, strips: Object.keys(data.strips).length, caption: await caption(dialog), console: log }));
await browser.close();
setStates(BASELINE);
