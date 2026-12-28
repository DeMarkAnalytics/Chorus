// Screenshots for the pull request (acceptance criterion 5): the four phone states of the approved frames, an upright
// phone with the whole scene and details open, and a tablet. Real touch input. usage: node shots.mjs [outdir=out/shots]
import { open, tap, pinch, drag, frame, state, DEVICES } from "./touchlib.mjs";
import { selected } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
const dir = new URL(`./${process.argv[2] ?? "out/shots"}/`, import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tags = (f) => f.nameTags.map((r, i) => ({ r, name: f.tagNames[i] })).filter((t) => t.name);
const notes = [];
const WHO = "Quill";

/** Taps the tag of `name`, which opens the details. */
async function pick(s, name) {
  const b = (await state(s.page)).box;
  const f = await frame(s.page, { settle: 500 });
  const t = tags(f).find((x) => x.name === name && x.r[0] > 60 && x.r[2] < b.w - 4 && x.r[1] > 4 && x.r[3] < b.h - 4);
  if (!t) return null;
  await tap(s.cdp, { x: b.x + (t.r[0] + t.r[2]) / 2, y: b.y + (t.r[1] + t.r[3]) / 2 });
  await wait(900);
  return selected(s.dialog).catch(() => []);
}
/** Pinches in around the tag of `name` until agents are about `tall` px tall, from the whole scene. */
async function zoomOn(s, name, factor) {
  const b = (await state(s.page)).box;
  const f = await frame(s.page, { settle: 500 });
  const t = tags(f).find((x) => x.name === name);
  const mid = { x: b.x + (t.r[0] + t.r[2]) / 2, y: b.y + t.r[3] + 6 };
  await pinch(s.cdp, mid, 60, 60 * factor);
  await wait(900);
  // Towards the middle of the open part, so the agent is not at the very edge of the picture.
  const g = await frame(s.page, { settle: 500 });
  const u = tags(g).find((x) => x.name === name);
  if (u) {
    const want = { x: b.w * 0.45, y: b.h * 0.42 };
    const at = { x: (u.r[0] + u.r[2]) / 2, y: (u.r[1] + u.r[3]) / 2 };
    const from = { x: b.x + b.w * 0.5, y: b.y + b.h * 0.5 };
    if (Math.hypot(want.x - at.x, want.y - at.y) > 20) await drag(s.cdp, from, { x: from.x + (want.x - at.x), y: from.y + (want.y - at.y) });
    await wait(600);
  }
}
const shot = async (s, name, what) => { await wait(700); await s.page.screenshot({ path: `${dir}${name}.png` }); const st = await state(s.page); notes.push({ file: `${name}.png`, what, box: st.box, panel: st.panel, buttons: st.buttons.map((x) => x.box), selected: await selected(s.dialog).catch(() => []) }); console.log("shot", name, what); };

for (const theme of ["light", "dark"]) {
  // Upright phone.
  let s = await open("phone", { size: "normal", theme });
  await shot(s, `phone-upright-whole-${theme}`, "Phone upright, the whole scene, nothing selected");
  let who = await pick(s, WHO);
  await shot(s, `phone-upright-whole-details-${theme}`, `Phone upright, the whole scene, details open (${who})`);
  await s.page.getByRole("button", { name: "Close details" }).click();
  await wait(500);
  await zoomOn(s, WHO, 5);
  await shot(s, `phone-upright-zoomed-${theme}`, "Phone upright, zoomed in, nothing selected");
  who = await pick(s, WHO);
  await shot(s, `phone-upright-zoomed-details-${theme}`, `Phone upright, zoomed in, details open (${who})`);
  await s.browser.close();
  // Sideways phone.
  s = await open("sideways", { size: "normal", theme });
  await zoomOn(s, WHO, 3.4);
  who = await pick(s, WHO);
  await shot(s, `phone-sideways-zoomed-details-${theme}`, `Phone sideways, zoomed in, details open (${who})`);
  await s.browser.close();
  // Tablet.
  s = await open("tablet", { size: "full", theme });
  await zoomOn(s, WHO, 3);
  who = await pick(s, WHO);
  await shot(s, `tablet-full-zoomed-details-${theme}`, `Tablet upright at full size, zoomed in, details open (${who})`);
  await s.browser.close();
  if (theme === "light") {
    s = await open("tablet", { size: "normal", theme });
    await shot(s, `tablet-normal-whole-${theme}`, "Tablet upright at normal size, the whole scene");
    await s.browser.close();
  }
}
writeFileSync(`${dir}notes.json`, JSON.stringify(notes, null, 1));
