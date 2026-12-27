// Puts each approved frame next to the screenshot of the built app. usage: node compose.mjs <commit>
import { chromium } from "/home/dev/worktrees/pixel-zoom-pan/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.mjs";
import { readFileSync, mkdirSync } from "node:fs";
const commit = process.argv[2] ?? "";
const F = "/home/dev/design-gen/pzp/frames", S = "/home/dev/design-gen/pzp/h/out/shots", OUT = "/home/dev/design-gen/pzp/h/out/compare";
mkdirSync(OUT, { recursive: true });
const img = (file) => `data:image/png;base64,${readFileSync(file).toString("base64")}`;
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 2300, height: 900 }, deviceScaleFactor: 1 });
const css = (dark) => `body{margin:0;padding:24px;font:15px/1.4 system-ui,sans-serif;background:${dark ? "#161412" : "#f3f1ec"};color:${dark ? "#eee" : "#222"}}
 .row{display:flex;gap:24px;align-items:flex-start}.col{flex:1;min-width:0}h2{font-size:17px;margin:0 0 10px}img{max-width:100%;display:block;border:1px solid ${dark ? "#444" : "#ccc"}}
 .grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.grid p{margin:0 0 6px;font-weight:600}.grid img{width:100%}`;
const render = async (name, dark, left, right) => {
  await page.setContent(`<style>${css(dark)}</style><div class="row"><div class="col"><h2>Approved frame</h2>${left}</div><div class="col"><h2>Built app, Chromium${commit ? `, commit ${commit}` : ""}</h2>${right}</div></div>`);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
  console.log(name);
};
for (const theme of ["light", "dark"]) {
  const dark = theme === "dark";
  await render(`normal-whole-${theme}`, dark, `<img src="${img(`${F}/normal-whole-${theme}.png`)}">`, `<img src="${img(`${S}/normal-whole-${theme}.png`)}">`);
  await render(`full-zoomed-details-${theme}`, dark, `<img src="${img(`${F}/full-zoomed-details-${theme}.png`)}">`, `<img src="${img(`${S}/full-zoomed-details-${theme}.png`)}">`);
  const cells = [["1-normal", "Normal"], ["2-hover", "Hover"], ["3-keyboard-focus", "Keyboard focus"], ["4-disabled-whole-scene", "Disabled: the whole scene shows"], ["5-disabled-with-focus", "Disabled, with keyboard focus"]]
    .map(([file, label]) => `<div><p>${label}</p><img src="${img(`${S}/buttons-${file}-${theme}.png`)}"></div>`).join("") + `<div><p>The scene has keyboard focus</p><img src="${img(`${S}/scene-focus-${theme}.png`)}"></div>`;
  await render(`buttons-${theme}`, dark, `<img src="${img(`${F}/buttons-${theme}.png`)}">`, `<div class="grid">${cells}</div>`);
}
await browser.close();
