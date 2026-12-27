// Does selecting a waiting agent make it walk? Picks the four waiting agents in turn from the list with the whole scene
// showing and reads the ring twice, a second apart. Against that: how often the ring of an agent that stays selected moves.
// usage: PZP_BASE=... node walkdbg.mjs [picks=32]
import { launch, openWorkspace, touch, PROBE2, frame, pick, selected, BASE } from "./lib.mjs";
import { readFileSync } from "node:fs";
const n = Number(process.argv[2] ?? 32);
touch();
const { browser, ctx } = await launch({ viewport: { width: 1440, height: 900 }, size: "normal" });
await ctx.addInitScript(PROBE2);
if (!BASE.endsWith("8763")) { const env = readFileSync("/home/dev/worktrees/pixel-zoom-pan/.env", "utf8"); await ctx.request.post(`${BASE}/api/auth/default-login`, { data: { email: env.match(/DEFAULT_USER="(.*)"/)[1], password: env.match(/DEFAULT_PASSWORD="(.*)"/)[1] } }); }
const page = await ctx.newPage();
const { dialog } = await openWorkspace(page);
await page.waitForTimeout(5000);
const names = ["Orion", "Nova", "Hazel", "Indigo"];
const ring = async () => { const f = await frame(page, { settle: 0 }); return f.rings[0] ? [Math.round(f.rings[0][0]), Math.round(f.rings[0][1])] : null; };
const far = (a, b) => !a || !b || Math.hypot(a[0] - b[0], a[1] - b[1]) > 3;
let movedAfterPick = 0, seatedThenWalked = 0, picks = 0;
const rows = [];
for (let i = 0; i < n; i++) {
  const name = names[i % 4];
  // Somebody else first, so that the pick is a new selection; then watch where the agent is before it is picked.
  await pick(page, dialog, "Tamsin");
  await page.waitForTimeout(1500 + (i % 3) * 700);
  await pick(page, dialog, name);
  await page.waitForTimeout(250);
  const a = await ring();
  await page.waitForTimeout(500);
  const b = await ring();
  await page.waitForTimeout(700);
  const c = await ring();
  picks++;
  const walks = far(a, b) || far(b, c);
  if (walks) movedAfterPick++;
  rows.push(`${name}: ${JSON.stringify(a)} ${JSON.stringify(b)} ${JSON.stringify(c)}${walks ? " walks" : ""}`);
}
// The baseline: one waiting agent stays selected; how often is it walking at a random moment?
await pick(page, dialog, "Orion");
let samples = 0, walking = 0;
for (let i = 0; i < 40; i++) { await page.waitForTimeout(700); const a = await ring(); await page.waitForTimeout(500); const b = await ring(); samples++; if (far(a, b)) walking++; }
console.log(rows.join("\n"));
console.log(`${BASE}: after a pick the ring moved within 1.2 s in ${movedAfterPick} of ${picks} picks; an agent that stays selected was walking in ${walking} of ${samples} looks`);
await browser.close();
