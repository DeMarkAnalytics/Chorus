// Proof for the room picture: at rest, the scene drawn from its kept pictures has the same pixels as the scene drawn
// directly. One build, two sessions. The second session gives no 2D context to a canvas that is not in the page, so
// the scene cannot make a picture and takes its own direct path (floor, furniture and agents straight onto the canvas).
// Reduced motion, so the agents stand still and the same frame is compared.
// usage: PZP_BASE=... node proof.mjs [dprs=1,2] [size=full]
import { launch, openWorkspace, sql, touch, pick, selected } from "./lib.mjs";
import { createHash } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
const dprs = (process.argv[2] ?? "1,2").split(",").map(Number), size = process.argv[3] ?? "full";
const viewport = size === "full" ? { width: 1920, height: 1080 } : { width: 1440, height: 900 };
mkdirSync("out/proof", { recursive: true });
const BASELINE = { Tamsin: "working", Basil: "working", Juniper: "working", Marlow: "working", Lumen: "working", Atlas: "working", Quill: "working", Sable: "working", Orion: "waiting", Nova: "waiting", Hazel: "waiting", Indigo: "waiting", Wren: "researching", Fig: "researching", Clover: "researching", Vesper: "planning", Rook: "planning", Piper: "planning", Ember: "idle", Onyx: "idle" };
function settle() {
  const rows = Object.entries(BASELINE).map(([n, s]) => `('${n}','${s}')`).join(",");
  sql(`UPDATE "AgentSession" s SET "reportedActivity"=v.act, "reportedWaitingOn"=CASE WHEN v.act='waiting' THEN 'human' ELSE NULL END, "reportedActivityAt"=now(), "lastActiveAt"=now(), "updatedAt"=now() FROM "Agent" a, (VALUES ${rows}) v(name,act) WHERE a.uuid=s."agentUuid" AND a.name=v.name;`);
  touch();
}
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

