// Proof for a walking agent in other agents' areas: while one agent walks out of the desks past agents that sit still,
// and back in again, the scene drawn from its kept pictures has the same pixels as the scene drawn directly, at every
// look along the walk. One build, two sessions, as in proof.mjs: the second gives no 2D context to a canvas that is not
// in the page, so the scene draws directly.
// The clock is the script's own: every frame gets the time the script says, and the time moves only when the script
// moves it, by the same steps in both sessions. So both sessions draw the same moment of the same walk. Nobody waits,
// because waiting agents wander by chance.
// WALK_MODE says what the agents that sit still do meanwhile:
// - clips (default): they play their clips, as in the app. Their own areas are then drawn again a few times a second
//   anyway, so this run shows the usual picture but would not show an area that forgets other agents.
// - flat: the character pictures do not load, so agents are the 2D sprites, which have no clips. An agent that sits
//   still never changes its look: its area is drawn again only for the walker. This run shows such a fault.
// - jump: reduced motion. Nobody walks and no clip plays: the walker is at the desk in one frame and gone in the next.
// usage: PZP_BASE=... [WALK_MODE=clips|flat|jump] node walkproof.mjs [dprs=1,2] [walker=Basil]
import { launch, openWorkspace, sql, touch } from "./lib.mjs";
import { chromium } from "/home/dev/worktrees/pixel-zoom-pan/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright/index.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
const dprs = (process.argv[2] ?? "1,2").split(",").map(Number), walker = process.argv[3] ?? "Basil";
const viewport = { width: 1920, height: 1080 }, size = "full";
const MODE = process.env.WALK_MODE ?? "clips";
// WALK_AT=0.08,0.36: the place in the scene box to zoom at. WALK_AWAY: the activity the walker leaves for.
const AT = process.env.WALK_AT ? process.env.WALK_AT.split(",").map(Number) : null;
const LOOK_MS = Number(process.env.WALK_LOOK_MS ?? 400), LOOKS = Number(process.env.WALK_LOOKS ?? (MODE === "jump" ? 3 : 28));
const DIR = `out/walk-${MODE}${process.env.PROOF_TAG ?? ""}`;
mkdirSync(DIR, { recursive: true });
// As the other scripts leave the room, and the same with nobody waiting.
const BASELINE = { Tamsin: "working", Basil: "working", Juniper: "working", Marlow: "working", Lumen: "working", Atlas: "working", Quill: "working", Sable: "working", Orion: "waiting", Nova: "waiting", Hazel: "waiting", Indigo: "waiting", Wren: "researching", Fig: "researching", Clover: "researching", Vesper: "planning", Rook: "planning", Piper: "planning", Ember: "idle", Onyx: "idle" };
const NOBODY_WAITS = { ...BASELINE, Orion: "researching", Nova: "researching", Hazel: "planning", Indigo: "idle" };
const AWAY = process.env.WALK_AWAY ?? (NOBODY_WAITS[walker] === "idle" ? "working" : "idle");
function setRoom(room) {
  const rows = Object.entries(room).map(([n, s]) => `('${n}','${s}')`).join(",");
  sql(`UPDATE "AgentSession" s SET "reportedActivity"=v.act, "reportedWaitingOn"=CASE WHEN v.act='waiting' THEN 'human' ELSE NULL END, "reportedActivityAt"=now(), "lastActiveAt"=now(), "updatedAt"=now() FROM "Agent" a, (VALUES ${rows}) v(name,act) WHERE a.uuid=s."agentUuid" AND a.name=v.name;`);
  touch();
}

// A reported activity counts for 15 minutes (REPORTED_ACTIVITY_TTL_MS). On a loaded host a session takes longer than
// that, and the agents whose activity ran out would walk off in one session and not in the other. So the time of every
// report is renewed before each look, and a look more than 12 minutes after the last renewal does not count.
const keepRoom = () => sql(`UPDATE "AgentSession" SET "reportedActivityAt"=now(), "lastActiveAt"=now() WHERE "reportedActivity" IS NOT NULL;`);
const ROOM_HOLDS_MS = 12 * 60_000;

