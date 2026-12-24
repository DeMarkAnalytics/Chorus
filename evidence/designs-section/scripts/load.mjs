// Real page loads of the proposal page (production build): what the server's HTML holds, what animates, what is requested.
import { readFileSync, writeFileSync } from "node:fs";
import { base, dir, launch, pw } from "./lib.mjs";
const seed = JSON.parse(readFileSync(`${dir}/seed.json`, "utf8"));
const url = (key) => `${base}/projects/${seed.projectUuid}/proposals/${seed[key]}`;
const expected = {
  twoDesigns: { open: true, text: "Designs2" }, needsDesign: { open: true, text: "Designs0" }, pendingNeeds: { open: true, text: "Designs0" },
  noDesignNeeded: { open: false, text: "Designs0" }, waived: { open: false, text: "Designs0No design needed" },
  waivedLinked: { open: true, text: "Designs1No design needed" }, approved: { open: true, text: "Designs1" }, approvedNone: { open: false, text: "Designs0" },
};
const results = {};
const problems = [];
const check = (name, ok, detail) => { if (!ok) problems.push(`${name}: ${detail}`); };

// 1. The raw response the server sends, before any script runs. The dashboard layout is a client component that
// draws no page until it has checked the session, so no dashboard page has its markup in this HTML; the page's
// data travels in the same response as the component payload. The section's first state and number are read there.
const api = await pw.request.newContext({ baseURL: base, storageState: `${dir}/state.json` });
for (const [key, want] of Object.entries(expected)) {
  const html = await (await api.get(url(key))).text();
  const props = /\\"initialOpen\\":(true|false),\\"count\\":(\d+|null),\\"countReadAt\\":(\d+)/.exec(html);
  const waived = /\\"waiver\\":\{/.test(html);
  results[key] = { response: { initialOpen: props?.[1], count: props?.[2], waived, pageMarkupInHtml: html.includes("Document Drafts"), sectionMarkupInHtml: html.includes('data-testid="designs-section"') } };
  const wantCount = /Designs(\d+)/.exec(want.text)?.[1];
  check(key, props?.[1] === String(want.open), `response initialOpen=${props?.[1]}, wanted ${want.open}`);
  check(key, props?.[2] === wantCount, `response count=${props?.[2]}, wanted ${wantCount}`);
  check(key, waived === want.text.includes("No design needed"), `response waiver=${waived}`);
}
await api.dispose();

// 2. A real load in Chrome. Recorded from before the first script: every CSS animation that starts, and every state the header shows.
const browser = await launch();
for (const [key, want] of Object.entries(expected)) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1400 }, storageState: `${dir}/state.json` });
  await ctx.addInitScript(() => {
    window.__animations = [];
    window.__states = [];
    document.addEventListener("animationstart", (event) => {
      window.__animations.push({ name: event.animationName, slot: event.target?.getAttribute?.("data-slot") ?? null, at: Math.round(performance.now()) });
    }, true);
    const sample = () => {
      const section = document.querySelector('[data-testid="designs-section"]');
      if (section) {
        const button = section.querySelector("button");
        const content = section.querySelector('[data-slot="collapsible-content"]');
        const state = `${button.getAttribute("aria-expanded")}|${button.textContent}|${content && !content.hidden ? "shown" : "hidden"}`;
        const last = window.__states[window.__states.length - 1];
        if (!last || last.state !== state) window.__states.push({ state, at: Math.round(performance.now()) });
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const page = await ctx.newPage();
  const requests = [];
  page.on("request", (request) => { const path = new URL(request.url()).pathname + new URL(request.url()).search; if (path.startsWith("/api/design") || path.includes("openpencil")) requests.push(`${request.method()} ${path.replace(/[0-9a-f-]{36}/g, ":id")}`); });
  await page.goto(url(key), { waitUntil: "networkidle" });
  await page.waitForTimeout(3000);
  const section = page.getByTestId("designs-section");
  const loaded = await page.evaluate(() => ({ animations: window.__animations, states: window.__states }));
  const collapsible = loaded.animations.filter((a) => a.name.startsWith("collapsible"));
  results[key].load = { states: loaded.states, collapsibleAnimations: collapsible, designRequests: [...new Set(requests)].sort(), rows: await section.getByTestId("design-link").count(), images: await section.locator("img").count() };
  check(key, loaded.states.length === 1, `the header changed after it appeared: ${JSON.stringify(loaded.states)}`);
  check(key, loaded.states[0]?.state === `${want.open}|${want.text}|${want.open ? "shown" : "hidden"}`, `first state ${loaded.states[0]?.state}`);
  check(key, collapsible.length === 0, `an opening or closing animation ran on load: ${JSON.stringify(collapsible)}`);
  check(key, want.open ? requests.some((r) => r.startsWith("GET /api/design/links?")) : requests.length === 0, `design requests: ${requests.join(", ") || "none"}`);

  // Control: the person's own clicks do animate, and a closed section still asks for nothing.
  await page.evaluate(() => { window.__animations.length = 0; });
  const before = requests.length;
  const header = section.getByRole("button").first();
  await header.click();
  await page.waitForTimeout(700);
  await header.click();
  await page.waitForTimeout(1500);
  const clicked = (await page.evaluate(() => window.__animations)).filter((a) => a.name.startsWith("collapsible")).map((a) => a.name);
  results[key].afterTwoClicks = { animations: clicked, expanded: await header.getAttribute("aria-expanded"), newRequests: [...new Set(requests.slice(before))].sort() };
  check(key, clicked.includes("collapsible-down") && clicked.includes("collapsible-up"), `clicks did not animate: ${clicked}`);
  check(key, (await header.getAttribute("aria-expanded")) === String(want.open), "two clicks did not return to the first state");
  await ctx.close();
}

// 3. Keyboard, on a closed section: Tab reaches the header, Enter and Space open and close it.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1400 }, storageState: `${dir}/state.json` });
  const page = await ctx.newPage();
  await page.goto(url("noDesignNeeded"), { waitUntil: "networkidle" });
  const header = page.getByTestId("designs-section").getByRole("button").first();
  let tabs = 0;
  while (tabs < 200 && !(await header.evaluate((el) => el === document.activeElement))) { await page.keyboard.press("Tab"); tabs++; }
  const steps = [];
  for (const key of ["Enter", "Enter", "Space", "Space"]) { await page.keyboard.press(key); await page.waitForTimeout(500); steps.push(`${key}:${await header.getAttribute("aria-expanded")}`); }
  results.keyboard = { tabsToReach: tabs, focusVisible: await header.evaluate((el) => el.matches(":focus-visible")), steps, role: await header.evaluate((el) => `${el.tagName} type=${el.type} controls=${!!el.getAttribute("aria-controls")}`) };
  check("keyboard", steps.join(" ") === "Enter:true Enter:false Space:true Space:false", steps.join(" "));
  await ctx.close();
}
await browser.close();
writeFileSync(`${dir}/out/load.json`, JSON.stringify({ results, problems }, null, 1));
console.log(JSON.stringify(results, null, 1));
console.log(problems.length ? `PROBLEMS:\n${problems.join("\n")}` : "ALL CHECKS PASSED");
