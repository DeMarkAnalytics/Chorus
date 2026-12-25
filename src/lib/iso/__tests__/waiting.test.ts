import { describe, expect, it } from "vitest";
import type { AgentActivity } from "@/lib/agent-activity";
import { buildLayout, navGridFromLayout, roomCapacity, slotsInUse, zoneAt, type IsoLayout } from "@/lib/iso/layout";
import { IsoMotion, TILES_PER_SECOND, type AgentPose, type MotionTarget } from "@/lib/iso/motion";
import { createNavGrid, findPath, tileKey, type NavGrid } from "@/lib/iso/path";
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

// A seat's id is its slot key; these read the zone and index back from it.
const seatIndex = (place: string) => Number(place.split(":")[1]);
// A waiting agent that sits in, or walks to, the library seat that is another agent's own, while that agent sits.
const inAnothersSeat = (sim: ReturnType<typeof scene>, phase: "seated" | "walking") =>
  sim.waiting.snapshot().find((s) => s.phase === phase && isLibrary(s.place) && seatIndex(s.place) < 20 && `a${seatIndex(s.place)}` !== s.key && sim.state(`a${seatIndex(s.place)}`)?.phase === "seated");
const isLibrary = (place: string) => place.startsWith("library:");
const isSpot = (place: string) => place.startsWith("spot:");
// The stools whose tiles are the only ways into the waiting area: waiting agents take them last (FR-12).
const ENTRANCES = new Set(["waiting:0", "waiting:2"]);
// A walker passes through a settled agent when it comes this near to where the agent sits or stands, in tiles.
const THROUGH = 0.25;

/** Counts, frame by frame, the times a walker passes through a settled agent. Call `frame` after each frame. */
function passes(sim: ReturnType<typeof scene>) {
  let before = sim.poses;
  let inside = new Set<string>();
  const counter = {
    count: 0,
    frame() {
      const now = new Set<string>();
      for (const walker of sim.poses.values()) {
        const was = before.get(walker.key);
        if (!walker.walking || !was) continue;
        // The nearest point to the other agent on the stretch walked in this frame.
        const dx = walker.gx - was.gx;
        const dy = walker.gy - was.gy;
        for (const other of sim.poses.values()) {
          if (other.walking || other.key === walker.key) continue;
          const f = dx === 0 && dy === 0 ? 0 : Math.max(0, Math.min(1, ((other.gx - was.gx) * dx + (other.gy - was.gy) * dy) / (dx * dx + dy * dy)));
          if (Math.hypot(other.gx - (was.gx + dx * f), other.gy - (was.gy + dy * f)) >= THROUGH) continue;
          const pair = `${walker.key}>${other.key}`;
          now.add(pair);
          if (!inside.has(pair)) counter.count++;
        }
      }
      inside = now;
      before = sim.poses;
    },
  };
  return counter;
}

