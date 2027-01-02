// Corner radius of the type tags, read from the running page. Usage: node rad.mjs
// Prints, per screen and theme, every tag (class of src/lib/type-tag.ts) with its computed radius and size,
// and writes rad.json with the place of the first tag in the 2x pictures of out/, for the pixel reading (radpx.py).
import { readFileSync, writeFileSync } from "node:fs";
import { pw, BASE, DIR, theme } from "./lib.mjs";
const seed = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const project = `/projects/${seed.web}`;
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const screens = [
  ["board", `${project}/proposals`, "Blog with categories", { width: 1440, height: 1240 }],
  ["documents", `${project}/documents`, "Tech Design", { width: 1440, height: 1400 }],
  ["document-page", `${project}/documents/${seed.D.tech}`, "Tech Design", { width: 1440, height: 1100 }],
  ["proposal-draft", `${project}/proposals/${seed.P.blog}`, "Blog with categories", { width: 1440, height: 1400 }],
];
const places = {};
let bad = 0;
for (const [name, path, text, viewport] of screens) {
  const ctx = await browser.newContext({ viewport, storageState: DIR + "/state.json", deviceScaleFactor: 2 });
  await ctx.addInitScript(() => { localStorage.setItem("chorus-locale", "en"); });
  const page = await ctx.newPage();
  await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
  await page.getByText(text).first().waitFor({ timeout: 60000 });
  await page.waitForTimeout(1500);
  for (const t of ["light", "dark"]) {
    await theme(page, t);
    const all = await page.evaluate(() => [...document.querySelectorAll(".rounded-sm.bg-secondary.text-muted-foreground, .rounded.bg-secondary.text-muted-foreground")]
      .filter((el) => el.getClientRects().length)
      .map((el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return { tag: el.classList.contains("rounded-sm"), text: el.textContent.trim().slice(0, 24), radius: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].join(" "), height: Math.round(r.height * 10) / 10, x: r.left, y: r.top, w: r.width, background: cs.backgroundColor, border: cs.borderTopWidth + " " + cs.borderTopColor }; }));
    // A gray chip with the bare class `rounded` is not a type tag (the version of a document): listed, not judged.
    const chips = all.filter((x) => !x.tag);
    const tags = all.filter((x) => x.tag);
    if (chips.length) console.log(`[${name} ${t}] other gray chips, not type tags: ${chips.map((x) => `"${x.text}" ${x.radius.split(" ")[0]}`).join(", ")}`);
    const radii = [...new Set(tags.map((x) => x.radius))];
    bad += radii.filter((r) => r !== "4px 4px 4px 4px").length + (tags.length ? 0 : 1);
    console.log(`[${name} ${t}] ${tags.length} tags; radius: ${radii.join(" / ") || "none"}; heights: ${[...new Set(tags.map((x) => x.height))].join(", ")}; texts: ${[...new Set(tags.map((x) => x.text))].join(", ")}`);
    await page.screenshot({ path: `${DIR}/rad/${name}-${t}.png` });
    if (tags.length) places[`${name}-${t}`] = { x: tags[0].x * 2, y: tags[0].y * 2, w: tags[0].w * 2, h: tags[0].height * 2, text: tags[0].text };
  }
  await ctx.close();
}
writeFileSync(DIR + "/rad.json", JSON.stringify(places, null, 1));
await browser.close();
console.log(bad ? `FAIL: ${bad} screens with a tag radius other than 4 px, or without a tag` : "ok: every tag has 4 px on all four corners");
process.exit(bad ? 1 : 0);
