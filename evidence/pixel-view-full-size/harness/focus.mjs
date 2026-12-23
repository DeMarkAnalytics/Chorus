// Where focus goes when the view closes with Esc, at both sizes, opened by mouse and by keyboard.
import { launch, touch, BASE } from "./lib.mjs";
touch();
const active = (page) => page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName.toLowerCase()}${a.getAttribute("aria-label") ? `[aria-label="${a.getAttribute("aria-label")}"]` : ""}${a.textContent && a.tagName === "BUTTON" ? ` "${a.textContent.trim().slice(0, 40)}"` : ""}` : "none"; });
for (const size of ["normal", "full"]) for (const how of ["mouse", "keyboard"]) {
  const { browser, ctx } = await launch({ size });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/projects`, { waitUntil: "networkidle" });
  const pill = page.getByRole("button", { name: "Online agents — open details" });
  const open = page.getByRole("button", { name: "Open pixel workspace" });
  if (how === "mouse") { await pill.click(); await open.click(); }
  else { await pill.focus(); await page.keyboard.press("Enter"); await open.focus(); await page.keyboard.press("Enter"); }
  const dialog = page.getByRole("dialog", { name: /Workspace$/ });
  await dialog.waitFor();
  await page.waitForTimeout(1500);
  const before = await active(page);
  const popoverOpen = await open.count();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.waitForTimeout(500);
  console.log(`${size} ${how}: in dialog focus=${before}; popover still mounted=${popoverOpen}; after Esc focus=${await active(page)}; dialogs left=${await page.getByRole("dialog").count()}`);
  await browser.close();
}