describe("waiting agents: a long run", () => {
  // Twenty agents for an hour: fifteen wait, five read in the library.
  const sim = scene(7, everyone(20, (i) => (i % 4 === 3 ? "researching" : "waiting")));
  const readers = new Set(sim.agents.filter((a) => a.zone === "library").map((a) => a.home));
  const wandering: boolean[] = [];
  const used = new Set<string>();
  let most = 0;
  let shared = "";
  let taken = "";
  let rounds = 0;
  let last = 0;
  let entrance = "";
  const through = passes(sim);
  for (let i = 0; i < 36_000; i++) {
    sim.frame();
    through.frame();
    const snap = sim.waiting.snapshot();
    entrance ||= snap.find((s) => ENTRANCES.has(s.place))?.place ?? "";
    const out = snap.filter((s) => s.round).length;
    if (out > last) rounds += out - last;
    last = out;
    most = Math.max(most, out);
    wandering.push(out > 0);
    const places = snap.map((s) => s.place);
    if (new Set(places).size !== places.length) shared ||= `frame ${i}: ${places.join(" ")}`;
    for (const s of snap) {
      used.add(s.place);
      if (isLibrary(s.place) && readers.has(seatIndex(s.place))) taken ||= `frame ${i}: ${s.key} in ${s.place}`;
    }
    // Settled agents, waiting or not, never stand or sit on one tile.
    const tiles = sim.agents.filter((a) => !sim.walking(a.key)).map((a) => tileKey(sim.tile(a.key).tx, sim.tile(a.key).ty));
    if (new Set(tiles).size !== tiles.length) shared ||= `frame ${i}: two agents settled on one tile`;
  }

  it("never has two agents hold or settle on the same seat or spot (FR-8)", () => {
    expect(shared).toBe("");
  });

  it("never gives a waiting agent a seat a researcher has (FR-7)", () => {
    expect(taken).toBe("");
  });

  it("has at most three out wandering at once, and uses all three (NFR-1)", () => {
    expect(most).toBe(WAITING.maxOut);
  });

  it("has ten seconds in every two minutes in which nobody wanders (NFR-1)", () => {
    const window = 120_000 / FRAME_MS;
    const quiet = WAITING.quietMs / FRAME_MS;
    // The longest still stretch that ends at each frame, then every window of two minutes must hold a whole one.
    const still = wandering.map(() => 0);
    wandering.forEach((moving, i) => (still[i] = moving ? 0 : (still[i - 1] ?? 0) + 1));
    let worst = Infinity;
    for (let start = 0; start + window <= wandering.length; start += 10) {
      let best = 0;
      for (let i = start + quiet - 1; i < start + window; i++) best = Math.max(best, Math.min(still[i], i - start + 1));
      worst = Math.min(worst, best);
    }
    expect(worst).toBeGreaterThanOrEqual(quiet);
  });

  it("keeps them moving: many rounds, on stools and library seats, to spots in the waiting area, the library and the corridors (FR-6)", () => {
    expect(rounds).toBeGreaterThan(60);
    const { zones } = sim.layout;
    const all = Object.values(zones);
    const inZone = (id: string, tx: number, ty: number) => zoneAt(all, tx, ty)?.id === id;
    const spots = [...used].filter(isSpot).map((p) => p.split(":").slice(1).map(Number));
    expect(spots.some(([tx, ty]) => inZone("waiting", tx, ty))).toBe(true);
    expect(spots.some(([tx, ty]) => inZone("library", tx, ty))).toBe(true);
    expect(spots.some(([tx, ty]) => !inZone("waiting", tx, ty) && !inZone("library", tx, ty))).toBe(true);
    // Nobody stands at the desks, the whiteboards or the arcade, or on a tile with a seat.
    const seatTiles = new Set(Object.values(zones).flatMap((z) => z.slots.filter((s) => s.seated).map((s) => tileKey(s.tx, s.ty))));
    for (const [tx, ty] of spots) {
      expect(sim.layout.walkable.has(tileKey(tx, ty))).toBe(true);
      expect(seatTiles.has(tileKey(tx, ty))).toBe(false);
      for (const id of ["workstation", "whiteboard", "arcade"]) expect(inZone(id, tx, ty), `${tx},${ty} in ${id}`).toBe(false);
    }
    expect([...used].some((p) => p.startsWith("waiting:"))).toBe(true);
    expect([...used].some(isLibrary)).toBe(true);
  });

  it("walks every step: nobody jumps", () => {
    expect(sim.furthest).toBeLessThanOrEqual(STEP);
  });

  it("leaves the stools in the entrances to the waiting area free, and walks through no settled agent (FR-12)", () => {
    expect(entrance).toBe("");
    // Before FR-12 this hour had several hundred. Other seeds leave about one in four hours at this frame time: see
    // the test of the nine waiting agents below.
    expect(through.count).toBe(0);
  });

  it("makes the same choices again from the same seed, and others from another", () => {
    const run = (seed: number) => {
      const again = scene(seed, everyone(20, (i) => (i % 4 === 3 ? "researching" : "waiting")));
      for (let i = 0; i < 3_000; i++) again.frame();
      return JSON.stringify(again.waiting.snapshot());
    };
    expect(run(7)).toBe(run(7));
    expect(run(7)).not.toBe(run(8));
  });
});