async function session(dpr, direct) {
  settle();
  const { browser, ctx } = await launch({ dpr, viewport, size, reducedMotion: "reduce", args: process.env.PROOF_ARGS ? process.env.PROOF_ARGS.split(" ") : [] });
  await ctx.addInitScript((direct) => {
    window.__made = { pictures: 0, refused: 0 };
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...a) {
      if (!this.isConnected && a[0] === "2d") { if (direct && window.__zoomed) { window.__made.refused++; return null; } window.__made.pictures++; }
      return get.apply(this, a);
    };
  }, direct);
  // PROOF_MUTANT='{"leaveOut":{"assetId":"plant","nth":0}}' or '{"swapAgent":"Basil"}': against the mutated build only
  // (mutant.patch), the session that keeps pictures draws them with that fault. The run must then end outside the limit.
  if (!direct && process.env.PROOF_MUTANT) await ctx.addInitScript((m) => { window.__mutant = m; }, JSON.parse(process.env.PROOF_MUTANT));
  // PROOF_POLYGON=1: every ellipse is drawn as the same 128-sided polygon in both sessions, to take the browser's own
  // approximation of a curve out of the comparison (it depends on where a canvas cuts the curve).
  if (process.env.PROOF_POLYGON) await ctx.addInitScript(() => {
    for (const P of [CanvasRenderingContext2D.prototype, typeof OffscreenCanvasRenderingContext2D !== "undefined" ? OffscreenCanvasRenderingContext2D.prototype : null]) {
      if (!P) continue;
      P.ellipse = function (x, y, rx, ry) { for (let i = 0; i <= 128; i++) { const t = (i % 128) * Math.PI / 64; const px = x + rx * Math.cos(t), py = y + ry * Math.sin(t); if (i === 0) this.moveTo(px, py); else this.lineTo(px, py); } this.closePath(); };
    }
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const { dialog, canvas, box } = await openWorkspace(page);
  await page.waitForTimeout(5000);
  const b = await box.boundingBox();
  const at = (fx, fy) => [b.x + b.width * fx, b.y + b.height * fy];
  const shots = [];
  const shot = async (name) => {
    // A reported activity counts for 15 minutes: renewed at every step, so a slow run on a loaded host keeps its room.
    touch();
    // At rest: at least 1.2 s after the step, and then until no new picture was made for 0.8 s (20 s at most). The
    // sharp pictures of a new scale are made over several frames, and on a loaded host that takes longer than 1.2 s.
    // A build that never ends still shows: the shot is taken at 20 s and compared like any other.
    const began = Date.now();
    await page.waitForTimeout(1200);
    for (let last = -1, since = Date.now(); Date.now() - began < 20000; ) {
      const n = await page.evaluate(() => window.__made.pictures);
      if (n !== last) { last = n; since = Date.now(); } else if (Date.now() - since >= 800) break;
      await page.waitForTimeout(100);
    }
    const waited = Date.now() - began;
    const r = await canvas.evaluate((c) => ({ data: c.toDataURL("image/png"), w: c.width, h: c.height, made: { ...window.__made } }));
    shots.push({ name, ...r, waited, hash: sha(r.data), selected: (await selected(dialog).catch(() => [])).join(",") });
  };
  const wheel = async (fx, fy, notches) => { await page.mouse.move(...at(fx, fy)); for (let i = 0; i < Math.abs(notches); i++) { await page.mouse.wheel(0, notches < 0 ? -100 : 100); await page.waitForTimeout(30); } };
  const drag = async (fx, fy, dx, dy) => { const [x, y] = at(fx, fy); await page.mouse.move(x, y); await page.mouse.down(); for (let i = 1; i <= 8; i++) { await page.mouse.move(x + (dx * i) / 8, y + (dy * i) / 8); await page.waitForTimeout(20); } await page.mouse.up(); };
  await shot("0 whole scene");
  // From here the scene is zoomed: the direct session refuses the pictures.
  await page.evaluate(() => { window.__zoomed = true; });
  await wheel(0.45, 0.5, -2);
  await shot("1 zoomed 1.44 times at the middle");
  await wheel(0.3, 0.45, -4);
  await shot("2 zoomed 3 times over the desks: agents behind desks, close together");
  await drag(0.5, 0.5, -310, -130);
  await shot("3 dragged left and up");
  await drag(0.5, 0.5, 173, 91);
  await shot("4 dragged back part of the way");
  await wheel(0.6, 0.6, -12);
  await shot("5 at the zoom limit");
  await drag(0.4, 0.4, 420, 260);
  await shot("6 dragged at the limit");
  await drag(0.6, 0.6, -700, -333);
  await shot("7 dragged far, to other furniture");
  await wheel(0.5, 0.5, 3);
  await shot("8 zoomed out three notches");
  await pick(page, dialog, "Sable");
  await shot("9 Sable picked: ring, details open, scene moved for the panel");
  await wheel(0.35, 0.5, -3);
  await shot("10 zoomed in again with the panel open");
  await pick(page, dialog, "Orion");
  await shot("11 Orion picked");
  await wheel(0.4, 0.5, 2);
  await shot("12 zoomed out with a selection");
  await browser.close();
  return { shots, errors };
}

// Decodes two pictures and counts the pixels that differ, and by how much (largest difference of any channel, of 255).
import { chromium } from "/home/dev/worktrees/pixel-zoom-pan/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.mjs";
const differ = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const differPage = await differ.newPage();
const diff = (a, b) => differPage.evaluate(async ([a, b]) => {
  const load = (u) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = u; });
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  const px = (i) => { const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(i, 0, 0); return x.getImageData(0, 0, i.width, i.height).data; };
  const da = px(ia), db = px(ib);
  let n = 0, max = 0, one = 0, over8 = 0;
  // As the canvas holds them and the screen shows them: colour times alpha. A PNG stores the colour apart from the
  // alpha, so a pixel that is all but transparent would count with whatever colour is left in it.
  const pm = (d, i, c) => Math.round((d[i + c] * d[i + 3]) / 255);
  for (let i = 0; i < da.length; i += 4) {
    const d = Math.max(Math.abs(pm(da, i, 0) - pm(db, i, 0)), Math.abs(pm(da, i, 1) - pm(db, i, 1)), Math.abs(pm(da, i, 2) - pm(db, i, 2)), Math.abs(da[i + 3] - db[i + 3]));
    if (d) { n++; if (d > max) max = d; if (d === 1) one++; if (d > 8) over8++; }
  }
  return { n, share: n / (da.length / 4), max, one, over8, sameSize: ia.width === ib.width && ia.height === ib.height };
}, [a, b]);
// Within the browser's own repeatability: drawn directly, the scene differs from itself in 0.02% of its pixels by up to
// 14 of 255 when it is moved by whole pixels (proof2.mjs). An object drawn in the wrong order, or missing, changes
// thousands of pixels by far more.
// The limit: at most 0.5% of the pixels differ at all, at most 0.01% by more than 8 of 255, and none by more than 48.
const LIMIT = { share: 0.005, over8: 0.0001, max: 48 };

