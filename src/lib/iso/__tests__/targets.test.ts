import { describe, expect, it } from "vitest";
import { propArtId } from "@/lib/iso/assets";
import { BOARD_PLACES, buildLayout, navGridFromLayout, propDrawable, type IsoLayout } from "@/lib/iso/layout";
import { settledPosition, type MotionTarget } from "@/lib/iso/motion";
import { FACING_VECTOR, PLACES, facesAway, placeFor, settledOffset, type PlaceSpec } from "@/lib/iso/places";
import { sceneTargets, type BoardCrew } from "@/lib/iso/targets";
import type { AgentActivity } from "@/lib/agent-activity";
import { ACTIVITY_ZONE, type PlacedAgent } from "@/lib/pixel-scene-layout";

const agent = (key: string, activity: AgentActivity, home: number): PlacedAgent => ({ key, name: key, activity, zone: ACTIVITY_ZONE[activity], home });
const planner = (key: string, home: number) => agent(key, "planning", home);
const byKey = (targets: readonly MotionTarget[]) => new Map(targets.map((t) => [t.key, t]));
const tile = (t: { tx: number; ty: number }) => `${t.tx},${t.ty}`;

// A scene's whiteboards over several roster updates, as the canvas runs them.
function boards(layout: IsoLayout) {
  let crew: BoardCrew = new Map();
  return (agents: PlacedAgent[]) => {
    const next = sceneTargets(agents, layout, crew);
    crew = next.crew;
    return byKey(next.targets);
  };
}
const writeTiles = (layout: IsoLayout, board: number) => layout.boards[board].write.map(tile);
const isWriting = (layout: IsoLayout, t: MotionTarget) => layout.boards.some((b) => b.write.some((w) => tile(w) === tile(t))) && t.clip === undefined;

describe("places", () => {
  it("has a place for every seat design, the stools, the cabinets and the board, and none for other furniture", () => {
    for (const [kind, art] of [["chair", "chair-a"], ["chair", "chair-b"], ["libseat", "libseat-a"], ["libseat", "libseat-b"], ["wait", "wait-a"], ["wait", "wait-b"], ["arcade", "arcade-c"]]) {
      expect(placeFor(kind, art), art).toBeDefined();
    }
    expect(placeFor("libseat", "libseat-b")).toBe(PLACES["libseat-b"]);
    expect(placeFor("wait", "wait-b")).toBe(PLACES.wait);
    expect(placeFor("desk", "desk-a")).toBeUndefined();
    // Not a property the table inherits.
    expect(placeFor("toString", "constructor")).toBeUndefined();
  });

  it("moves a seated agent back into its seat and down, a standing one forward, by the facing's unit vector", () => {
    for (const facing of Object.keys(FACING_VECTOR) as (keyof typeof FACING_VECTOR)[]) {
      const v = FACING_VECTOR[facing];
      expect(Math.hypot(v.gx, v.gy)).toBeCloseTo(1);
      const seat = settledOffset(PLACES["libseat-b"], facing);
      expect(seat.dx).toBeCloseTo(PLACES["libseat-b"].forward * v.gx);
      expect(seat.dy).toBeCloseTo(PLACES["libseat-b"].forward * v.gy);
      expect(seat.dz).toBe(PLACES["libseat-b"].up);
      expect(seat.hidden).toBe(facesAway(facing));
      // Nothing hides a player from behind.
      expect(settledOffset(PLACES.arcade, facing).hidden).toBe(false);
    }
    // Back is away from the facing: a seat facing the camera ("sw", +gy) moves its occupant to -gy, and the other way round.
    expect(settledOffset(PLACES["libseat-b"], "sw").dy).toBeLessThan(0);
    expect(settledOffset(PLACES["libseat-b"], "ne").dy).toBeGreaterThan(0);
    // A task chair lowers the body onto its seat and leaves the feet on the floor; no other place does.
    expect(settledOffset(PLACES["chair-a"], "sw")).toEqual({ dx: 0, dy: 0, dz: 0, sit: PLACES["chair-a"].sit, hidden: false });
    for (const [id, place] of Object.entries(PLACES)) expect(settledOffset(place, "sw").sit > 0, id).toBe(id.startsWith("chair-"));
    expect(settledOffset(PLACES.arcade, "ne").dy).toBeLessThan(0);
    for (const place of Object.values(PLACES)) expect(Object.is(settledOffset(place, "ne").dx, 0)).toBe(true);
  });

  it("keeps every seated agent's footprint inside its seat's, so the two sort as occupant and seat", () => {
    for (const id of ["chair-a", "chair-b", "libseat-a", "libseat-b"] as const) {
      // Half the 0.4 m agent footprint plus the offset stays within half the seat's one-metre footprint.
      expect(Math.abs(PLACES[id].forward) + 0.2, id).toBeLessThanOrEqual(0.5);
      // In the seat, never in front of it; the armchair's agent sits on the front of the cushion, at the centre.
      expect(PLACES[id].forward, id).toBeLessThanOrEqual(0);
      // And down into it: the whole body, or the body alone with the feet left on the floor.
      const place: PlaceSpec = PLACES[id];
      expect(place.up, id).toBeLessThanOrEqual(0);
      expect(place.up - (place.sit ?? 0), id).toBeLessThan(0);
    }
  });
});

