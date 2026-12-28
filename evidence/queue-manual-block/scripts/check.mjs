// Sets the flag through the app's own route, reads the queue API, captures the Queue tab, then clears one flag.
import { readFileSync, writeFileSync } from "node:fs";
import { launch, BASE, HERE } from "./pw.mjs";
const seed = JSON.parse(readFileSync(HERE + "/seed.json", "utf8"));
const T = seed.tasks;
const browser = await launch();

async function open(theme, width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, storageState: HERE + "/state.json", colorScheme: theme });
  await ctx.addInitScript((t) => { localStorage.setItem("chorus-theme", t); localStorage.setItem("chorus-locale", "en"); }, theme);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/agents/${seed.scout}?tab=queue`);
  await page.getByRole("heading", { name: "Next up" }).waitFor({ timeout: 90000 });
  await page.mouse.move(5, 5);
  return { ctx, page };
}
async function shot(name, theme = "light", width = 1440, height = 1300) {
  const { ctx, page } = await open(theme, width, height);
  await page.screenshot({ path: `${HERE}/out/${name}.png`, fullPage: true });
  const rows = await page.locator("ol > li").evaluateAll((items) => items.map((li) => li.innerText.replace(/\s+/g, " ").trim()));
  const heading = await page.getByRole("heading", { name: "Next up" }).locator("..").innerText();
  await ctx.close();
  return { heading: heading.replace(/\s+/g, " "), rows };
}

const { ctx, page } = await open("light", 1440, 1300);
const api = (method, path, body) => page.evaluate(async ([method, path, body]) => {
  const response = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}, [method, path, body]);
const queue = async (name) => {
  const { status, body } = await api("GET", `/api/agents/${seed.scout}/queue`);
  writeFileSync(`${HERE}/out/${name}.json`, JSON.stringify(body.data, null, 2));
  return { status, nextUp: body.data.nextUp.map((e) => [e.title, e.ready, e.blockers.map((b) => b.kind + (b.task?.blocked ? "+blocked" : "") + (b.kind === "manual_block" && !b.block ? " (kind only)" : ""))]),
    now: body.data.now.map((e) => [e.title, e.blockers.map((b) => b.kind)]), inProgress: body.data.inProgress.map((e) => [e.title, e.blockers.map((b) => b.kind)]) };
};
const result = {};
result.before = { api: await queue("1-before"), tab: await shot("1-before-light") };

const until = new Date(Date.now() + 2 * 24 * 3600e3).toISOString();
const puts = [
  [T.flagged, { reason: "Waiting for the sample files from the vendor", waitingOn: { type: "agent", uuid: seed.atlas }, until }],
  [T.both, { reason: "The layout has to be signed off first" }],
  [T.blocker, { reason: "Waiting for the design review" }],
  [T.working, { reason: "Paused until the export limit is raised" }],
  [T.active, { reason: "Waiting for the time zone table" }],
];
result.set = [];
for (const [uuid, body] of puts) result.set.push((await api("PUT", `/api/tasks/${uuid}/block`, body)).status);
result.flagged = { api: await queue("2-flagged"), tab: await shot("2-flagged-light") };
await shot("2-flagged-dark", "dark");
await shot("2-flagged-phone-light", "light", 390, 1600);
await shot("2-flagged-phone-dark", "dark", 390, 1600);

result.clear = await api("DELETE", `/api/tasks/${T.flagged}/block`);
result.cleared = { api: await queue("3-cleared"), tab: await shot("3-cleared-light") };
writeFileSync(`${HERE}/out/result.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 1));
await ctx.close();
await browser.close();
