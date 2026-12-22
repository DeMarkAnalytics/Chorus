import postcss from "../node_modules/.pnpm/postcss@8.5.28/node_modules/postcss/lib/postcss.mjs";
import tw from "@tailwindcss/postcss";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
const css = readFileSync("src/app/globals.css", "utf8");
const out = await postcss([tw({ base: process.cwd() })]).process(css, { from: "src/app/globals.css" });
writeFileSync(".harness-tmp/out.css", out.css);
const browser = await chromium.launch();
const res = [];
for (const [vw, label] of [[1280, "desktop"], [640, "sm-640"], [639, "below-sm-639"], [320, "min-320"]]) {
  for (const v of ["before", "after"]) {
    const w = Math.min(672, vw - 32) - 48 - 2;
    for (const theme of ["light", "dark"]) {
      const page = await browser.newPage({ viewport: { width: vw, height: 900 } });
      await page.setContent(`<!doctype html><html class="${theme}"><head><style>${out.css}</style></head><body class="bg-background text-foreground" style="padding:16px"><div style="width:${w}px;margin:0 auto" id="root">${readFileSync(`.harness-tmp/${v}.html`, "utf8")}</div></body></html>`);
      const m = await page.evaluate(() => {
        const g = document.querySelector('[aria-label="Hour"], [aria-label="Hours"]') ;
        const grids = [...document.querySelectorAll('[data-slot="toggle-group"]')];
        const hour = grids.find((x) => x.querySelectorAll('button').length === 24);
        const r = hour.getBoundingClientRect(); const b = hour.querySelector("button").getBoundingClientRect();
        const rows = new Set([...hour.querySelectorAll("button")].map((x) => Math.round(x.getBoundingClientRect().top))).size;
        const root = document.getElementById("root");
        return { gridW: r.width, gridH: r.height, btnW: b.width, btnH: b.height, rows, overflow: root.scrollWidth > root.clientWidth || hour.scrollWidth > hour.clientWidth, first: hour.querySelector("button").textContent };
      });
      res.push({ vw, label, v, theme, contentW: w, ...m });
      if (theme === "dark" && (label === "desktop" || label === "min-320")) {
        const el = (await page.evaluateHandle(() => [...document.querySelectorAll('[data-slot="toggle-group"]')].find((x) => x.querySelectorAll("button").length === 24))).asElement();
        await el.screenshot({ path: `.harness-tmp/${v}-${label}.png` });
      }
      await page.close();
    }
  }
}
await browser.close();
console.table(res.filter((r) => r.theme === "light").map(({ theme, ...r }) => ({ ...r, gridW: +r.gridW.toFixed(1), gridH: +r.gridH.toFixed(1), btnW: +r.btnW.toFixed(1), btnH: +r.btnH.toFixed(1) })));
console.log("dark overflow:", res.filter((r) => r.theme === "dark" && r.overflow).length);
