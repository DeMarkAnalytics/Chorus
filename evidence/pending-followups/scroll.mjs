// Does the Pending page scroll when the keyboard focus moves to the next item?
// usage: BASE=http://localhost:8764 node scroll.mjs <label> [noscroll]
//   A. no user action: an item that was kept (wake waits for an offline agent) has the focus, the reader
//      scrolls away, the agent comes back and a later list drops the item.
//   B. own action, item leaves at once: Dismiss on the last item with the keyboard, in a short window.
//   C. own action, item leaves by the reload: Wake on an item that another tab has dismissed.
// "noscroll" is a control: every focus() of the page gets preventScroll, to show what B and C would look like then.
import { readFileSync, writeFileSync } from "node:fs";
import pg from "/home/dev/worktrees/pending-wake-page/node_modules/.pnpm/pg@8.18.0/node_modules/pg/lib/index.js";
import { launch, context, dir } from "./lib.mjs";

const base = process.env.BASE ?? "http://localhost:8764";
const label = process.argv[2] ?? "run";
const control = process.argv[3] === "noscroll";
const seed = JSON.parse(readFileSync(`${dir}/seed.json`, "utf8"));
const db = new pg.Client({ connectionString: process.env.DBURL });
await db.connect();
const far = new Date(Date.now() + 30 * 24 * 3600_000);
const runUuid = (key) => key.split(":")[1];
const connectionOf = async (key) => (await db.query('select "connectionUuid" from "DaemonExecution" where uuid = $1', [runUuid(key)])).rows[0].connectionUuid;
const setOnline = (uuid, online) => db.query('update "DaemonConnection" set status = $2, "lastSeenAt" = $3 where uuid = $1', [uuid, online ? "online" : "offline", online ? far : new Date(Date.now() - 2 * 24 * 3600_000)]);
const forget = (key) => db.query('delete from "PendingStopDecision" where "itemKey" = $1', [key]);

const browser = await launch();
const results = { label, base, control };
const open = async (width, height, path = "/pending") => {
  const ctx = await context(browser, { width, height });
  if (control) {
    await ctx.addInitScript(() => {
      const focus = HTMLElement.prototype.focus;
      HTMLElement.prototype.focus = function () { return focus.call(this, { preventScroll: true }); };
    });
  }
  const page = await ctx.newPage();
  await page.goto(`${base}${path}`);
  await page.locator("[data-key]").first().waitFor({ timeout: 90000 });
  return { ctx, page };
};
const card = (page, key) => page.locator(`[data-key="${key}"]`);
/** Where the page is scrolled, and where the focus is. */
const read = (page) => page.evaluate(() => {
  const scrollers = [...document.querySelectorAll("*")].filter((el) => el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY));
  const list = document.querySelector("[data-key]");
  const scroller = scrollers.find((el) => el.contains(list)) ?? document.scrollingElement;
  const el = document.activeElement;
  const rect = el && el !== document.body ? el.getBoundingClientRect() : null;
  const box = scroller === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
  return {
    scroller: scroller.tagName.toLowerCase() + (scroller.id ? `#${scroller.id}` : ""),
    scrollTop: Math.round(scroller.scrollTop), maxScroll: Math.round(scroller.scrollHeight - scroller.clientHeight),
    focus: el && el !== document.body ? { tag: el.tagName.toLowerCase(), text: (el.textContent ?? "").trim().slice(0, 40), row: el.closest("[data-key]")?.dataset.key ?? null } : null,
    focusInView: rect ? rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1 : null,
    focusTop: rect ? Math.round(rect.top) : null,
  };
});
const scrollTo = (page, where) => page.evaluate((where) => {
  const scrollers = [...document.querySelectorAll("*")].filter((el) => el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY));
  const scroller = scrollers.find((el) => el.contains(document.querySelector("[data-key]"))) ?? document.scrollingElement;
  scroller.scrollTop = where === "end" ? scroller.scrollHeight : 0;
}, where);
const keys = (page) => page.locator("[data-key]").evaluateAll((els) => els.map((el) => el.dataset.key));

