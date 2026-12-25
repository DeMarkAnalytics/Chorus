import { buildLayout, navGridFromLayout } from "@/lib/iso/layout";
import { findPath, tileKey } from "@/lib/iso/path";
import { Waiting } from "@/lib/iso/waiting";
const fs = require("node:fs");
const log = (s: string) => fs.appendFileSync(process.env.OUT ?? "plan-cost.txt", s + "\n");
it("plan cost", () => {
  for (const n of [20, 60]) {
    const layout = buildLayout(n); const nav = navGridFromLayout(layout);
    const stools = layout.zones.waiting.slots; const from = layout.zones.workstation.slots[0]; const to = stools[4];
    const time = (label: string, held: Set<number>, toll: boolean) => {
      const f = toll ? (x: number, y: number) => (held.has(tileKey(x, y)) ? 1000 : 0) : undefined;
      for (let i = 0; i < 200; i++) findPath(nav, from, to, f);
      const t0 = performance.now(); const N = 2000; let steps = 0;
      for (let i = 0; i < N; i++) steps = findPath(nav, from, to, f)!.length;
      log(`${n} agents (${layout.walkable.size} floor tiles), ${label}: ${((performance.now() - t0) / N * 1000).toFixed(0)} µs a plan, ${steps} steps`);
    };
    const all = new Set(Object.values(layout.zones).flatMap((z) => z.slots.slice(0, n).map((s) => tileKey(s.tx, s.ty))));
    time("no toll (before)", new Set(), false);
    time("one agent on stool 0", new Set([tileKey(stools[0].tx, stools[0].ty)]), true);
    time("agents on stools 0 and 2: no way around", new Set([tileKey(stools[0].tx, stools[0].ty), tileKey(stools[2].tx, stools[2].ty)]), true);
    time("every seat of every zone held", all, true);
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) new Waiting(() => 0.5).update({ now: 0, running: true, reducedMotion: false, layout, keep: layout, nav, waiting: [], readers: new Set(), route: () => undefined });
    log(`${n} agents: first update of a room (finds the open spots and the entrance stools): ${((performance.now() - t0) / 50).toFixed(2)} ms`);
  }
});
