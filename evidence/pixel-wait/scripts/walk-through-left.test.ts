// Every pass of a walker through a settled agent, with the cause. The way around is judged at the last moment the
// walker could still have turned: the frame in which it began the tile step onto the settled agent's tile, after the
// places of that frame were given out. A new plan would have started from the tile it was stepping onto then.
// A pass is a walker within 0.25 m of a settled agent. METHOD=frames looks at the positions of each frame;
// METHOD=stretch (the default, and what the tests in waiting.test.ts do) at the nearest point of the stretch the
// walker covered in the frame.
// Env: SEEDS, OUT, METHOD, FRAME_MS (default 50), FRAMES (default one hour at that frame time).
import { scene, agent } from "./walk-through-sim";
import { navGridFromLayout } from "@/lib/iso/layout";
import { findPath, tileKey } from "@/lib/iso/path";
const fs = require("node:fs");
const FRAME_MS = Number(process.env.FRAME_MS ?? 50);
const FRAMES = Number(process.env.FRAMES ?? Math.round(3_600_000 / FRAME_MS));
const STRETCH = (process.env.METHOD ?? "stretch") === "stretch";
// The distance from `p` to the stretch from `a` to `b`.
function apart(p: { gx: number; gy: number }, a: { gx: number; gy: number }, b: { gx: number; gy: number }): number {
  const dx = b.gx - a.gx, dy = b.gy - a.gy;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.gx - a.gx) * dx + (p.gy - a.gy) * dy) / len));
  return Math.hypot(p.gx - (a.gx + t * dx), p.gy - (a.gy + t * dy));
}
const log = (s: string) => fs.appendFileSync(process.env.OUT ?? "walk-through-left.txt", s + "\n");
type Tile = { tx: number; ty: number };
type Moment = { at: number; from: Tile; to: Tile; held: Set<number> };
const name = (t: Tile) => `${t.tx},${t.ty}`;
const key = (t: Tile) => tileKey(t.tx, t.ty);
describe("detail", () => {
  for (const [label, act] of [["15w", (i: number) => (i % 4 === 3 ? "researching" : "waiting")], ["9w", (i: number) => (i < 9 ? "waiting" : "working")]] as const) {
    for (const seed of (process.env.SEEDS ?? "9").split(",").map(Number)) it(`${label} ${seed}`, () => {
      const sim = scene(seed, Array.from({ length: 20 }, (_, i) => agent(`a${i}`, act(i), i)), FRAME_MS);
      const nav = navGridFromLayout(sim.layout);
      let inEvent = new Set<string>();
      const placeOf = new Map<string, string>();
      const since = new Map<string, number>(); // agent: the frame it was given the place it has
      const decided = new Map<string, Map<number, Moment>>(); // walker: per tile of this walk, the moment it began the step onto it
      let passes = 0;
      for (let i = 0; i < FRAMES; i++) {
        sim.now += FRAME_MS;
        sim.settle(false);
        const held = new Set([...sim.targets.values()].map(key));
        for (const [k, t] of sim.targets) if (placeOf.get(k) !== name(t)) { placeOf.set(k, name(t)); since.set(k, i); }
        const before = new Map<string, Moment>();
        for (const [k, t] of sim.targets) {
          const r = sim.motion.route(k)!;
          if (r.settled) { decided.delete(k); continue; }
          const moment = (from: Tile): Moment => ({ at: i, from, to: { tx: t.tx, ty: t.ty }, held });
          // A walk that begins in this frame was planned from the tile the agent stood on.
          if (!decided.has(k)) decided.set(k, new Map([[key(r.tiles[1] ?? r.tiles[0]), moment(r.tiles[0])]]));
          before.set(k, moment(r.tiles[1] ?? r.tiles[0]));
        }
        const was = sim.poses;
        sim.draw();
        for (const [k, m] of before) {
          const r = sim.motion.route(k)!;
          const onto = r.tiles[1];
          if (!r.settled && onto && key(onto) !== key(m.from)) decided.get(k)!.set(key(onto), m);
        }
        const poses = [...sim.poses.values()];
        const now = new Set<string>();
        for (const w of poses) for (const s of poses) {
          if (!w.walking || s.walking || w.key === s.key) continue;
          if (apart(s, (STRETCH && was.get(w.key)) || w, w) >= 0.25) continue;
          const id = `${w.key}>${s.key}`; now.add(id);
          if (inEvent.has(id)) continue;
          passes++;
          const tile = sim.motion.route(s.key)!.tiles[0];
          const had = since.get(s.key)!;
          const m = decided.get(w.key)?.get(key(tile));
          let cause: string;
          if (!m) cause = "the walker's step onto this tile was not recorded";
          else if (had > m.at) cause = `the walker began its step onto this tile ${i - m.at} frames ago, before the agent was given it: it finishes the step`;
          else {
            const way = findPath(nav, m.from, m.to, (x, y) => (m.held.has(tileKey(x, y)) ? 1000 : 0)) ?? [];
            const over = way.slice(0, -1).filter((p) => m.held.has(key(p))).map(name);
            cause = `when the walker began its step onto this tile, ${i - m.at} frames ago, the cheapest way from ${name(m.from)} to ${name(m.to)} ${over.length ? "went over the place of an agent at " + over.join(" and ") + ": no way around" : "went over nobody's place: there was a way around"}`;
          }
          log(`${label} seed ${seed} frame ${i}: walker ${w.key} through ${s.key} on tile ${name(tile)}; the agent was given this place ${i - had} frames ago; ${cause}`);
        }
        inEvent = now;
      }
      log(`${label} seed ${seed}: ${passes} in ${FRAMES} frames of ${FRAME_MS} ms, ${STRETCH ? "along the stretch of each frame" : "at the frames"}`);
    });
  }
});
