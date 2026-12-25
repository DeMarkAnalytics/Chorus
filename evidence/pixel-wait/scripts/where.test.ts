import { scene, agent } from "./walk-through-sim";
const fs = require("node:fs");
const log = (s: string) => fs.appendFileSync(process.env.OUT ?? "where.txt", s + "\n");
it("where waiting agents are", () => {
  for (const count of [4, 9]) {
    const tot = { stool: 0, library: 0, out: 0 }; let noStool = 0, frames = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const sim = scene(seed, Array.from({ length: 20 }, (_, i) => agent(`a${i}`, i < count ? "waiting" : "working", i)), 100);
      for (let i = 0; i < 36_000; i++) {
        sim.frame(); frames++;
        const snap = sim.waiting.snapshot(); let onStool = 0;
        for (const s of snap) {
          if (s.phase === "seated" && s.place.startsWith("waiting:")) { tot.stool++; onStool++; }
          else if (s.phase === "seated" && s.place.startsWith("library:")) tot.library++;
          else tot.out++;
        }
        if (onStool === 0) noStool++;
      }
    }
    const all = tot.stool + tot.library + tot.out; const pct = (n: number) => `${Math.round((n / all) * 100)}%`;
    log(`${count} waiting, 5 seeds of an hour: on a stool ${pct(tot.stool)}, in a library seat ${pct(tot.library)}, walking or standing ${pct(tot.out)}; nobody on a stool in ${Math.round((noStool / frames) * 100)}% of the frames`);
  }
});
