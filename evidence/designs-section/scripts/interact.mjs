// Real clicks in Chrome on the production build. Run last: it unlinks a design and waives a proposal.
import { readFileSync, writeFileSync } from "node:fs";
import { base, dir, launch } from "./lib.mjs";
const seed = JSON.parse(readFileSync(`${dir}/seed.json`, "utf8"));
const url = (key) => `${base}/projects/${seed.projectUuid}/proposals/${seed[key]}`;
const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 2300 }, storageState: `${dir}/state.json` });
const log = [];
const problems = [];
const page = await ctx.newPage();
const section = page.getByTestId("designs-section");
const header = section.getByRole("button").first();
const state = async () => `${await header.getAttribute("aria-expanded")}|${await header.textContent()}|rows=${await section.getByTestId("design-link").count()}`;
const step = async (what, want) => {
  const got = await state();
  log.push(`${what}: ${got}`);
  if (got !== want) problems.push(`${what}: got ${got}, wanted ${want}`);
};

// Unlink, with the section open: the number follows the list and the section stays open.
await page.goto(url("twoDesigns"), { waitUntil: "networkidle" });
await section.getByTestId("design-link").nth(1).waitFor();
await step("two designs, first load", "true|Designs2|rows=2");
await section.getByTestId("design-link").nth(1).getByRole("button", { name: "Unlink" }).click();
await section.getByRole("button", { name: "Confirm unlink" }).click();
await page.waitForFunction(() => document.querySelectorAll('[data-testid="designs-section"] [data-testid="design-link"]').length === 1);
await step("after unlinking one", "true|Designs1|rows=1");
await header.click(); await page.waitForTimeout(600);
await step("closed by the person", "false|Designs1|rows=0");
await page.reload({ waitUntil: "networkidle" });
await section.getByTestId("design-link").first().waitFor();
await step("after leaving and coming back", "true|Designs1|rows=1");

// "No design needed" and Undo refresh the page. The section stays as the person left it, and the header follows.
await page.goto(url("needsDesign"), { waitUntil: "networkidle" });
await section.getByRole("button", { name: "No design needed" }).waitFor();
await step("design needed, first load", "true|Designs0|rows=0");
await section.getByRole("button", { name: "No design needed" }).click();
const dialog = page.getByRole("dialog");
await dialog.getByRole("textbox").fill("Copy change only.");
await dialog.getByRole("button", { name: /confirm/i }).click();
await section.getByTestId("design-waiver-notice").waitFor();
await page.waitForTimeout(1500);
await step("after choosing No design needed (the page refreshed)", "true|Designs0No design needed|rows=0");
await section.getByRole("button", { name: "Undo" }).click();
await section.getByTestId("design-waiver-notice").waitFor({ state: "detached" });
await page.waitForTimeout(1500);
await step("after Undo (the page refreshed)", "true|Designs0|rows=0");
// Waive again, close, then load fresh: a waived proposal with nothing linked starts closed.
await section.getByRole("button", { name: "No design needed" }).click();
await dialog.getByRole("textbox").fill("Copy change only.");
await dialog.getByRole("button", { name: /confirm/i }).click();
await section.getByTestId("design-waiver-notice").waitFor();
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(800);
await step("waived, fresh load", "false|Designs0No design needed|rows=0");

// The document page keeps its Designs card on the right side.
await browser.close();
writeFileSync(`${dir}/out/interact.json`, JSON.stringify({ log, problems }, null, 1));
console.log(log.join("\n"));
console.log(problems.length ? `PROBLEMS:\n${problems.join("\n")}` : "ALL STEPS AS EXPECTED");
