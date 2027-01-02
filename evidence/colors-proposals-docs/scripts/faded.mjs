// Lists the texts that the contrast reading leaves out as faded, in three windows. Usage: node faded.mjs
import { readFileSync } from "node:fs";
import { pw, BASE, DIR } from "./lib.mjs";
const seed = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, storageState: DIR + "/state.json" });
const page = await ctx.newPage();
const faded = () => page.evaluate(() => [...document.querySelectorAll("[role=dialog] *, [role=alertdialog] *")].filter((el) => {
  const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  if (!own) return false;
  let opacity = 1;
  for (let node = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
  return opacity < 0.99;
}).map((el) => `${el.textContent.trim().slice(0, 30)} <${el.tagName.toLowerCase()} ${el.closest("button")?.disabled ? "disabled button" : (el.className || "").toString().slice(0, 40)}>`));
const open = async (key, entry) => {
  await page.goto(`${BASE}/projects/${seed.web}/proposals/${seed.P[key]}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: entry }).click();
  await page.locator("[role=dialog], [role=alertdialog]").first().waitFor();
  await page.waitForTimeout(500);
  console.log(key, String(entry), JSON.stringify(await faded()));
};
await open("blog", /Delete/);
await open("contact", /Reject/);
await open("contact", /Approve/);
await browser.close();
