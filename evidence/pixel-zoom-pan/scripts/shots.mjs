// Screenshots of the built app in the states of the approved frames, light and dark.
// usage: PZP_BASE=... node shots.mjs [engine=chromium]
import { launch, openWorkspace, touch, pick, selected } from "./lib.mjs";
import { mkdirSync } from "node:fs";
const engine = process.argv[2] ?? "chromium";
mkdirSync("out/shots", { recursive: true });
const out = (name) => `out/shots/${engine === "chromium" ? "" : `${engine}-`}${name}.png`;
for (const theme of ["light", "dark"]) {
  touch();
  // Normal size in a 1440 x 900 browser, the whole scene.
  {
    const { browser, ctx } = await launch({ engine, dpr: 2, theme, viewport: { width: 1440, height: 900 }, size: "normal" });
    const page = await ctx.newPage();
    await openWorkspace(page);
    await page.waitForTimeout(6000);
    await page.mouse.move(700, 880);
    await page.screenshot({ path: out(`normal-whole-${theme}`) });
    await browser.close();
  }
  // Full size in a 1920 x 1080 browser, zoomed in about three times, Quill selected, details open.
  const { browser, ctx } = await launch({ engine, dpr: 2, theme, viewport: { width: 1920, height: 1080 }, size: "full" });
  const page = await ctx.newPage();
  const { dialog, box } = await openWorkspace(page);
  await page.waitForTimeout(6000);
  const b = await box.boundingBox();
  await page.mouse.move(b.x + b.width * 0.42, b.y + b.height * 0.52);
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(60); }
  await page.waitForTimeout(1500);
  await pick(page, dialog, "Quill");
  await page.waitForTimeout(2500);
  await page.mouse.move(b.x + b.width * 0.5, 20);
  await page.waitForTimeout(600);
  console.log(theme, "selected", await selected(dialog));
  await page.screenshot({ path: out(`full-zoomed-details-${theme}`) });
  // The buttons in their states, cut out of the same window.
  const group = dialog.locator('[data-testid="pixel-zoom-buttons"]');
  const button = (name) => dialog.getByRole("button", { name, exact: true });
  const cut = async (name) => {
    await page.waitForTimeout(900);
    const g = await group.boundingBox();
    await page.screenshot({ path: out(`buttons-${name}-${theme}`), clip: { x: g.x - 12, y: g.y - 12, width: 310, height: g.height + 24 } });
  };
  await cut("1-normal");
  await button("Zoom in").hover();
  await cut("2-hover");
  await page.mouse.move(b.x + b.width * 0.5, 20);
  await box.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await cut("3-keyboard-focus");
  // The whole scene: Zoom out and Show whole scene can do nothing.
  await box.focus();
  await page.keyboard.press("0");
  await page.mouse.move(b.x + b.width * 0.5, 20);
  await page.waitForTimeout(800);
  await page.evaluate(() => document.activeElement?.blur());
  await cut("4-disabled-whole-scene");
  // Zoom in from the keyboard until the limit: the button keeps the focus and its tooltip.
  await box.focus();
  await page.keyboard.press("Tab");
  for (let i = 0; i < 14; i++) { await page.keyboard.press("Enter"); await page.waitForTimeout(260); }
  console.log(theme, "Zoom in aria-disabled", await button("Zoom in").getAttribute("aria-disabled"));
  await cut("5-disabled-with-focus");
  // The scene itself with keyboard focus.
  await page.keyboard.press("Shift+Tab");
  await page.waitForTimeout(700);
  await page.screenshot({ path: out(`scene-focus-${theme}`), clip: { x: b.x - 10, y: b.y - 10, width: 330, height: 180 } });
  await browser.close();
}