describe("waiting agents: sitting down", () => {
  it("seats each on its own stool at first, and the two whose stool is in an entrance in the library, with the seated waiting clip", () => {
    const sim = scene(1, everyone(20));
    for (const a of sim.agents) {
      const stool = sim.layout.zones.waiting.slots[a.home];
      if (ENTRANCES.has(stool.key)) {
        // Every other stool is somebody's own, and nobody is given another agent's.
        expect(sim.state(a.key)).toMatchObject({ round: false });
        expect(isLibrary(sim.state(a.key)!.place), a.key).toBe(true);
        expect(sim.targets.get(a.key)).toMatchObject({ clip: "sit-wait" });
      } else {
        expect(sim.state(a.key)).toMatchObject({ place: stool.key, round: false });
        expect(sim.targets.get(a.key)).toMatchObject({ tx: stool.tx, ty: stool.ty, facing: stool.facing, clip: "sit-wait" });
      }
      expect(sim.walking(a.key)).toBe(false);
    }
    sim.frame();
    expect(sim.waiting.snapshot().every((s) => s.phase === "seated")).toBe(true);
  });

  it("sits for 20 to 60 seconds before the first one gets up", () => {
    const sim = scene(2, everyone(20));
    expect(sim.until(() => sim.out() > 0, 61_000)).toBe(true);
    expect(sim.now).toBeGreaterThanOrEqual(WAITING.sitMs[0]);
    expect(sim.now).toBeLessThanOrEqual(WAITING.sitMs[1] + FRAME_MS);
  });

  it("visits one to three spots with a pause of 3 to 8 seconds at each, then sits again", () => {
    const sim = scene(3, everyone(8));
    const visits: number[] = [];
    for (let round = 0; round < 12; round++) {
      // The next agent to get up, from the frame it does.
      let seatedBefore = new Set<string>();
      let key = "";
      expect(
        sim.until(() => {
          const snap = sim.waiting.snapshot();
          key = snap.find((s) => s.round && seatedBefore.has(s.key))?.key ?? "";
          seatedBefore = new Set(snap.filter((s) => !s.round).map((s) => s.key));
          return key !== "";
        }),
      ).toBe(true);
      let spots = 0;
      let pausedAt = -1;
      let was = "";
      sim.until(
        () => sim.state(key)?.round === false,
        120_000,
        () => {
          const s = sim.state(key)!;
          if (s.phase === "paused" && was !== "paused") {
            spots++;
            pausedAt = sim.now;
            expect(isSpot(s.place)).toBe(true);
          }
          if (s.phase !== "paused" && was === "paused") {
            expect(sim.now - pausedAt).toBeGreaterThanOrEqual(WAITING.pauseMs[0]);
            expect(sim.now - pausedAt).toBeLessThanOrEqual(WAITING.pauseMs[1] + 2 * FRAME_MS);
          }
          was = s.phase;
        },
      );
      expect(sim.state(key)).toMatchObject({ phase: "seated", round: false });
      expect(isSpot(sim.state(key)!.place)).toBe(false);
      expect(sim.targets.get(key)!.clip).toBe("sit-wait");
      visits.push(spots);
    }
    expect(Math.min(...visits)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...visits)).toBeLessThanOrEqual(WAITING.spots[1]);
    expect(new Set(visits).size).toBeGreaterThan(1);
  });

  it("stands at a spot with the standing clip, in the middle of the tile", () => {
    const sim = scene(4, everyone(8));
    expect(sim.until(() => sim.waiting.snapshot().some((s) => s.phase === "paused"))).toBe(true);
    const paused = sim.waiting.snapshot().find((s) => s.phase === "paused")!;
    const target = sim.targets.get(paused.key)!;
    expect(target.clip).toBeUndefined();
    expect([target.dx, target.dy, target.dz, target.sit, target.under]).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(sim.poses.get(paused.key)).toMatchObject({ walking: false, gx: target.tx + 0.5, gy: target.ty + 0.5 });
  });

  it("does not start two rounds in the same moment", () => {
    const sim = scene(5, everyone(20));
    let last = 0;
    let lastStart = -Infinity;
    for (let i = 0; i < 12_000; i++) {
      sim.frame();
      const out = sim.out();
      if (out > last) {
        expect(out - last).toBe(1);
        expect(sim.now - lastStart).toBeGreaterThanOrEqual(WAITING.startGapMs[0]);
        lastStart = sim.now;
      }
      last = out;
    }
  });
});