async function session(dpr, direct) {
  setRoom(NOBODY_WAITS);
  let renewed = Date.now();
  const { browser, ctx } = await launch({ dpr, viewport, size, reducedMotion: MODE === "jump" ? "reduce" : "no-preference" });
  if (MODE === "flat") await ctx.route("**/iso/characters/**", (r) => r.abort());
  await ctx.addInitScript((direct) => {
    // The script's clock: 5 s after the page's start, until the script moves it.
    const raf = window.requestAnimationFrame.bind(window);
    window.__raf = raf;
    window.__t = 5000;
    window.requestAnimationFrame = (cb) => raf(() => cb(window.__t));
    performance.now = () => window.__t;
    window.__made = { pictures: 0, refused: 0 };
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...a) {
      if (!this.isConnected && a[0] === "2d") { if (direct && window.__zoomed) { window.__made.refused++; return null; } window.__made.pictures++; }
      return get.apply(this, a);
    };
    // The areas a frame copies onto the scene: a kept canvas that is not a square piece of the room, put there unscaled.
    window.__areas = { now: [], last: [] };
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (x, y, w, h) {
      if (this.canvas.isConnected && this.canvas.dataset.testid === "pixel-canvas" && w >= this.canvas.width / (window.devicePixelRatio || 1) - 1 && x === 0 && y === 0) { window.__areas.last = window.__areas.now; window.__areas.now = []; }
      return clear.apply(this, arguments);
    };
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (src, ...a) {
      if (this.canvas.isConnected && this.canvas.dataset.testid === "pixel-canvas" && src instanceof HTMLCanvasElement && !src.isConnected && a.length === 2 && src.width !== src.height) window.__areas.now.push([a[0], a[1], src.width, src.height]);
      return draw.call(this, src, ...a);
    };
  }, direct);
  // PROOF_MUTANT='{"ownAgentOnly":true}': against the mutated build only (mutant.patch), the session that keeps
  // pictures draws an area again for its own agent only. The run must then end outside the limit.
  if (!direct && process.env.PROOF_MUTANT) await ctx.addInitScript((m) => { window.__mutant = m; }, JSON.parse(process.env.PROOF_MUTANT));
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const { canvas, box } = await openWorkspace(page);
  await page.waitForTimeout(4000);
  // Moves the clock by whole steps; the scene draws a frame for each.
  const advance = (ms, step = 16) => page.evaluate(async ([ms, step]) => { for (let done = 0; done < ms; done += step) { window.__t += step; await new Promise((r) => window.__raf(() => window.__raf(r))); } return window.__t; }, [ms, step]);
  await advance(1600);
  const b = await box.boundingBox();
  const at = (fx, fy) => [b.x + b.width * fx, b.y + b.height * fy];
  const wheel = async (fx, fy, notches) => { await page.mouse.move(...at(fx, fy)); for (let i = 0; i < Math.abs(notches); i++) { await page.mouse.wheel(0, notches < 0 ? -100 : 100); await page.waitForTimeout(60); await advance(32); } };
  const shots = [];
  // At rest the scene draws only when an agent's clip is due, counted from its last drawing, and the session that
  // draws directly draws on every frame. So the two can show moments a few frames apart, and a clip that has moved
  // on in between. A small drag out and back, with the clock standing still, makes both draw at this very moment.
  const align = async () => { const [x, y] = at(0.5, 0.93); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 40, y, { steps: 2 }); await page.waitForTimeout(80); await page.mouse.move(x, y, { steps: 2 }); await page.mouse.up(); };
  const shot = async (name) => {
    const late = Date.now() - renewed > ROOM_HOLDS_MS;
    keepRoom();
    renewed = Date.now();
    await align();
    await page.waitForTimeout(150);
    const r = await canvas.evaluate((c) => ({ data: c.toDataURL("image/png"), w: c.width, h: c.height, made: { ...window.__made }, areas: window.__areas.now, t: window.__t }));
    shots.push({ name, late, ...r });
  };
  // The roster comes with a server action every 30 s: after a change, wait for the next one, and for the scene to take it.
  const nextRoster = async () => {
    await page.waitForResponse((r) => r.request().method() === "POST" && r.request().headers()["next-action"] !== undefined, { timeout: 40_000 });
    await page.waitForTimeout(1500);
  };
  await page.evaluate(() => { window.__zoomed = true; });
  // Three times, at the walker's place with its neighbours. WALK_AT: where in the scene box the wheel turns.
  if (AT) await wheel(AT[0], AT[1], -6);
  else { await wheel(0.45, 0.5, -2); await wheel(0.3, 0.45, -4); }
  // The sharper furniture loads in real time: let it come, then let the room be drawn sharp.
  await page.waitForTimeout(3000);
  await advance(1200);
  await advance(400);
  await shot(`0 ${walker} in place, before the walk`);
  const walk = async (activity, label) => {
    keepRoom();
    sql(`UPDATE "AgentSession" s SET "reportedActivity"='${activity}', "reportedActivityAt"=now(), "updatedAt"=now() FROM "Agent" a WHERE a.uuid=s."agentUuid" AND a.name='${walker}';`);
    await nextRoster();
    for (let i = 1; i <= LOOKS; i++) {
      await advance(LOOK_MS);
      await shot(`${label}, ${(i * LOOK_MS / 1000).toFixed(1)} s into the walk`);
    }
  };
  await walk(AWAY, `leaves (${AWAY})`);
  await walk(NOBODY_WAITS[walker], `comes back (${NOBODY_WAITS[walker]})`);
  for (let i = 1; i <= 3; i++) { await advance(1500); await shot(`in place again, ${(i * 1.5).toFixed(1)} s later`); }
  await browser.close();
  return { shots, errors };
}

