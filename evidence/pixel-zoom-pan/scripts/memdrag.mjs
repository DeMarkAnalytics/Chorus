// The most memory the kept bitmaps take while the scene is dragged across the whole room at the zoom limit: every
// canvas made in the page that is still alive after a garbage collection, at 4 bytes per pixel, by kind (as mem.mjs).
// The drag goes to the top left corner, then left and right across the room in rows, until the scene no longer moves.
// Reduced motion, so the picture changes only when the scene moves, and an edge is found by a picture that stays.
// usage: PZP_BASE=... node memdrag.mjs [dpr=2] [agents=20|60]
import { launch, openWorkspace, touch, sql } from "./lib.mjs";
import { writeFileSync } from "node:fs";
import os from "node:os";
const dpr = Number(process.argv[2] ?? 2), agents = Number(process.argv[3] ?? 20);
const viewport = { width: 1920, height: 1080 };
const EXTRA = ["Alder", "Briar", "Cedar", "Dune", "Elm", "Fern", "Gale", "Heath", "Iris", "Jade", "Kestrel", "Larch", "Moss", "Nettle", "Oak", "Pine", "Reed", "Sage", "Thorn", "Umber", "Vale", "Willow", "Yarrow", "Zephyr", "Aspen", "Birch", "Cove", "Dell", "Ebon", "Flint", "Garnet", "Holly", "Ivy", "Jasper", "Kelp", "Linden", "Maple", "Nyx", "Opal", "Pebble"].slice(0, Math.max(0, agents - 20));
const ACTS = ["working", "working", "working", "waiting", "researching", "planning", "idle"];
const names = EXTRA.map((n) => `'${n}'`).join(",");
try {
  if (EXTRA.length) {
    const [me, co] = sql(`SELECT uuid, "companyUuid" FROM "User" LIMIT 1;`).trim().split("|");
    const rows = EXTRA.map((n, i) => `('${n}','${ACTS[i % ACTS.length]}')`).join(",");
    sql(`WITH n(name,act) AS (VALUES ${rows}), a AS (INSERT INTO "Agent"(uuid,"companyUuid",name,roles,"ownerUuid","lastActiveAt") SELECT gen_random_uuid(), :'co', name, ARRAY['developer'], :'me', now() FROM n RETURNING uuid,name)
      INSERT INTO "AgentSession"(uuid,"companyUuid","agentUuid",name,status,"lastActiveAt","reportedActivity","reportedWaitingOn","reportedActivityAt","updatedAt")
      SELECT gen_random_uuid(), :'co', a.uuid, 'main', 'active', now(), n.act, CASE WHEN n.act='waiting' THEN 'human' END, now(), now() FROM a JOIN n USING(name);`, [`co=${co}`, `me=${me}`]);
  }
  touch();
  const { browser, ctx } = await launch({ dpr, viewport, size: "full", reducedMotion: "reduce", args: ["--js-flags=--expose-gc"] });
  await ctx.addInitScript(() => {
    const made = (window.__canvases = []);
    const create = document.createElement.bind(document);
    document.createElement = (tag, ...rest) => { const el = create(tag, ...rest); if (String(tag).toLowerCase() === "canvas") made.push(new WeakRef(el)); return el; };
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const { dialog, box } = await openWorkspace(page);
  await page.waitForTimeout(6000);
  const count = await dialog.locator("text=/\\d+ agents/").first().innerText().catch(() => "?");
  const b = await box.boundingBox();
  const read = () => page.evaluate(async () => {
    for (let i = 0; i < 3; i++) { globalThis.gc?.(); await new Promise((ok) => setTimeout(ok, 60)); }
    const main = document.querySelector('[data-testid="pixel-canvas"]');
    const piece = Math.round(256 * devicePixelRatio);
    const by = { scene: [0, 0], full: [0, 0], pieces: [0, 0], strips: [0, 0], other: [0, 0] };
    for (const ref of window.__canvases) {
      const c = ref.deref();
      if (!c || c.width * c.height === 0) continue;
      const kind = c === main ? "scene" : c.width === main.width && c.height === main.height ? "full" : c.width === piece && c.height === piece ? "pieces" : c.isConnected ? "other" : c.width > 3 * c.height || c.height % 354 === 0 ? "strips" : "other";
      by[kind][0]++; by[kind][1] += c.width * c.height * 4;
    }
    // A small copy of the scene, to tell whether it moved.
    const small = document.createElement("canvas"); small.width = 96; small.height = 54;
    const x = small.getContext("2d", { willReadFrequently: true }); x.drawImage(main, 0, 0, 96, 54);
    const d = x.getImageData(0, 0, 96, 54).data; let h = 0; for (let i = 0; i < d.length; i++) h = (h * 31 + d[i]) | 0;
    small.width = 0;
    return { gc: typeof globalThis.gc === "function", canvas: [main.width, main.height], by, look: h };
  });
  const mb = (v) => +(v / 1048576).toFixed(1);
  const whole = await read();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.5);
  for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(30); }
  await page.waitForTimeout(3000);
  const rest = await read();
  // One leg of a drag: most of the view's width or height, in 12 moves.
  const drag = async (dx, dy) => {
    const x = b.x + b.width * 0.5 - dx / 2, y = b.y + b.height * 0.5 - dy / 2;
    await page.mouse.move(x, y); await page.mouse.down();
    for (let i = 1; i <= 12; i++) { await page.mouse.move(x + (dx * i) / 12, y + (dy * i) / 12); await page.waitForTimeout(25); }
    await page.mouse.up();
    await page.waitForTimeout(350);
    return read();
  };
  const W = Math.round(b.width * 0.8), H = Math.round(b.height * 0.8);
  let last = rest, legs = 0;
  const peak = { pieces: [0, 0], other: [0, 0], full: [0, 0], sum: 0 };
  const note = (r) => {
    const sum = r.by.pieces[1] + r.by.other[1] + r.by.full[1];
    for (const k of ["pieces", "other", "full"]) if (r.by[k][1] > peak[k][1]) peak[k] = [...r.by[k]];
    if (sum > peak.sum) peak.sum = sum;
  };
  note(rest);
  // Until a leg no longer moves the scene: that way is at its edge.
  const go = async (dx, dy, most = 40) => { let moved = 0; for (let i = 0; i < most; i++) { const r = await drag(dx, dy); legs++; note(r); const same = r.look === last.look; last = r; if (same) break; moved++; } return moved; };
  await go(W, 0); await go(0, H);
  let rows = 0, dir = -1;
  for (;;) {
    await go(dir * W, 0);
    rows++;
    dir = -dir;
    if ((await go(0, -H, 1)) === 0) break;
  }
  const limitPieces = (Math.ceil(b.width / 256) + 1 + 2) * (Math.ceil(b.height / 256) + 1 + 2);
  const out = {
    dpr, agents: count, hostLoad: +os.loadavg()[0].toFixed(1), canvas: rest.canvas, gc: rest.gc, legs, rows,
    wholeScene: { full: [whole.by.full[0], mb(whole.by.full[1])], pieces: whole.by.pieces[0], other: [whole.by.other[0], mb(whole.by.other[1])] },
    atRestAtLimit: { full: [rest.by.full[0], mb(rest.by.full[1])], pieces: [rest.by.pieces[0], mb(rest.by.pieces[1])], other: [rest.by.other[0], mb(rest.by.other[1])] },
    highestWhileDragging: { pieces: [peak.pieces[0], mb(peak.pieces[1])], agentAreasAndOther: [peak.other[0], mb(peak.other[1])], full: [peak.full[0], mb(peak.full[1])], piecesAreasAndFullTogether: mb(peak.sum) },
    afterTheDrag: { pieces: [last.by.pieces[0], mb(last.by.pieces[1])], other: [last.by.other[0], mb(last.by.other[1])] },
    pieceMiB: mb((256 * dpr) ** 2 * 4), pageErrors: errors.length,
  };
  console.log(JSON.stringify(out, null, 1));
  writeFileSync(`out/memdrag-dpr${dpr}-${agents}.json`, JSON.stringify(out, null, 1));
  await browser.close();
} finally {
  if (EXTRA.length) sql(`DELETE FROM "AgentSession" WHERE "agentUuid" IN (SELECT uuid FROM "Agent" WHERE name IN (${names})); DELETE FROM "Agent" WHERE name IN (${names});`);
  console.log("agents left:", sql(`SELECT count(*) FROM "Agent";`).trim());
}