describe("waiting agents: other agents and status changes", () => {
  it("walks five agents that start to wait together to their seats at once, also while three others wander", () => {
    const sim = scene(11, everyone(20, (i) => (i < 5 ? "working" : "waiting")));
    expect(sim.until(() => sim.out() === WAITING.maxOut)).toBe(true);
    sim.roster(sim.agents.map((a) => (a.home < 5 ? agent(a.key, "waiting", a.home) : a)));
    sim.frame();
    for (let i = 0; i < 5; i++) {
      expect(sim.walking(`a${i}`), `a${i}`).toBe(true);
      expect(sim.state(`a${i}`)).toMatchObject({ phase: "walking", round: false });
    }
    // Each heads for a seat of its own, and none of them counts as wandering.
    const seats = [0, 1, 2, 3, 4].map((i) => sim.state(`a${i}`)!.place);
    expect(new Set(seats).size).toBe(5);
    expect(sim.out()).toBe(WAITING.maxOut);
    expect(sim.until(() => [0, 1, 2, 3, 4].every((i) => sim.state(`a${i}`)!.phase === "seated"), 60_000)).toBe(true);
    expect(sim.furthest).toBeLessThanOrEqual(STEP);
  });

  it("takes its own stool when that is free, and a free seat nearby when it is not", () => {
    const sim = scene(12, [agent("w", "working", 3), agent("x", "waiting", 4)]);
    // Put x on w's stool: run until it sits there after a round.
    const stool = sim.layout.zones.waiting.slots[3];
    expect(sim.until(() => sim.state("x")?.place === stool.key && sim.state("x")?.phase === "seated", 60 * 60_000)).toBe(true);
    sim.become("w", "waiting");
    expect(sim.state("w")!.place).not.toBe(stool.key);
    expect(isSpot(sim.state("w")!.place)).toBe(false);
    expect(sim.walking("w")).toBe(true);
    // With its stool free, an agent that starts to wait walks to it.
    const free = scene(12, [agent("w", "working", 3), agent("x", "waiting", 4)]);
    free.become("w", "waiting");
    expect(free.state("w")!.place).toBe(stool.key);
    expect(free.walking("w")).toBe(true);
  });

  for (const withThreeOut of [false, true]) {
    it(`gets a waiting agent up at once when a researcher is given its seat${withThreeOut ? ", also while three others wander" : ""}`, () => {
      const sim = scene(withThreeOut ? 21 : 20, everyone(20));
      const sitter = () => inAnothersSeat(sim, "seated");
      expect(sim.until(() => sitter() !== undefined && (!withThreeOut || sim.out() === WAITING.maxOut), 4 * 60 * 60_000)).toBe(true);
      const { key, place } = sitter()!;
      const seat = sim.layout.zones.library.slots[seatIndex(place)];
      const reader = `a${seat.index}`;
      const out = sim.out();
      sim.become(reader, "researching");
      // In the same update: the seat is the researcher's, and the waiting agent is on its way to another.
      expect(sim.state(key)!.place).not.toBe(place);
      expect(sim.state(key)).toMatchObject({ phase: "walking", round: false });
      expect(isSpot(sim.state(key)!.place)).toBe(false);
      expect(sim.targets.get(reader)).toMatchObject({ tx: seat.tx, ty: seat.ty });
      expect(sim.targets.get(reader)!.clip).toBeUndefined();
      sim.frame();
      expect(sim.walking(key)).toBe(true);
      expect(sim.walking(reader)).toBe(true);
      expect(sim.out()).toBe(out);
      expect(sim.until(() => !sim.walking(key) && !sim.walking(reader), 60_000)).toBe(true);
      expect(sim.tile(reader)).toEqual({ tx: seat.tx, ty: seat.ty });
      expect(sim.tile(key)).not.toEqual({ tx: seat.tx, ty: seat.ty });
      expect(sim.state(key)!.phase).toBe("seated");
      expect(sim.furthest).toBeLessThanOrEqual(STEP);
    });
  }

  it("redirects a waiting agent that is on its way to a seat a researcher is then given", () => {
    const sim = scene(22, everyone(20));
    const heading = () => inAnothersSeat(sim, "walking");
    expect(sim.until(() => heading() !== undefined, 4 * 60 * 60_000)).toBe(true);
    const { key, place } = heading()!;
    sim.become(`a${seatIndex(place)}`, "researching");
    expect(sim.state(key)!.place).not.toBe(place);
    expect(sim.state(key)).toMatchObject({ phase: "walking", round: true });
    expect(sim.until(() => sim.state(key)!.phase === "seated", 60_000)).toBe(true);
    expect(sim.furthest).toBeLessThanOrEqual(STEP);
  });

  for (const phase of ["seated", "to a spot", "paused", "back to a seat"] as const) {
    it(`sends an agent that stops waiting straight to its new place, and frees what it held: ${phase}`, () => {
      const sim = scene(30, everyone(12));
      const inPhase = () =>
        sim.waiting.snapshot().find((s) => {
          if (phase === "seated") return s.phase === "seated" && sim.now > 30_000;
          if (phase === "paused") return s.phase === "paused";
          return s.phase === "walking" && s.round && isSpot(s.place) === (phase === "to a spot");
        });
      expect(sim.until(() => inPhase() !== undefined)).toBe(true);
      const { key, place } = inPhase()!;
      const from = sim.poses.get(key)!;
      sim.become(key, "working");
      expect(sim.state(key)).toBeUndefined();
      expect(sim.waiting.snapshot().some((s) => s.place === place)).toBe(false);
      const desk = sim.layout.zones.workstation.slots[sim.agents.find((a) => a.key === key)!.home];
      expect(sim.targets.get(key)).toMatchObject({ tx: desk.tx, ty: desk.ty });
      sim.frame();
      // It starts from where it was.
      const next = sim.poses.get(key)!;
      expect(Math.hypot(next.gx - from.gx, next.gy - from.gy)).toBeLessThanOrEqual(2 * STEP);
      expect(sim.until(() => !sim.walking(key), 60_000)).toBe(true);
      expect(sim.tile(key)).toEqual({ tx: desk.tx, ty: desk.ty });
      expect(sim.furthest).toBeLessThanOrEqual(STEP);
      // The seat or spot it held can be taken again.
      expect(sim.until(() => sim.waiting.snapshot().some((s) => s.place === place), 6 * 60 * 60_000)).toBe(true);
    });
  }

  it("forgets an agent that goes offline in the middle of a round, and seats one that comes online", () => {
    const sim = scene(31, everyone(12));
    expect(sim.until(() => sim.out() > 0)).toBe(true);
    const gone = sim.waiting.snapshot().find((s) => s.round)!;
    const out = sim.out();
    sim.roster([...sim.agents.filter((a) => a.key !== gone.key), agent("new", "waiting", 12)]);
    expect(sim.state(gone.key)).toBeUndefined();
    expect(sim.out()).toBe(out - 1);
    expect(sim.waiting.snapshot().some((s) => s.place === gone.place)).toBe(false);
    expect(sim.motion.route(gone.key)).toBeUndefined();
    // The newcomer appears on its own stool; it does not walk in.
    const stool = sim.layout.zones.waiting.slots[12];
    expect(sim.state("new")).toMatchObject({ place: stool.key });
    expect(sim.walking("new")).toBe(false);
    expect(sim.tile("new")).toEqual({ tx: stool.tx, ty: stool.ty });
    sim.frame();
    expect(sim.state("new")!.phase).toBe("seated");
  });
});

