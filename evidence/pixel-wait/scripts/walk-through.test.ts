import { scene, agent } from "./walk-through-sim";
import { buildLayout } from "@/lib/iso/layout";
import { createNavGrid, findPath, tileKey } from "@/lib/iso/path";
const fs = require("node:fs");
const log = (s: string) => fs.appendFileSync(process.env.OUT ?? "walk-through.txt", s + "\n");

describe("crossing seats 2", () => {
  it("doorways", () => {
    for (const n of [4, 20, 60]) {
      const layout = buildLayout(n);
      const z = layout.zones.waiting;
      const s0 = z.slots[0], s2 = z.slots[2];
      const walk = new Set(layout.walkable);
      walk.delete(tileKey(s0.tx, s0.ty));
      walk.delete(tileKey(s2.tx, s2.ty));
      const nav = createNavGrid(walk, layout.walls);
      const from = { tx: z.tx + 2, ty: z.ty - 1 };
      let reach = 0, total = 0;
      for (const key of walk) {
        const tx = Math.floor(key / 65536), ty = key % 65536;
        if (tx < z.tx || tx >= z.tx + z.w || ty <= z.ty || ty >= z.ty + z.d) continue;
        total++;
        if (findPath(nav, from, { tx, ty })) reach++;
      }
      log(`layout for ${n}: with the tiles of stools 0 (${s0.tx},${s0.ty}) and 2 (${s2.tx},${s2.ty}) closed, ${reach} of ${total} waiting-zone tiles below the decor row can be reached from the corridor`);
    }
  });
  for (const [label, act] of [["15 waiting, 5 reading", (i: number) => (i % 4 === 3 ? "researching" : "waiting")], ["9 waiting, 11 working", (i: number) => (i < 9 ? "waiting" : "working")]] as const) {
    for (const seed of [7, 8, 9]) {
      it(`an hour, ${label}, seed ${seed}`, () => {
        const sim = scene(seed, Array.from({ length: 20 }, (_, i) => agent(`a${i}`, act(i), i)), 50);
        const cat = new Map<string, number>();
        let inEvent = new Set<string>();
        let dead = 0;
        const deadSeen = new Set<string>();
        for (let i = 0; i < 72_000; i++) {
          sim.frame();
          const poses = [...sim.poses.values()];
          const walkers = poses.filter((p) => p.walking);
          if (!walkers.length) { inEvent = new Set(); deadSeen.clear(); continue; }
          const snap = new Map(sim.waiting.snapshot().map((s) => [s.key, s]));
          const now = new Set<string>();
          for (const w of walkers) for (const s of poses) {
            if (s.walking) continue;
            const d = Math.hypot(w.gx - s.gx, w.gy - s.gy);
            const id = `${w.key}>${s.key}`;
            if (d < 0.25) {
              now.add(id);
              if (!inEvent.has(id)) {
                const st = snap.get(s.key);
                const c = !st ? "a researcher in its library seat" : st.place.startsWith("spot:") ? "a waiting agent standing at a spot" : st.place.startsWith("library:") ? "a waiting agent in a library seat" : "a waiting agent on a stool";
                cat.set(c, (cat.get(c) ?? 0) + 1);
              }
              if (d < 0.1 && !deadSeen.has(id)) { dead++; deadSeen.add(id); }
            } else deadSeen.delete(id);
          }
          inEvent = now;
        }
        const total = [...cat.values()].reduce((a, b) => a + b, 0);
        log(`${label}, seed ${seed}: a walker came within 0.25 m of a settled agent ${total} times in the hour (${(total / 60).toFixed(1)} a minute), within 0.1 m ${dead} times: ${JSON.stringify([...cat])}`);
      });
    }
  }
});