describe("sceneTargets", () => {
  const layout = buildLayout(20);
  const props = new Map(layout.props.map((p) => [p.id, p]));

  it("settles each agent in the place its slot's furniture makes, for every slot of every zone but the whiteboards", () => {
    for (const activity of ["working", "waiting", "researching", "idle"] as const) {
      const zone = layout.zones[ACTIVITY_ZONE[activity]];
      for (const slot of zone.slots) {
        const [t] = sceneTargets([agent("a", activity, slot.index)], layout).targets;
        const prop = props.get(slot.prop!)!;
        const place = placeFor(prop.kind, propArtId(prop))!;
        const want = settledOffset(place, slot.facing);
        expect(t, slot.key).toMatchObject({ key: "a", tx: slot.tx, ty: slot.ty, facing: slot.facing });
        // From where a seat is drawn when that is not the middle of the slot's tile (a desk chair), else from the tile.
        const base = prop.at ?? { gx: slot.tx + 0.5, gy: slot.ty + 0.5 };
        const at = settledPosition(t);
        expect(at.gx, slot.key).toBeCloseTo(base.gx + want.dx, 12);
        expect(at.gy, slot.key).toBeCloseTo(base.gy + want.dy, 12);
        expect(at.gz, slot.key).toBe(want.dz);
        // Covered by its seat when it faces away, else by whatever covers the seat.
        expect(t.under, slot.key).toBe(want.hidden ? prop.id : prop.under);
        // The activity picks the clip here.
        expect(t.clip).toBeUndefined();
      }
    }
  });

  it("draws a seat over its occupant only when the occupant has its back to the viewer", () => {
    const one = (activity: AgentActivity, home: number) => sceneTargets([agent("a", activity, home)], layout).targets[0];
    // Desks: the back side of a bench faces the camera, the front side faces away.
    expect(one("working", 0).under).not.toBe("workstation:0:chair");
    expect(one("working", 4).under).toBe("workstation:4:chair");
    // Library: one ring has seats facing all four ways, armchairs and beanbags.
    const ring = layout.zones.library.slots.slice(0, 6);
    expect(ring.map((s) => s.facing)).toEqual(["se", "nw", "sw", "ne", "ne", "sw"]);
    expect(ring.map((s) => one("researching", s.index).under)).toEqual([undefined, "library:1:libseat", undefined, "library:3:libseat", "library:4:libseat", undefined]);
    // An arcade player is never hidden by its cabinet.
    expect(one("idle", 0).under).toBeUndefined();
  });

  it("sits a desk agent at the middle of its desk, pulled up to it, and under the desk when the desk is the nearer", () => {
    for (const slot of layout.zones.workstation.slots) {
      const [t] = sceneTargets([agent("a", "working", slot.index)], layout).targets;
      const desk = propDrawable(props.get(`workstation:${slot.index}:desk`)!);
      const at = settledPosition(t);
      // The screen and keyboard are in the middle of the two-tile desk; the slot's tile is the first of the two.
      expect(at.gx, slot.key).toBe(desk.gx);
      expect(at.gx).toBe(slot.tx + 1);
      // Close enough for the hands to come down on the keyboard, with the body's centre short of the desk's edge (a desk
      // is 0.7 m deep at most).
      const gap = Math.abs(at.gy - desk.gy);
      expect(gap, slot.key).toBeLessThanOrEqual(0.5);
      expect(gap, slot.key).toBeGreaterThan(0.35);
      // Lowered onto the chair, feet on the floor.
      expect(t.sit, slot.key).toBe(0.28);
      expect(t.dz).toBeUndefined();
      // On the desk's own side of it, and still on the tile the paths lead to.
      expect(Math.sign(at.gy - desk.gy)).toBe(slot.facing === "sw" ? -1 : 1);
      expect([t.tx, t.ty]).toEqual([slot.tx, slot.ty]);
      expect(t.under).toBe(slot.facing === "sw" ? desk.id : slot.prop);
      // The desk also stays in front on the way in and out. The chair's own back does not.
      expect(t.walkUnder).toBe(slot.facing === "sw" ? desk.id : undefined);
    }
  });

  it("stands a waiting agent in front of its stool, facing the rug, clear of the stool and off its tile centre", () => {
    const zone = layout.zones.waiting;
    for (const slot of zone.slots.slice(0, 6)) {
      const [t] = sceneTargets([agent("a", "waiting", slot.index)], layout).targets;
      const at = settledPosition(t);
      // Back row faces +gy and front row -gy: both stand towards the rug between the rows.
      const rug = layout.props.find((p) => p.zone === "waiting" && p.kind === "rug" && p.index === 0)!;
      const rugY = rug.ty + rug.d / 2;
      expect(Math.abs(at.gy - rugY), slot.key).toBeLessThan(Math.abs(slot.ty + 0.5 - rugY));
      expect(Math.hypot(at.gx - (slot.tx + 0.5), at.gy - (slot.ty + 0.5)), slot.key).toBeGreaterThanOrEqual(0.4);
      expect(at.gz).toBe(0);
      // The stool stands between the viewer and an agent of the front row.
      expect(t.under).toBe(slot.facing === "ne" ? slot.prop : undefined);
      expect(t.walkUnder).toBeUndefined();
    }
  });

  it("puts all three players of a bank on its rugs, within reach of the cabinets", () => {
    // The rug art is 2 m long and 1.25 m wide; turned a quarter, its length runs along the bank.
    const RUG = { long: 2, wide: 1.2 };
    const FOOT = 0.2;
    for (const count of [1, 3, 9, 20, 60]) {
      const big = buildLayout(count);
      const rugs = big.props.filter((p) => p.zone === "arcade" && p.kind === "rug");
      for (const slot of big.zones.arcade.slots) {
        const at = settledPosition(sceneTargets([agent("a", "idle", slot.index)], big).targets[0]);
        // The rugs of this player's bank, laid end to end with no gap between them.
        const bank = slot.index - (slot.index % 3);
        const row = rugs.filter((r) => r.id.startsWith(`arcade:${bank}:rug`)).sort((a, b) => a.at!.gx - b.at!.gx);
        expect(row, `${count}: ${slot.key}`).toHaveLength(2);
        expect(row[1].at!.gx - row[0].at!.gx).toBeCloseTo(RUG.long);
        for (const r of row) expect(Math.abs(at.gy - r.at!.gy)).toBeLessThanOrEqual(RUG.wide / 2 - FOOT);
        expect(at.gx - FOOT, `${count}: ${slot.key}`).toBeGreaterThanOrEqual(row[0].at!.gx - RUG.long / 2);
        expect(at.gx + FOOT, `${count}: ${slot.key}`).toBeLessThanOrEqual(row[1].at!.gx + RUG.long / 2);
        // Towards the cabinet, which stands in the tile behind the player.
        expect(at.gy).toBeLessThan(slot.ty + 0.5);
        expect(at.gy).toBeGreaterThan(slot.ty);
      }
    }
  });

  it("leaves out an agent whose slot the layout does not have, and keeps the roster's order", () => {
    const small = buildLayout(1);
    const roster = [planner("p", 1), agent("w", "working", 0), agent("gone", "idle", small.capacity), planner("lost", small.capacity + 9), agent("r", "researching", 2)];
    expect(sceneTargets(roster, small).targets.map((t) => t.key)).toEqual(["p", "w", "r"]);
  });
});