describe("waiting agents: no walking through others (FR-12)", () => {
  it("has two stools whose tiles are the only ways into the waiting area, in a small, a medium and a large room", () => {
    for (const count of [4, 20, 60]) {
      const layout = buildLayout(count);
      const stools = layout.zones.waiting.slots;
      const without = (closed: string[]) => {
        const shut = new Set(stools.filter((s) => closed.includes(s.key)).map((s) => tileKey(s.tx, s.ty)));
        return createNavGrid(new Set([...layout.walkable].filter((key) => !shut.has(key))), layout.walls);
      };
      const from = layout.zones.workstation.slots[0];
      const inner = stools.filter((s) => !ENTRANCES.has(s.key));
      expect(inner.length).toBeGreaterThan(0);
      for (const stool of inner) {
        expect(findPath(without([...ENTRANCES]), from, stool), `${count}: ${stool.key}`).toBeNull();
        for (const one of ENTRANCES) expect(findPath(without([one]), from, stool), `${count}: ${stool.key} without ${one}`).not.toBeNull();
      }
    }
  });

  it("seats nobody on those two while another seat is free, in each of those rooms", () => {
    for (const count of [4, 20, 60]) {
      const sim = scene(3, everyone(count));
      expect(sim.waiting.snapshot()).toHaveLength(count);
      expect(sim.waiting.snapshot().filter((s) => ENTRANCES.has(s.place))).toEqual([]);
      // Also after ten minutes of rounds.
      for (let i = 0; i < 6_000; i++) {
        sim.frame();
        expect(sim.waiting.snapshot().some((s) => ENTRANCES.has(s.place)), `${count} agents, frame ${i}`).toBe(false);
      }
    }
  });

  it("holds no stool back where the waiting area can be walked into from every side", () => {
    // The same room without its walls: the two stools are no longer the only ways in.
    const layout = buildLayout(0, 10);
    const open = createNavGrid(new Set(layout.walkable), []);
    const waiting = new Waiting(seeded(5));
    const roster = everyone(5);
    waiting.update({ now: 0, running: true, reducedMotion: false, layout, keep: layout, nav: open, waiting: roster, readers: new Set(), route: () => undefined });
    expect(waiting.snapshot().map((s) => s.place)).toEqual(roster.map((a) => `waiting:${a.home}`));
    // With the walls, the agents of stools 0 and 2 sit elsewhere.
    const walled = new Waiting(seeded(5));
    walled.update({ now: 0, running: true, reducedMotion: false, layout, keep: layout, nav: navGridFromLayout(layout), waiting: roster, readers: new Set(), route: () => undefined });
    expect(walled.snapshot().filter((s) => s.place === `waiting:${s.key.slice(1)}`).map((s) => s.key)).toEqual(["a1", "a3", "a4"]);
  });

  it("sends an agent that starts to wait to another seat when its own stool is in an entrance", () => {
    const sim = scene(13, [agent("w", "working", 0), agent("x", "waiting", 5)]);
    sim.become("w", "waiting");
    expect(sim.state("w")!.phase).toBe("walking");
    expect(isSpot(sim.state("w")!.place)).toBe(false);
    expect(ENTRANCES.has(sim.state("w")!.place)).toBe(false);
  });

  it("walks through no settled agent in an hour with nine waiting agents and eleven at their desks", () => {
    const sim = scene(7, everyone(20, (i) => (i < 9 ? "waiting" : "working")));
    const through = passes(sim);
    let entrance = "";
    let rounds = 0;
    let last = 0;
    for (let i = 0; i < 36_000; i++) {
      sim.frame();
      through.frame();
      const snap = sim.waiting.snapshot();
      entrance ||= snap.find((s) => ENTRANCES.has(s.place))?.place ?? "";
      const out = snap.filter((s) => s.round).length;
      if (out > last) rounds += out - last;
      last = out;
    }
    expect(entrance).toBe("");
    expect(rounds).toBeGreaterThan(60);
    // Before FR-12 this hour had over two hundred. With other seeds a walk still crosses a settled agent about once
    // in four hours, more often with shorter frames: where the room has no way around it (agents standing in both
    // ways out of the waiting area), or where the agent took the tile the walker was already stepping onto.
    expect(through.count).toBe(0);
    expect(sim.furthest).toBeLessThanOrEqual(STEP);
  });

  it("counts a walk through a settled agent when there is one", () => {
    // The counter itself: one agent walks the length of a corridor one tile wide, past one that stands in the middle.
    const sim = scene(1, []);
    const open = new Set<number>();
    for (let tx = 0; tx < 9; tx++) open.add(tileKey(tx, 0));
    const corridor = createNavGrid(open, []);
    const place = (key: string, tx: number): MotionTarget => ({ key, tx, ty: 0, facing: "se" });
    const through = passes(sim);
    const step = (targets?: MotionTarget[]) => {
      sim.now += FRAME_MS;
      if (targets) sim.motion.update(targets, corridor, sim.now, false);
      sim.draw();
      through.frame();
    };
    step([place("a", 0), place("b", 4)]);
    step([place("a", 8), place("b", 4)]);
    for (let i = 0; i < 60; i++) step();
    expect(sim.walking("a")).toBe(false);
    expect(through.count).toBe(1);
  });
});

