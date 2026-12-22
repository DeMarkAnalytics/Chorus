// How large prop frames are drawn, in device px per source px, at one DPR. usage: node scale.mjs <dpr> [width]
import { launch, openWorkspace, touch } from "./lib.mjs";
const dpr = Number(process.argv[2] ?? "2");
const width = Number(process.argv[3] ?? "1440");
touch();
const { browser, ctx } = await launch({ dpr, viewport: { width, height: 1000 } });
await ctx.addInitScript(() => {
  const S = (window.__scale = { n: 0, min: Infinity, max: 0, files: {} });
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (img, ...a) {
    if (img instanceof HTMLImageElement && img.src.includes("/iso/props/") && a.length === 4) {
      const k = (a[2] * Math.abs(this.getTransform().a)) / img.naturalWidth;
      S.n++; S.min = Math.min(S.min, k); S.max = Math.max(S.max, k);
      S.files[img.src.endsWith("@2x.png") ? "2x" : "1x"] = 1;
    }
    return draw.call(this, img, ...a);
  };
});
const page = await ctx.newPage();
const { canvas } = await openWorkspace(page);
await page.waitForTimeout(7000);
console.log(JSON.stringify({ dpr, viewport: width, canvas: await canvas.boundingBox(), ...(await page.evaluate(() => window.__scale)) }));
await browser.close();