describe("whiteboard crews", () => {
  const layout = buildLayout(20);
  const slots = layout.zones.whiteboard.slots;

  it("has two writing spots against every board, also a last board with fewer places, on walkable tiles", () => {
    for (let count = 0; count <= 70; count++) {
      const l = buildLayout(count);
      const nav = navGridFromLayout(l);
      expect(l.boards).toHaveLength(Math.ceil(l.capacity / BOARD_PLACES));
      l.boards.forEach((board, b) => {
        const prop = l.props.find((p) => p.id === board.prop)!;
        expect(board.first).toBe(b * BOARD_PLACES);
        expect(board.write).toHaveLength(2);
        expect(new Set(board.write.map(tile)).size).toBe(2);
        for (const w of board.write) {
          expect(nav.isWalkable(w.tx, w.ty), `${count}: ${tile(w)}`).toBe(true);
          // Against the board: the next tile out from the wall, alongside it.
          expect(w.tx).toBe(1);
          expect(w.ty).toBeGreaterThanOrEqual(prop.ty);
          expect(w.ty).toBeLessThan(prop.ty + prop.d);
          expect(w.facing).toBe("nw");
        }
      });
    }
  });

  it("lets one agent write whatever its slot, within reach of the board", () => {
    for (let home = 0; home < BOARD_PLACES; home++) {
      const [t] = sceneTargets([planner("a", home)], layout).targets;
      expect(writeTiles(layout, 0), `home ${home}`).toContain(tile(t));
      expect(t.clip).toBeUndefined();
      expect(t.facing).toBe("nw");
      // Reaching into the board's own tile, which is blocked: the tile stays the walkable one beside it.
      const at = settledPosition(t);
      expect(at.gx).toBeCloseTo(t.tx + 0.5 - PLACES.board.forward);
      expect(at.gx).toBeLessThan(1);
      expect(at.gx).toBeGreaterThan(0.4);
      expect(at.gy).toBe(t.ty + 0.5);
      // An agent whose slot is against the board writes from it.
      if (writeTiles(layout, 0).includes(tile(slots[home]))) expect(tile(t)).toBe(tile(slots[home]));
    }
  });

  it("has two writers and the rest standing to watch, each on a tile of its own", () => {
    for (let n = 2; n <= BOARD_PLACES; n++) {
      // Every choice of n homes out of the six would be 57 cases; a rotation of the homes covers each slot in each role.
      for (let shift = 0; shift < BOARD_PLACES; shift++) {
        const crew = Array.from({ length: n }, (_, i) => planner(`p${i}`, (i * 5 + shift) % BOARD_PLACES));
        const targets = sceneTargets(crew, layout).targets;
        const writers = targets.filter((t) => isWriting(layout, t));
        const watchers = targets.filter((t) => !isWriting(layout, t));
        expect(writers, `${n}/${shift}`).toHaveLength(2);
        expect(watchers).toHaveLength(n - 2);
        expect(new Set(targets.map(tile)).size).toBe(n);
        for (const w of watchers) {
          expect(w.clip).toBe("idle-wait");
          expect(writeTiles(layout, 0)).not.toContain(tile(w));
          expect(settledPosition(w)).toEqual({ gx: w.tx + 0.5, gy: w.ty + 0.5, gz: 0 });
          // A watcher stands on a slot of the board and faces as that slot does.
          const slot = slots.slice(0, BOARD_PLACES).find((s) => tile(s) === tile(w))!;
          expect(w.facing).toBe(slot.facing);
        }
        // A watcher whose own slot is free of the writers stands on it.
        for (const a of crew) {
          const t = targets.find((x) => x.key === a.key)!;
          if (!isWriting(layout, t) && !writeTiles(layout, 0).includes(tile(slots[a.home]))) expect(tile(t)).toBe(tile(slots[a.home]));
        }
      }
    }
  });

  it("gives the first writing spots to the agents whose slots are against the board", () => {
    const targets = byKey(sceneTargets([planner("far", 1), planner("near", 3), planner("mid", 2), planner("first", 0)], layout).targets);
    expect(tile(targets.get("first")!)).toBe(tile(slots[0]));
    expect(tile(targets.get("near")!)).toBe(tile(slots[3]));
    expect(targets.get("far")!.clip).toBe("idle-wait");
    expect(targets.get("mid")!.clip).toBe("idle-wait");
  });

  it("does not move a writer when someone joins, even someone whose slot the writer stands on", () => {
    const update = boards(layout);
    // Homes 1 and 2 are not against the board, so the two writers stand on the tiles of homes 0 and 3.
    const before = update([planner("a", 1), planner("b", 2)]);
    expect([tile(before.get("a")!), tile(before.get("b")!)].sort()).toEqual(writeTiles(layout, 0).sort());
    const after = update([planner("a", 1), planner("b", 2), planner("c", 0), planner("d", 3)]);
    expect(after.get("a")).toEqual(before.get("a"));
    expect(after.get("b")).toEqual(before.get("b"));
    for (const key of ["c", "d"]) {
      expect(after.get(key)!.clip).toBe("idle-wait");
      expect(writeTiles(layout, 0)).not.toContain(tile(after.get(key)!));
    }
    expect(new Set([...after.values()].map(tile)).size).toBe(4);
    // The same roster again changes nothing.
    expect(update([planner("a", 1), planner("b", 2), planner("c", 0), planner("d", 3)])).toEqual(after);
  });

  it("moves a watcher up when a writer leaves, before a newcomer, and leaves the other writer alone", () => {
    const update = boards(layout);
    const start = update([planner("a", 0), planner("b", 3), planner("c", 5), planner("d", 4)]);
    expect(isWriting(layout, start.get("a")!)).toBe(true);
    expect(isWriting(layout, start.get("b")!)).toBe(true);
    // "a" leaves as "e" arrives: the watcher with the lowest home takes the free spot, not the newcomer.
    const next = update([planner("b", 3), planner("c", 5), planner("d", 4), planner("e", 1)]);
    expect(next.get("b")).toEqual(start.get("b"));
    expect(tile(next.get("d")!)).toBe(tile(start.get("a")!));
    expect(isWriting(layout, next.get("d")!)).toBe(true);
    expect(next.get("c")).toEqual(start.get("c"));
    expect(next.get("e")!.clip).toBe("idle-wait");
    // Down to one: the last agent at the board writes.
    const two = update([planner("c", 5), planner("e", 1)]);
    expect(isWriting(layout, two.get("c")!)).toBe(true);
    expect(isWriting(layout, two.get("e")!)).toBe(true);
    const one = update([planner("e", 1)]);
    expect(one.get("e")).toEqual(two.get("e"));
  });

  it("treats an agent that left the boards and came back as a newcomer", () => {
    const update = boards(layout);
    update([planner("a", 1), planner("b", 2)]);
    update([agent("a", "working", 1), planner("b", 2), planner("c", 4)]);
    const back = update([planner("a", 1), planner("b", 2), planner("c", 4)]);
    expect(back.get("a")!.clip).toBe("idle-wait");
    expect(isWriting(layout, back.get("c")!)).toBe(true);
  });

  it("has two writers at a last board with only two places, on its two writing tiles", () => {
    // 12 agents make 14 places: two full boards and a third with places 12 and 13, neither of them the fourth place.
    const short = buildLayout(12);
    expect(short.capacity).toBe(14);
    expect(short.boards).toHaveLength(3);
    const targets = sceneTargets([planner("a", 12), planner("b", 13)], short).targets;
    expect(targets.map(tile).sort()).toEqual(writeTiles(short, 2).sort());
    expect(targets.every((t) => t.clip === undefined)).toBe(true);
    // One of those tiles is no slot of this layout at all.
    const slotTiles = new Set(short.zones.whiteboard.slots.map(tile));
    expect(writeTiles(short, 2).filter((w) => !slotTiles.has(w))).toHaveLength(1);
  });

  it("keeps each board's crew to itself", () => {
    const targets = byKey(sceneTargets([planner("a", 1), planner("b", 7), planner("c", 8), planner("d", 9)], layout).targets);
    expect(writeTiles(layout, 0)).toContain(tile(targets.get("a")!));
    const second = ["b", "c", "d"].map((k) => targets.get(k)!);
    expect(second.filter((t) => isWriting(layout, t)).map(tile).sort()).toEqual(writeTiles(layout, 1).sort());
    expect(second.filter((t) => t.clip === "idle-wait")).toHaveLength(1);
  });

  it("never puts two agents on one tile, through a long run of arrivals and departures at every board", () => {
    // xorshift, so the run is the same every time.
    let seed = 0x2f6e2b1;
    const random = () => ((seed ^= seed << 13), (seed ^= seed >>> 17), (seed ^= seed << 5), (seed >>> 0) / 2 ** 32);
    for (const count of [5, 12, 20]) {
      const l = buildLayout(count);
      const update = boards(l);
      let present = new Set<number>();
      let last = new Map<string, MotionTarget>();
      for (let step = 0; step < 400; step++) {
        const home = Math.floor(random() * l.capacity);
        const next = new Set(present);
        if (!next.delete(home)) next.add(home);
        const stayed = [...next].filter((h) => present.has(h));
        present = next;
        const targets = update([...present].map((h) => planner(`p${h}`, h)));
        expect(targets.size).toBe(present.size);
        expect(new Set([...targets.values()].map(tile)).size).toBe(present.size);
        l.boards.forEach((board, b) => {
          const here = [...present].filter((h) => Math.floor(h / BOARD_PLACES) === b).map((h) => targets.get(`p${h}`)!);
          expect(here.filter((t) => isWriting(l, t)).length, `${count}/${step}/${b}`).toBe(Math.min(2, here.length));
        });
        // Whoever was writing and is still here has not moved.
        for (const h of stayed) {
          const was = last.get(`p${h}`)!;
          if (isWriting(l, was)) expect(targets.get(`p${h}`)).toEqual(was);
        }
        last = targets;
      }
    }
  });
});
