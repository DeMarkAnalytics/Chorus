import { buildLayout, navGridFromLayout, roomCapacity, slotsInUse, type IsoLayout } from "@/lib/iso/layout";
import { IsoMotion, type AgentPose, type MotionTarget } from "@/lib/iso/motion";
import type { NavGrid } from "@/lib/iso/path";
import type { BoardCrew } from "@/lib/iso/targets";
import { Waiting, settleScene, waitersAndReaders } from "@/lib/iso/waiting";
import { ACTIVITY_ZONE, type PlacedAgent } from "@/lib/pixel-scene-layout";

export const agent = (key: string, activity: any, home: number): PlacedAgent => ({ key, name: key, activity, zone: (ACTIVITY_ZONE as any)[activity], home });
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function scene(seed: number, roster: PlacedAgent[], frameMs = 100) {
  const motion = new IsoMotion();
  const waiting = new Waiting(seeded(seed));
  const rooms = new Map<number, { layout: IsoLayout; nav: NavGrid }>();
  const room = (capacity: number) => {
    if (!rooms.has(capacity)) { const layout = buildLayout(0, capacity); rooms.set(capacity, { layout, nav: navGridFromLayout(layout) }); }
    return rooms.get(capacity)!;
  };
  let crew: BoardCrew = new Map();
  const sim = {
    now: 0, agents: roster, running: true, reducedMotion: false, held: 0,
    layout: undefined as unknown as IsoLayout,
    targets: new Map<string, MotionTarget>(), poses: new Map<string, AgentPose>(), furthest: 0, waiting, motion,
    settle(always: boolean) {
      const keepCapacity = roomCapacity(sim.agents.length, slotsInUse(sim.agents));
      sim.held = Math.max(sim.held, keepCapacity);
      const { layout, nav } = room(sim.held);
      const keep = room(keepCapacity).layout;
      sim.layout = layout;
      const step = settleScene(waiting, motion, { now: sim.now, running: sim.running, reducedMotion: sim.reducedMotion, always, agents: sim.agents, ...waitersAndReaders(sim.agents), layout, keep, nav, crew });
      crew = step.crew;
      if (step.targets) sim.targets = new Map(step.targets.map((t) => [t.key, t]));
      if (step.shrink) { sim.held = keepCapacity; sim.settle(true); }
    },
    draw() {
      const before = sim.poses;
      sim.poses = new Map(motion.poses(sim.now).map((p) => [p.key, p]));
      for (const [key, pose] of sim.poses) { const was = before.get(key); if (was) sim.furthest = Math.max(sim.furthest, Math.hypot(pose.gx - was.gx, pose.gy - was.gy)); }
    },
    frame(ms = frameMs) { sim.now += ms; sim.settle(false); sim.draw(); },
    roster(next: PlacedAgent[]) { sim.agents = next; sim.settle(true); },
    out: () => waiting.snapshot().filter((s) => s.round).length,
    walking: (key: string) => motion.route(key)?.settled === false,
  };
  sim.settle(true);
  sim.draw();
  return sim;
}
