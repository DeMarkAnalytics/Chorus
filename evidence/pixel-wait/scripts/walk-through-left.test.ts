import { scene, agent } from "./walk-through-sim";
import { navGridFromLayout } from "@/lib/iso/layout";
import { findPath, tileKey } from "@/lib/iso/path";
const fs = require("node:fs");
const log = (s: string) => fs.appendFileSync(process.env.OUT ?? "walk-through-left.txt", s + "\n");
describe("detail", () => {
  for (const [label, act] of [["15w", (i: number) => (i % 4 === 3 ? "researching" : "waiting")], ["9w", (i: number) => (i < 9 ? "waiting" : "working")]] as const) {
    for (const seed of (process.env.SEEDS ?? "9").split(",").map(Number)) it(`${label} ${seed}`, () => {
      const sim = scene(seed, Array.from({ length: 20 }, (_, i) => agent(`a${i}`, act(i), i)), 50);
      const nav = navGridFromLayout(sim.layout);
      let inEvent = new Set<string>();
      const targetSince = new Map<string, { t: string; at: number }>();
      const settledSince = new Map<string, number>();
      const walkSince = new Map<string, number>();
      for (let i = 0; i < 72_000; i++) {
        sim.frame();
        for (const [k, t] of sim.targets) { const id = `${t.tx},${t.ty}`; if (targetSince.get(k)?.t !== id) targetSince.set(k, { t: id, at: i }); }
        const poses = [...sim.poses.values()];
        for (const p of poses) { if (p.walking) { settledSince.delete(p.key); if (!walkSince.has(p.key)) walkSince.set(p.key, i); } else { walkSince.delete(p.key); if (!settledSince.has(p.key)) settledSince.set(p.key, i); } }
        const walkers = poses.filter((p) => p.walking);
        const now = new Set<string>();
        for (const w of walkers) for (const s of poses) {
          if (s.walking || Math.hypot(w.gx - s.gx, w.gy - s.gy) >= 0.25) continue;
          const id = `${w.key}>${s.key}`; now.add(id);
          if (inEvent.has(id)) continue;
          const snap = new Map(sim.waiting.snapshot().map((x) => [x.key, x]));
          const wr = sim.motion.route(w.key)!; const sr = sim.motion.route(s.key)!; const wt = sim.targets.get(w.key)!;
          const held = new Set([...sim.targets.values()].map((t) => tileKey(t.tx, t.ty)));
          const alt = findPath(nav, wr.tiles[0], { tx: wt.tx, ty: wt.ty }, (x, y) => (held.has(tileKey(x, y)) ? 1000 : 0));
          const last = alt?.at(-1);
          const others = (alt ?? []).filter((p) => p !== last && held.has(tileKey(p.tx, p.ty))).map((p) => `${p.tx},${p.ty}`);
          const st = sr.tiles[0];
          log(`${label} seed ${seed} frame ${i}: walker ${w.key} (${snap.get(w.key)?.place ?? sim.agents.find((a) => a.key === w.key)!.activity}, walking since ${i - walkSince.get(w.key)!} frames, target since ${i - targetSince.get(w.key)!.at}) at ${w.gx.toFixed(2)},${w.gy.toFixed(2)} route ${wr.tiles.map((t) => `${t.tx},${t.ty}`).join(" ")} | settled ${s.key} (${snap.get(s.key)?.place ?? "other"}/${snap.get(s.key)?.phase}) tile ${st.tx},${st.ty} pos ${s.gx.toFixed(2)},${s.gy.toFixed(2)} settled since ${i - settledSince.get(s.key)!} frames, target since ${i - targetSince.get(s.key)!.at} | a path planned from here now crosses ${others.length ? "the place of another agent at " + others.join(" and ") + ": no way around" : "no other agent's place: there is a way around"}`);
        }
        inEvent = now;
      }
    });
  }
});
