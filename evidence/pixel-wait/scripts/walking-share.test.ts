// How often somebody walks: the table "Frames in which somebody walks" in docs/pixel-view-budget.md.
// To run it, copy this file to src/lib/iso/__tests__/ in the repo and run: npx vitest run src/lib/iso/__tests__/walking-share.test.ts
// The first part is the test scene of src/lib/iso/__tests__/waiting.test.ts at the head of the PR.
import { describe, expect, it } from "vitest";
import type { AgentActivity } from "@/lib/agent-activity";
import { buildLayout, navGridFromLayout, roomCapacity, slotsInUse, zoneAt, type IsoLayout } from "@/lib/iso/layout";
import { IsoMotion, TILES_PER_SECOND, type AgentPose, type MotionTarget } from "@/lib/iso/motion";
import { createNavGrid, tileKey, type NavGrid } from "@/lib/iso/path";
import type { BoardCrew } from "@/lib/iso/targets";
import { WAITING, Waiting, settleScene, waitersAndReaders, type WaitingInput } from "@/lib/iso/waiting";
import { agent, seeded } from "@/lib/iso/__tests__/settled";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";

const everyone = (count: number, activity: (i: number) => AgentActivity = () => "waiting") => Array.from({ length: count }, (_, i) => agent(`a${i}`, activity(i), i));
const FRAME_MS = 100;
// The furthest an agent walks in one frame, in tiles.
const STEP = (TILES_PER_SECOND * FRAME_MS) / 1000 + 1e-9;

/**
 * One scene as the canvas runs it: a roster, the waiting agents' choices, the walks, and a room that grows with the
 * roster at once and shrinks only when nobody is left in the part that goes away.
 */
function scene(seed: number, roster: PlacedAgent[]) {
  const motion = new IsoMotion();
  const waiting = new Waiting(seeded(seed));
  const rooms = new Map<number, { layout: IsoLayout; nav: NavGrid }>();
  const room = (capacity: number) => {
    if (!rooms.has(capacity)) {
      const layout = buildLayout(0, capacity);
      rooms.set(capacity, { layout, nav: navGridFromLayout(layout) });
    }
    return rooms.get(capacity)!;
  };
  let crew: BoardCrew = new Map();
  const sim = {
    now: 0,
    agents: roster,
    running: true,
    reducedMotion: false,
    // Slots per zone of the room as drawn.
    held: 0,
    layout: undefined as unknown as IsoLayout,
    targets: new Map<string, MotionTarget>(),
    poses: new Map<string, AgentPose>(),
    // The furthest any agent moved between two frames, in tiles, since the scene started.
    furthest: 0,
    waiting,
    motion,
    settle(always: boolean) {
      const keepCapacity = roomCapacity(sim.agents.length, slotsInUse(sim.agents));
      sim.held = Math.max(sim.held, keepCapacity);
      const { layout, nav } = room(sim.held);
      const keep = room(keepCapacity).layout;
      sim.layout = layout;
      const step = settleScene(waiting, motion, {
        now: sim.now,
        running: sim.running,
        reducedMotion: sim.reducedMotion,
        always,
        agents: sim.agents,
        ...waitersAndReaders(sim.agents),
        layout,
        keep,
        nav,
        crew,
      });
      crew = step.crew;
      if (step.targets) sim.targets = new Map(step.targets.map((t) => [t.key, t]));
      if (step.shrink) {
        sim.held = keepCapacity;
        sim.settle(true);
      }
    },
    draw() {
      const before = sim.poses;
      sim.poses = new Map(motion.poses(sim.now).map((p) => [p.key, p]));
      for (const [key, pose] of sim.poses) {
        const was = before.get(key);
        if (was) sim.furthest = Math.max(sim.furthest, Math.hypot(pose.gx - was.gx, pose.gy - was.gy));
      }
    },
    frame(ms = FRAME_MS) {
      sim.now += ms;
      sim.settle(false);
      sim.draw();
    },
    /** Run frames until `done` holds, for at most `limitMs`; true when it came to hold. */
    until(done: () => boolean, limitMs = 30 * 60_000, each: () => void = () => {}): boolean {
      for (const end = sim.now + limitMs; sim.now < end; ) {
        if (done()) return true;
        sim.frame();
        each();
      }
      return done();
    },
    roster(next: PlacedAgent[]) {
      sim.agents = next;
      sim.settle(true);
    },
    become(key: string, activity: AgentActivity) {
      sim.roster(sim.agents.map((a) => (a.key === key ? agent(a.key, activity, a.home) : a)));
    },
    state: (key: string) => waiting.snapshot().find((s) => s.key === key),
    out: () => waiting.snapshot().filter((s) => s.round).length,
    walking: (key: string) => motion.route(key)?.settled === false,
    tile: (key: string) => motion.route(key)!.tiles[0],
  };
  sim.settle(true);
  sim.draw();
  return sim;
}

describe("share of frames with a walker", () => {
  it("prints it", () => {
    const rows: string[] = [];
    for (const count of [1, 4, 9, 15, 20]) {
      const shares: number[] = [];
      const worst: number[] = [];
      for (const seed of [1, 2, 3, 4, 5]) {
        // 20 agents in the room, `count` of them waiting and the others working; frames of 1/60 s for an hour.
        const sim = scene(seed, everyone(20, (i) => (i < count ? "waiting" : "working")));
        const walking: number[] = [];
        for (let i = 0; i < 60 * 60 * 60; i++) {
          sim.frame(1000 / 60);
          walking.push(sim.motion.walking ? 1 : 0);
        }
        shares.push(walking.reduce((a, b) => a + b, 0) / walking.length);
        const win = 120 * 60;
        let sum = walking.slice(0, win).reduce((a, b) => a + b, 0);
        let max = sum;
        for (let i = win; i < walking.length; i++) {
          sum += walking[i] - walking[i - win];
          if (sum > max) max = sum;
        }
        worst.push(max / win);
      }
      const pct = (list: number[]) => `${Math.round(Math.min(...list) * 100)}-${Math.round(Math.max(...list) * 100)}%`;
      rows.push(`${count} waiting: frames with a walker ${pct(shares)}, worst 2-minute window ${pct(worst)}`);
    }
    console.log(rows.join("\n"));
    expect(rows).toHaveLength(5);
  }, 600_000);
});