let failed = 0;
const report = [];
for (const dpr of dprs) {
  const kept = await session(dpr, false);
  const direct = await session(dpr, true);
  console.log(`\n${process.env.PROOF_ARGS ?? "default flags"}${process.env.PROOF_POLYGON ? ", ellipses as polygons" : ""}\nDPR ${dpr}, ${size} size ${viewport.width} x ${viewport.height}; host load ${os.loadavg()[0].toFixed(1)}; page errors: ${kept.errors.length + direct.errors.length}`);
  for (const [i, a] of kept.shots.entries()) {
    const b = direct.shots[i];
    const d = a.data === b.data ? { n: 0, share: 0, max: 0, one: 0, over8: 0, sameSize: true } : await diff(a.data, b.data);
    // The whole scene is the control: both sessions draw it the same way. Zoomed, the first must have made pictures and the second none.
    const used = i === 0 ? true : a.made.pictures > kept.shots[0].made.pictures && b.made.refused > 0 && b.made.pictures === direct.shots[0].made.pictures;
    const pixels = a.w * a.h;
    const ok = used && d.sameSize && a.selected === b.selected && d.share <= LIMIT.share && d.over8 / pixels <= LIMIT.over8 && d.max <= LIMIT.max && (i > 0 || d.n === 0);
    if (!ok) failed++;
    if (process.env.PROOF_MUTANT && !ok) { writeFileSync(`out/proof/mutant${process.env.PROOF_TAG ?? ""}-dpr${dpr}-${i}-pictures.png`, Buffer.from(a.data.split(",")[1], "base64")); writeFileSync(`out/proof/mutant${process.env.PROOF_TAG ?? ""}-dpr${dpr}-${i}-direct.png`, Buffer.from(b.data.split(",")[1], "base64")); }
    if (d.n && !process.env.PROOF_MUTANT) { writeFileSync(`out/proof/dpr${dpr}-${i}-pictures.png`, Buffer.from(a.data.split(",")[1], "base64")); writeFileSync(`out/proof/dpr${dpr}-${i}-direct.png`, Buffer.from(b.data.split(",")[1], "base64")); }
    console.log(`${!ok ? "DIFFERENT" : d.n ? "WITHIN" : "SAME"}  ${a.name}: ${a.w} x ${a.h} px; ${d.n} pixels differ (${(d.share * 100).toFixed(3)}%), ${d.one} of them by 1, ${d.over8} by more than 8, largest ${d.max} of 255; pictures made ${a.made.pictures} / ${b.made.pictures}, refused ${a.made.refused} / ${b.made.refused}; selected ${a.selected || "nobody"} / ${b.selected || "nobody"}; waited ${a.waited} / ${b.waited} ms; ${a.hash}`);
    report.push({ dpr, size, step: a.name, ok, px: [a.w, a.h], differing: d.n, share: d.share, byOne: d.one, byMoreThan8: d.over8, largest: d.max, selected: a.selected, hash: a.hash, waitedMs: a.waited, picturesMade: a.made.pictures, refusedInDirect: b.made.refused });
  }
  if (process.env.PROOF_MUTANT) writeFileSync(`out/proof/mutant${process.env.PROOF_TAG ?? ""}-dpr${dpr}-2-desks.png`, Buffer.from(kept.shots[2].data.split(",")[1], "base64"));
  else {
    writeFileSync(`out/proof/dpr${dpr}-5-limit.png`, Buffer.from(kept.shots[5].data.split(",")[1], "base64"));
    writeFileSync(`out/proof/dpr${dpr}-2-desks.png`, Buffer.from(kept.shots[2].data.split(",")[1], "base64"));
  }
}
await differ.close();
writeFileSync(`out/proof-${size}${process.env.PROOF_TAG ?? ""}.json`, JSON.stringify(report, null, 1));
console.log(failed ? `\n${failed} step(s) outside the limit` : `\nall steps within the limit (${LIMIT.share * 100}% of pixels differ, ${LIMIT.over8 * 100}% by more than 8, none by more than ${LIMIT.max} of 255)`);
process.exit(failed ? 1 : 0);