const differ = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true });
const differPage = await differ.newPage();
const diff = (a, b) => differPage.evaluate(async ([a, b]) => {
  const load = (u) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = u; });
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  const px = (i) => { const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(i, 0, 0); return x.getImageData(0, 0, i.width, i.height).data; };
  const da = px(ia), db = px(ib);
  let n = 0, max = 0, one = 0, over8 = 0;
  // Colour times alpha, as the canvas holds it and the screen shows it (see proof.mjs).
  const pm = (d, i, c) => Math.round((d[i + c] * d[i + 3]) / 255);
  for (let i = 0; i < da.length; i += 4) {
    const d = Math.max(Math.abs(pm(da, i, 0) - pm(db, i, 0)), Math.abs(pm(da, i, 1) - pm(db, i, 1)), Math.abs(pm(da, i, 2) - pm(db, i, 2)), Math.abs(da[i + 3] - db[i + 3]));
    if (d) { n++; if (d > max) max = d; if (d === 1) one++; if (d > 8) over8++; }
  }
  return { n, share: n / (da.length / 4), max, one, over8, sameSize: ia.width === ib.width && ia.height === ib.height };
}, [a, b]);
// The same limit as proof.mjs.
const LIMIT = { share: 0.005, over8: 0.0001, max: 48 };
const touchRects = (p, q) => p[0] < q[0] + q[2] && p[0] + p[2] > q[0] && p[1] < q[1] + q[3] && p[1] + p[3] > q[1];
const keyOf = (r) => r.join(",");

