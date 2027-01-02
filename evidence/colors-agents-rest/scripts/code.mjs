// Reads the code block of a comment: its parts (tag, data attribute, classes, fill) and the contrast of each colored word, in both themes.
import { readFileSync } from "node:fs";
import { pw, BASE, DIR, theme } from "./lib.mjs";
const seed = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const seedc = JSON.parse(readFileSync(DIR + "/seedc.json", "utf8"));
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1600 }, storageState: DIR + "/state.json" });
const page = await ctx.newPage();
await page.goto(`${BASE}/projects/${seed.web}/tasks?task=${seedc.tasks.tConvert}&tab=activity`);
await page.getByText("the menu icons are SVG").first().waitFor({ timeout: 90000 });
while (await page.getByRole("button", { name: "Show more" }).count()) { await page.getByRole("button", { name: "Show more" }).first().click(); await page.waitForTimeout(300); }
await page.waitForTimeout(1500);
for (const t of ["light", "dark"]) {
  await theme(page, t);
  await page.waitForTimeout(1500);
  const out = await page.evaluate(() => {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
    const c2d = canvas.getContext("2d", { willReadFrequently: true });
    const rgba = (color) => { c2d.clearRect(0, 0, 1, 1); c2d.fillStyle = "#000"; c2d.fillStyle = color; c2d.fillRect(0, 0, 1, 1); const [r, g, b, a] = c2d.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255]; };
    const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3]));
    const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
    const background = (el) => { const layers = []; for (let n = el; n; n = n.parentElement) { const bg = rgba(getComputedStyle(n).backgroundColor); if (bg[3] > 0) layers.push(bg); if (bg[3] === 1) break; } let color = [255, 255, 255]; for (const l of layers.reverse()) color = over(l, color); return color; };
    const hex = (c) => "#" + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
    const block = document.querySelector("[data-streamdown=code-block]");
    const parts = [block, ...block.querySelectorAll("div, pre, code")].map((el) => `${el.tagName.toLowerCase()}[${el.getAttribute("data-streamdown") ?? ""}] fill ${hex(rgba(getComputedStyle(el).backgroundColor))}@${rgba(getComputedStyle(el).backgroundColor)[3]} border ${getComputedStyle(el).borderTopWidth} ${hex(rgba(getComputedStyle(el).borderTopColor))} class="${el.className.slice(0, 110)}"`);
    const words = [...block.querySelectorAll("pre span")].filter((el) => el.childElementCount === 0 && el.textContent.trim()).map((el) => ({ word: el.textContent.trim().slice(0, 18), color: hex(rgba(getComputedStyle(el).color)), on: hex(background(el)), ratio: Math.round(ratio(over(rgba(getComputedStyle(el).color), background(el)), background(el)) * 100) / 100 }));
    const seen = new Set();
    return { parts, words: words.filter((w) => !seen.has(w.color) && seen.add(w.color)) };
  });
  console.log(`== ${t}\n` + out.parts.join("\n") + "\n" + out.words.map((w) => `  ${w.color} on ${w.on}: ${w.ratio}  (${w.word})`).join("\n"));
}
await browser.close();