describe("waiting agents: a room that shrinks", () => {
  it("keeps the room until an agent in the part that goes away has walked out of it, without a jump", () => {
    const sim = scene(40, everyone(20));
    expect(sim.held).toBe(22);
    const small = roomCapacity(10, 10);
    expect(small).toBe(11);
    // One of the ten that stay, sitting on a seat the smaller room does not have, where that room has no floor.
    const keep = buildLayout(0, small);
    const off = ({ tx, ty }: { tx: number; ty: number }) => !keep.walkable.has(tileKey(tx, ty));
    const far = () =>
      sim.waiting.snapshot().find((s) => Number(s.key.slice(1)) < 10 && s.phase === "seated" && !isSpot(s.place) && seatIndex(s.place) >= small && off(sim.tile(s.key)));
    expect(sim.until(() => far() !== undefined, 4 * 60 * 60_000)).toBe(true);
    const { key, place } = far()!;

    sim.roster(sim.agents.filter((a) => a.home < 10));
    // The room is still the large one, and the agent has left its seat for one the small room has.
    expect(sim.held).toBe(22);
    expect(sim.state(key)!.place).not.toBe(place);
    expect(sim.state(key)!.phase).toBe("walking");
    expect(isSpot(sim.state(key)!.place)).toBe(false);
    expect(seatIndex(sim.state(key)!.place)).toBeLessThan(small);
    sim.frame();
    expect(sim.walking(key)).toBe(true);
    expect(sim.held).toBe(22);

    // Until it shrinks, somebody is on or bound across a tile the small room lacks. The room shrinks in the first
    // frame that starts with nobody there.
    const outside = () => sim.agents.some((a) => sim.motion.route(a.key)!.tiles.some((t) => !keep.walkable.has(tileKey(t.tx, t.ty))));
    let frames = 0;
    let wasOutside = outside();
    expect(wasOutside).toBe(true);
    expect(
      sim.until(
        () => sim.held === small,
        120_000,
        () => {
          frames++;
          expect(sim.held === small, `frame ${frames}`).toBe(!wasOutside);
          wasOutside = outside();
        },
      ),
    ).toBe(true);
    expect(frames).toBeGreaterThan(5);
    expect(sim.layout.capacity).toBe(small);
    for (const a of sim.agents) {
      for (const t of sim.motion.route(a.key)!.tiles) expect(sim.layout.walkable.has(tileKey(t.tx, t.ty)), a.key).toBe(true);
    }
    // It may still be walking when the room shrinks: it goes on to its seat in the small room.
    expect(sim.until(() => sim.state(key)!.phase === "seated", 60_000)).toBe(true);
    expect(seatIndex(sim.state(key)!.place)).toBeLessThan(small);
    expect(sim.furthest).toBeLessThanOrEqual(STEP);

    // From then on every seat and spot is one the small room has.
    for (let i = 0; i < 6_000; i++) {
      sim.frame();
      expect(sim.waiting.within(sim.layout)).toBe(true);
      expect(sim.held).toBe(small);
    }
    expect(sim.furthest).toBeLessThanOrEqual(STEP);
  });

  it("shrinks at once when nobody is in the part that goes away", () => {
    const sim = scene(41, everyone(20, () => "working"));
    sim.roster(sim.agents.filter((a) => a.home < 10));
    expect(sim.held).toBe(11);
    expect(sim.layout.capacity).toBe(11);
  });

  it("grows at once, and offers the new seats", () => {
    const sim = scene(42, everyone(4));
    expect(sim.held).toBe(5);
    sim.roster(everyone(20));
    expect(sim.held).toBe(22);
    expect(sim.state("a19")!.place).toBe("waiting:19");
  });

  it("gets a wandering agent off a spot where the bigger room has a seat", () => {
    const big = buildLayout(0, 22);
    const seatAt = new Set(Object.values(big.zones).flatMap((z) => z.slots.filter((s) => s.seated).map((s) => `spot:${s.tx}:${s.ty}`)));
    const sim = scene(3, everyone(4));
    // One of the four sets off for a spot that is a seat's tile in the room for 20.
    const onSeatTile = () => sim.waiting.snapshot().find((s) => seatAt.has(s.place));
    expect(sim.until(() => onSeatTile() !== undefined, 60 * 60_000)).toBe(true);
    const { key, place } = onSeatTile()!;
    sim.roster(everyone(20, (i) => (i < 4 ? "waiting" : "researching")));
    expect(sim.held).toBe(22);
    expect(sim.state(key)!.place).not.toBe(place);
    expect(isSpot(sim.state(key)!.place)).toBe(false);
    expect(sim.until(() => sim.state(key)!.phase === "seated")).toBe(true);
    // From then on nobody picks such a spot either.
    for (let i = 0; i < 20 * 60 * 10; i++) {
      sim.frame();
      expect(onSeatTile()).toBeUndefined();
    }
  });
});