let failed = 0;
const report = [];
for (const dpr of dprs) {
  const kept = await session(dpr, false);
  const direct = await session(dpr, true);
  console.log(`\nDPR ${dpr}, full size ${viewport.width} x ${viewport.height}; mode ${MODE}${process.env.PROOF_MUTANT ? `; FAULT ${process.env.PROOF_MUTANT}` : ""}; ${walker} ${MODE === "jump" ? "is moved" : "walks"}; host load ${os.loadavg()[0].toFixed(1)}; page errors: ${kept.errors.length + direct.errors.length}${kept.errors.length + direct.errors.length ? " " + [...kept.errors, ...direct.errors].slice(0, 2).join(" | ") : ""}`);
  // The areas of the agents that sit still: those of the look before the walk. The walker's is the one that was not there.
  const still = new Set(kept.shots[0].areas.map(keyOf));
  let before = null, seen = { inside: 0, left: 0, moved: 0 };
  for (const [i, a] of kept.shots.entries()) {
    const b = direct.shots[i];
    const d = a.data === b.data ? { n: 0, share: 0, max: 0, one: 0, over8: 0, sameSize: true } : await diff(a.data, b.data);
    const pixels = a.w * a.h;
    // The first session made pictures, the second none since the zoom, and both stand at the same time.
    const used = a.made.pictures > 0 && b.made.refused > 0 && a.t === b.t && a.made.refused === 0 && !a.late && !b.late;
    const ok = used && d.sameSize && d.share <= LIMIT.share && d.over8 / pixels <= LIMIT.over8 && d.max <= LIMIT.max;
    if (!ok) failed++;
    // Where the walker is: its area, and the areas of sitting agents that it reaches into.
    const own = i === 0 ? null : a.areas.find((r) => !still.has(keyOf(r))) ?? null;
    const others = a.areas.filter((r) => r !== own);
    const inOthers = own ? others.filter((r) => touchRects(own, r)).length : null;
    const wasIn = before?.own ? before.others.filter((r) => touchRects(before.own, r)).map(keyOf) : [];
    const leftNow = own ? wasIn.filter((k) => !others.filter((r) => touchRects(own, r)).map(keyOf).includes(k)).length : 0;
    const walked = !!own && (!before?.own || keyOf(own) !== keyOf(before.own));
    if (walked) seen.moved++;
    if (walked && inOthers > 0) seen.inside++;
    if (leftNow > 0) seen.left += leftNow;
    before = { own, others };
    const where = i === 0 ? `${a.areas.length} areas in view` : own ? `walker's area at ${own[0]},${own[1]} reaches into ${inOthers} sitting agent's area(s)${leftNow ? `, has just left ${leftNow}` : ""}` : `walker at rest or out of view (${a.areas.length} areas)`;
    if (i % 4 === 0 || !ok || leftNow) { writeFileSync(`${DIR}/dpr${dpr}-${String(i).padStart(2, "0")}-pictures.png`, Buffer.from(a.data.split(",")[1], "base64")); if (!ok) writeFileSync(`${DIR}/dpr${dpr}-${String(i).padStart(2, "0")}-direct.png`, Buffer.from(b.data.split(",")[1], "base64")); }
    console.log(`${!ok ? "DIFFERENT" : d.n ? "WITHIN" : "SAME"}  ${a.name}: ${d.n} pixels differ (${(d.share * 100).toFixed(3)}%), ${d.over8} by more than 8, largest ${d.max} of 255; ${where}; time ${a.t} / ${b.t}${a.late || b.late ? "; ROOM NOT RENEWED IN TIME, the look does not count" : ""}; pictures made ${a.made.pictures} / refused ${b.made.refused}`);
    report.push({ dpr, look: a.name, ok, px: [a.w, a.h], differing: d.n, share: d.share, byMoreThan8: d.over8, largest: d.max, time: a.t, walkerArea: own, reachesInto: inOthers, justLeft: leftNow, areas: a.areas.length });
  }
  console.log(`DPR ${dpr}: the walker's area moved in ${seen.moved} looks, reached into a sitting agent's area in ${seen.inside} of them, and had just left one ${seen.left} time(s)`);
  if (MODE === "jump") {
    // The walker's area at the desk is the one that is gone in the first look after it left.
    const gone = kept.shots[0].areas.filter((r) => !kept.shots[1].areas.some((q) => keyOf(q) === keyOf(r)));
    const reached = gone.map((r) => kept.shots[0].areas.filter((q) => q !== r && touchRects(q, r)).length);
    console.log(`DPR ${dpr}: ${gone.length} area(s) gone after the move (${gone.map(keyOf).join(" | ")}), which reached into ${reached.join(", ")} other area(s)`);
    if (gone.length !== 1 || !reached[0]) { console.log("the walker's area did not reach into another: nothing is shown"); failed++; }
  } else if (!seen.inside || !seen.left) { console.log("the walk did not cross and leave an area: nothing is shown"); failed++; }
}
await differ.close();
setRoom(BASELINE);
writeFileSync(`out/walkproof-${MODE}${process.env.PROOF_TAG ?? ""}.json`, JSON.stringify(report, null, 1));
console.log(failed ? `\n${failed} look(s) outside the limit` : `\nall looks within the limit (${LIMIT.share * 100}% of pixels differ, ${LIMIT.over8 * 100}% by more than 8, none by more than ${LIMIT.max} of 255)`);
process.exit(failed ? 1 : 0);