// ===== A. No user action =====
{
  const key = seed.keys.waiting;
  const connection = await connectionOf(key);
  await forget(key);
  await setOnline(connection, false);
  const { ctx, page } = await open(996, 640);
  const order = await keys(page);
  await card(page, key).getByTestId("pending-action-wake").focus();
  await page.keyboard.press("Enter");
  await card(page, key).getByTestId("pending-action-cancel_wake").waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  const kept = await read(page);
  // The reader scrolls to the far end of the list from the kept item, without clicking anything.
  await scrollTo(page, order.indexOf(key) < order.length / 2 ? "end" : "start");
  await page.waitForTimeout(300);
  const before = await read(page);
  await page.screenshot({ path: `${dir}/out/${label}-A-before.png` });
  await setOnline(connection, true);
  // A comment by the same person from elsewhere: the page gets an event and loads the list again.
  const idea = (await db.query('select uuid from "Idea" where "projectUuid" = $1 limit 1', [seed.projects.storefront])).rows[0].uuid;
  const posted = await ctx.request.post(`${base}/api/comments`, { data: { targetType: "idea", targetUuid: idea, content: "scroll check" }, headers: { origin: base } });
  await card(page, key).waitFor({ state: "detached", timeout: 30000 });
  await page.waitForTimeout(800);
  const after = await read(page);
  await page.screenshot({ path: `${dir}/out/${label}-A-after.png` });
  results.A = {
    rows: order.length, keptAt: order.indexOf(key), focusKeptInRow: kept.focus?.row === key, commentStatus: posted.status(),
    scrollBefore: before.scrollTop, scrollAfter: after.scrollTop, maxScroll: after.maxScroll,
    // A shorter list alone moves the page only as far as its new end.
    withoutFocus: Math.min(before.scrollTop, after.maxScroll), jumped: after.scrollTop !== Math.min(before.scrollTop, after.maxScroll),
    focusAfter: after.focus, focusInView: after.focusInView,
  };
  await setOnline(connection, false);
  await forget(key);
  await ctx.close();
  console.log("A", JSON.stringify(results.A));
}

// ===== B. Own action: Dismiss on the last item, short window =====
{
  const { ctx, page } = await open(996, 300, `/pending?project=${seed.projects.states}`);
  const order = await keys(page);
  const key = order[order.length - 1];
  await scrollTo(page, "end");
  await card(page, key).getByTestId("pending-action-dismiss").focus();
  await page.waitForTimeout(300);
  const before = await read(page);
  await page.keyboard.press("Enter");
  await card(page, key).waitFor({ state: "detached", timeout: 30000 });
  await page.waitForTimeout(800);
  const after = await read(page);
  await page.screenshot({ path: `${dir}/out/${label}-B-after.png` });
  results.B = { item: key, expectedRow: order[order.length - 2], scrollBefore: before.scrollTop, scrollAfter: after.scrollTop, focusAfter: after.focus, focusInView: after.focusInView, focusTop: after.focusTop };
  await forget(key);
  await ctx.close();
}

// ===== C. Own action: Wake on an item that changed, so it leaves by the reload =====
{
  const { ctx, page } = await open(996, 300, `/pending?project=${seed.projects.states}`);
  const order = await keys(page);
  const wakeable = await page.locator('[data-key]:has([data-testid="pending-action-wake"])').evaluateAll((els) => els.map((el) => el.dataset.key));
  const key = wakeable[wakeable.length - 1];
  const other = await ctx.newPage();
  await other.goto(`${base}/pending?project=${seed.projects.states}`);
  await card(other, key).getByTestId("pending-action-dismiss").click({ timeout: 90000 });
  await card(other, key).waitFor({ state: "detached" });
  await other.close();
  await page.bringToFront();
  const stillShown = (await keys(page)).includes(key);
  if (stillShown) {
    await scrollTo(page, "end");
    await card(page, key).getByTestId("pending-action-wake").focus();
    await page.waitForTimeout(300);
    const before = await read(page);
    await page.keyboard.press("Enter");
    await card(page, key).waitFor({ state: "detached", timeout: 30000 });
    await page.waitForTimeout(800);
    const after = await read(page);
    await page.screenshot({ path: `${dir}/out/${label}-C-after.png` });
    const at = order.indexOf(key);
    results.C = { item: key, at, rows: order.length, expectedRow: order[at + 1] ?? order[at - 1], scrollBefore: before.scrollTop, scrollAfter: after.scrollTop, focusAfter: after.focus, focusInView: after.focusInView, focusTop: after.focusTop };
  } else {
    results.C = { skipped: "the first tab had already dropped the item" };
  }
  await forget(key);
  await ctx.close();
}

await browser.close();
await db.end();
writeFileSync(`${dir}/out/${label}.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