describe("waiting agents: reduced motion and pauses", () => {
  it("sits every waiting agent on its own stool and lets nobody wander with reduced motion (FR-11)", () => {
    const sim = scene(50, everyone(12));
    expect(sim.until(() => sim.out() === 2)).toBe(true);
    sim.reducedMotion = true;
    sim.settle(true);
    sim.draw();
    const own = () => {
      for (const a of sim.agents) {
        const stool = sim.layout.zones.waiting.slots[a.home];
        expect(sim.targets.get(a.key)).toMatchObject({ tx: stool.tx, ty: stool.ty, clip: "sit-wait" });
        expect(sim.walking(a.key)).toBe(false);
        expect(sim.tile(a.key)).toEqual({ tx: stool.tx, ty: stool.ty });
      }
    };
    own();
    for (let i = 0; i < 6_000; i++) sim.frame();
    own();
    expect(sim.waiting.snapshot()).toEqual([]);
    // Motion comes back: they start from their stools, with a full sit ahead of them. Only the two on the stools in
    // the entrances walk, to another seat.
    sim.reducedMotion = false;
    const back = sim.now;
    sim.frame();
    expect(sim.agents.filter((a) => sim.walking(a.key)).map((a) => a.key)).toEqual(["a0", "a2"]);
    for (const key of ["a0", "a2"]) expect(sim.state(key)).toMatchObject({ phase: "walking", round: false });
    expect(sim.waiting.snapshot().some((s) => ENTRANCES.has(s.place))).toBe(false);
    expect(sim.until(() => sim.out() > 0, 61_000)).toBe(true);
    expect(sim.now - back).toBeGreaterThanOrEqual(WAITING.sitMs[0]);
  });

  it("stops the timers while the scene cannot be seen, and goes on as if no time had passed", () => {
    const plain = scene(60, everyone(12));
    const paused = scene(60, everyone(12));
    // To a moment when rounds are under way and nobody walks, with every arrival taken in.
    const quiet = (sim: typeof plain) =>
      sim.now > 90_000 && sim.agents.every((a) => !sim.walking(a.key)) && sim.waiting.snapshot().every((s) => s.phase !== "walking");
    expect(plain.until(() => quiet(plain))).toBe(true);
    expect(paused.until(() => quiet(paused))).toBe(true);
    expect(paused.now).toBe(plain.now);
    const before = JSON.stringify(paused.waiting.snapshot());

    // Ten minutes collapsed or hidden: nothing changes.
    paused.running = false;
    for (let i = 0; i < 6_000; i++) paused.frame();
    expect(JSON.stringify(paused.waiting.snapshot())).toBe(before);
    expect(paused.agents.some((a) => paused.walking(a.key))).toBe(false);
    paused.running = true;

    // Afterwards both scenes make the same moves at the same pace: no burst to catch up.
    for (let i = 0; i < 3_000; i++) {
      plain.frame();
      paused.frame();
      expect(JSON.stringify(paused.waiting.snapshot()), `frame ${i}`).toBe(JSON.stringify(plain.waiting.snapshot()));
    }
    // And they did move in that time.
    expect(JSON.stringify(plain.waiting.snapshot())).not.toBe(before);
  });

  it("lets a walk under way finish while paused, and holds the agent where it arrives", () => {
    const sim = scene(61, everyone(12));
    expect(sim.until(() => sim.waiting.snapshot().some((s) => s.phase === "walking" && isSpot(s.place)))).toBe(true);
    const { key } = sim.waiting.snapshot().find((s) => s.phase === "walking" && isSpot(s.place))!;
    sim.running = false;
    for (let i = 0; i < 3_000; i++) sim.frame();
    expect(sim.state(key)!.phase).toBe("paused");
    expect(sim.walking(key)).toBe(false);
    sim.running = true;
    const back = sim.now;
    expect(sim.until(() => sim.state(key)!.phase !== "paused", 20_000)).toBe(true);
    expect(sim.now - back).toBeGreaterThanOrEqual(WAITING.pauseMs[0]);
  });

  it("starts no round while paused, also when one that was out sits down in that time", () => {
    const sim = scene(63, everyone(20));
    // Three are out, and one of them is on its way back to a seat.
    const back = () => sim.waiting.snapshot().find((s) => s.round && s.phase === "walking" && !isSpot(s.place));
    let times = 0;
    while (times < 8 && sim.until(() => sim.out() === WAITING.maxOut && back() !== undefined)) {
      const { key } = back()!;
      const seated = sim.waiting.snapshot().filter((s) => s.phase === "seated");
      sim.running = false;
      for (let i = 0; i < 300; i++) sim.frame();
      // It sat down, which left room for one more to get up; nobody did.
      expect(sim.state(key)!.phase).toBe("seated");
      for (const was of seated) expect(sim.state(was.key), `time ${times}`).toEqual(was);
      sim.running = true;
      times++;
    }
    expect(times).toBe(8);
  });

  // The frames until the first agent gets up, after 50 ordinary frames and one frame of `ms`.
  const framesToFirstRound = (seed: number, ms: number) => {
    const sim = scene(seed, everyone(20));
    for (let i = 0; i < 50; i++) sim.frame();
    sim.frame(ms);
    expect(sim.out()).toBe(0);
    let frames = 0;
    expect(sim.until(() => sim.out() > 0, 61_000, () => frames++)).toBe(true);
    return frames;
  };

  it("counts a frame that comes late as one second at most", () => {
    // A tab that was in the background for an hour without telling anyone: the same as a frame of one second.
    expect(WAITING.maxStepMs).toBe(1_000);
    expect(framesToFirstRound(62, 60 * 60_000)).toBe(framesToFirstRound(62, WAITING.maxStepMs));
    expect(framesToFirstRound(62, WAITING.maxStepMs)).toBeLessThan(framesToFirstRound(62, FRAME_MS));
  });

  it("does not move the clock backwards", () => {
    // A frame with an earlier time counts as no time at all.
    expect(framesToFirstRound(63, -5_000)).toBe(framesToFirstRound(63, 0));
  });
});

