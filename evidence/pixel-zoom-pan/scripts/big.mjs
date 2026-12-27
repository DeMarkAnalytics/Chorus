// A room for more than 60 agents: how long the first zoom takes, and what zooming and dragging are like.
// usage: PZP_BASE=... node big.mjs [dpr=2]
import { launch, openWorkspace, touch, sql } from "./lib.mjs";
const dpr = Number(process.argv[2] ?? 2);
const EXTRA = ["Alder", "Briar", "Cedar", "Dune", "Elm", "Fern", "Gale", "Heath", "Iris", "Jade", "Kestrel", "Larch", "Moss", "Nettle", "Oak", "Pine", "Reed", "Sage", "Thorn", "Umber", "Vale", "Willow", "Yarrow", "Zephyr", "Aspen", "Birch", "Cove", "Dell", "Ebon", "Flint", "Garnet", "Holly", "Ivy", "Jasper", "Kelp", "Linden", "Maple", "Nyx", "Opal", "Pebble", "Quartz", "Rowan", "Slate", "Teal", "Vetch"];
const ACTS = ["working", "working", "working", "waiting", "researching", "planning", "idle"];
const [me, co] = sql(`SELECT uuid, "companyUuid" FROM "User" LIMIT 1;`).trim().split("|");
const rows = EXTRA.map((n, i) => `('${n}','${ACTS[i % ACTS.length]}')`).join(",");
try {
  sql(`WITH n(name,act) AS (VALUES ${rows}), a AS (INSERT INTO "Agent"(uuid,"companyUuid",name,roles,"ownerUuid","lastActiveAt") SELECT gen_random_uuid(), :'co', name, ARRAY['developer'], :'me', now() FROM n RETURNING uuid,name)
    INSERT INTO "AgentSession"(uuid,"companyUuid","agentUuid",name,status,"lastActiveAt","reportedActivity","reportedWaitingOn","reportedActivityAt","updatedAt")
    SELECT gen_random_uuid(), :'co', a.uuid, 'main', 'active', now(), n.act, CASE WHEN n.act='waiting' THEN 'human' END, now(), now() FROM a JOIN n USING(name);`, [`co=${co}`, `me=${me}`]);
  touch();
  const { browser, ctx } = await launch({ dpr, viewport: { width: 1920, height: 1080 }, size: "full" });
  await ctx.addInitScript(() => {
    const m = (window.__t = { stamps: [], on: false });
    const tick = (t) => { if (m.on) m.stamps.push(t); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const { dialog, box } = await openWorkspace(page);
  await page.waitForTimeout(8000);
  console.log("count text:", (await dialog.locator("text=/\\d+ agents/").first().innerText().catch(() => "?")));
  const b = await box.boundingBox();
  const measure = async (name, action, ms) => {
    await page.evaluate(() => { window.__t.stamps = []; window.__t.on = true; });
    await action();
    await page.waitForTimeout(ms);
    const r = await page.evaluate(() => { const s = window.__t.stamps; window.__t.on = false; const d = s.slice(1).map((t, i) => t - s[i]); d.sort((x, y) => x - y); return { frames: d.length, fps: +(d.length * 1000 / (s[s.length - 1] - s[0])).toFixed(1), p50: +d[Math.floor(d.length / 2)].toFixed(1), longest: +d[d.length - 1].toFixed(1), second: +d[d.length - 2].toFixed(1) }; });
    console.log(`${name}: ${r.fps} fps, frame p50 ${r.p50} ms, longest ${r.longest} ms, second longest ${r.second} ms`);
  };
  await measure("whole scene, 5 s", async () => {}, 5000);
  await page.screenshot({ path: `out/big-dpr${dpr}-whole.png` });
  await page.mouse.move(b.x + b.width * 0.45, b.y + b.height * 0.5);
  await measure("the first zoom step and the 2 s after it", () => page.mouse.wheel(0, -100), 2000);
  await measure("a second zoom step and the 2 s after it", () => page.mouse.wheel(0, -100), 2000);
  await measure("steady zooming in, 30 steps", async () => { for (let i = 0; i < 30; i++) { await page.mouse.wheel(0, -40); await page.waitForTimeout(16); } }, 300);
  await measure("rest at the limit, 2 s", async () => {}, 2000);
  await page.screenshot({ path: `out/big-dpr${dpr}-limit.png` });
  await measure("dragging at the limit, 3 s", async () => { await page.mouse.down(); for (let i = 0; i < 120; i++) { await page.mouse.move(b.x + b.width * 0.45 + 240 * Math.cos(i / 10), b.y + b.height * 0.5 + 160 * Math.sin(i / 10)); await page.waitForTimeout(16); } await page.mouse.up(); }, 300);
  await measure("zooming out to the whole scene, 40 steps", async () => { for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, 60); await page.waitForTimeout(16); } }, 500);
  await page.mouse.wheel(0, -100); await page.mouse.wheel(0, -100);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `out/big-dpr${dpr}-zoomed.png` });
  console.log("page errors:", errors.length, errors.slice(0, 2).join(" | "));
  await browser.close();
} finally {
  sql(`DELETE FROM "AgentSession" WHERE "agentUuid" IN (SELECT uuid FROM "Agent" WHERE name IN (${EXTRA.map((n) => `'${n}'`).join(",")})); DELETE FROM "Agent" WHERE name IN (${EXTRA.map((n) => `'${n}'`).join(",")});`);
  console.log("agents left:", sql(`SELECT count(*) FROM "Agent";`).trim());
}
