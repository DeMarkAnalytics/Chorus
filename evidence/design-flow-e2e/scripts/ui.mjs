import { base, D, S, log } from "./lib.mjs";
export async function answer(page, project, idea, pick, shot) {
  await page.goto(`${base}/projects/${project}/dashboard?panel=${idea}&tab=elaboration`);
  await page.getByRole("button", { name: new RegExp(pick) }).last().click(); if (shot) await page.screenshot({ path: `${D}/shots/${shot}.png` });
  await page.getByRole("button", { name: "Submit answers" }).click(); await page.waitForTimeout(1500);
}
export async function action(page, project, prop, item, { note, shot, confirm, wait = 2000 } = {}) {
  await page.goto(`${base}/projects/${project}/proposals/${prop}`);
  await page.getByRole("button", { name: "Actions" }).last().click();
  const mi = page.getByRole("menuitem", { name: item }); await mi.waitFor(); await mi.click();
  const dlg = page.getByRole("dialog"); await dlg.waitFor();
  if (note) await dlg.getByRole("textbox").fill(note);
  await dlg.getByRole("button", { name: confirm ?? item }).last().click();
  await page.waitForTimeout(wait);
  const toast = (await page.locator("[data-sonner-toast]").allInnerTexts()).join(" || ");
  if (shot) await page.screenshot({ path: `${D}/shots/${shot}.png` });
  return { toast, dialogOpen: await page.getByRole("dialog").count() };
}
export const card = (page, text) => page.locator('[data-slot="card"]').filter({ has: page.getByText(text, { exact: true }) }).last();
export async function checklist(page, project, prop, shot) {
  await page.goto(`${base}/projects/${project}/proposals/${prop}`);
  const l = card(page, "Submission Checklist"); await l.waitFor(); await page.waitForTimeout(1200);
  if (!(await l.locator(".space-y-2 > div").count())) await l.locator("button").first().click();
  await page.waitForTimeout(500);
  if (shot) await page.screenshot({ path: `${D}/shots/${shot}.png`, fullPage: true });
  return (await l.innerText()).replace(/\n+/g, " | ");
}