describe("waiting agents: nowhere to go", () => {
  // The module on its own, with every agent where the module last sent it.
  const layout = buildLayout(0, 10);
  const stools = layout.zones.waiting.slots;
  const run = (waiting: Waiting, nav: NavGrid, roster: PlacedAgent[], readers: number[], now: number) => {
    const input: WaitingInput = { now, running: true, reducedMotion: false, layout, keep: layout, nav, waiting: roster, readers: new Set(readers), route: () => undefined };
    let result = waiting.update(input);
    const arrived = (key: string) => {
      const t = result.targets.get(key);
      return t && { settled: true, tiles: [{ tx: t.tx, ty: t.ty }] };
    };
    result = waiting.update({ ...input, route: arrived });
    return result;
  };

  it("sits on when no spot can be reached from its seat", () => {
    const waiting = new Waiting(seeded(70));
    const roster = everyone(5);
    const walled = createNavGrid(new Set(), []);
    for (let now = 0; now <= 5 * 60_000; now += 100) {
      const { targets } = run(waiting, walled, roster, [], now);
      expect(waiting.snapshot().every((s) => !s.round)).toBe(true);
      for (const a of roster) expect(targets.get(a.key), a.key).toMatchObject({ tx: stools[a.home].tx, ty: stools[a.home].ty });
    }
    // With a way out, the same five do get up in that time.
    const open = new Waiting(seeded(70));
    const nav = navGridFromLayout(layout);
    let out = false;
    for (let now = 0; now <= 5 * 60_000 && !out; now += 100) {
      run(open, nav, roster, [], now);
      out = open.snapshot().some((s) => s.round);
    }
    expect(out).toBe(true);
  });

  it("has no place for an agent while every seat is taken, and seats it when one comes free", () => {
    const waiting = new Waiting(seeded(71));
    const nav = navGridFromLayout(layout);
    // Two more waiting agents than the room has stools, and a researcher in every library seat.
    const roster = everyone(stools.length + 2);
    const readers = layout.zones.library.slots.map((s) => s.index);
    const first = run(waiting, nav, roster, readers, 0);
    const seated = roster.slice(0, stools.length).map((a) => a.key);
    expect([...first.targets.keys()].sort()).toEqual([...seated].sort());
    expect(waiting.snapshot()).toHaveLength(stools.length);
    // With no other seat free, the stools in the entrances are taken too.
    expect(new Set(waiting.snapshot().map((s) => s.place))).toEqual(new Set(stools.map((s) => s.key)));

    const gone = first.targets.get(roster[0].key)!;
    const fewer = roster.slice(1);
    const next = run(waiting, nav, fewer, readers, 100);
    expect(next.targets.get(fewer[stools.length - 1].key)).toMatchObject({ tx: gone.tx, ty: gone.ty, clip: "sit-wait" });
    expect(next.targets.has(fewer[stools.length].key)).toBe(false);
    // A library seat a researcher leaves is a seat too.
    const last = run(waiting, nav, fewer, readers.slice(1), 200);
    const seat = layout.zones.library.slots[0];
    expect(last.targets.get(fewer[stools.length].key)).toMatchObject({ tx: seat.tx, ty: seat.ty, clip: "sit-wait" });
  });

  it("leaves an agent in a seat a researcher is given while no other seat is free, and reports no change for it", () => {
    const waiting = new Waiting(seeded(72));
    const nav = navGridFromLayout(layout);
    // One more waiting agent than stools: one of them sits in the one library seat no researcher has.
    const roster = everyone(stools.length + 1);
    const readers = layout.zones.library.slots.map((s) => s.index);
    run(waiting, nav, roster, readers.slice(1), 0);
    expect(waiting.snapshot()).toHaveLength(roster.length);
    const extra = waiting.snapshot().find((s) => s.place === "library:0")!.key;
    for (const now of [100, 200, 300]) {
      const { targets, changed } = run(waiting, nav, roster, readers, now);
      expect(changed, String(now)).toBe(false);
      expect(waiting.snapshot().find((s) => s.key === extra)).toMatchObject({ place: "library:0" });
      expect(targets.get(extra)).toMatchObject({ clip: "sit-wait" });
    }
  });

  it("stays within its lists and its three spots with a random source that returns 1", () => {
    const waiting = new Waiting(() => 1);
    const nav = navGridFromLayout(layout);
    const roster = everyone(5);
    const visited = new Map<string, Set<string>>();
    let most = 0;
    for (let now = 0; now <= 5 * 60_000; now += 100) {
      run(waiting, nav, roster, [], now);
      for (const s of waiting.snapshot()) {
        if (!s.round) visited.delete(s.key);
        else if (isSpot(s.place)) visited.set(s.key, (visited.get(s.key) ?? new Set()).add(s.place));
        most = Math.max(most, visited.get(s.key)?.size ?? 0);
      }
    }
    expect(most).toBe(WAITING.spots[1]);
  });
});
