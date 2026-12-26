import { describe, expect, it } from "vitest";
import { sortDrawables } from "@/lib/iso/depth";
import { MAX_AGENTS, MIN_CAPACITY, ZONE_ORDER, buildLayout, layoutCapacity, navGridFromLayout, propDrawable, slotsInUse, tileCentre } from "@/lib/iso/layout";
import { assignHomeSlots } from "@/lib/pixel-scene-layout";
import { MOVES, findPath, tileKey, type Facing8 } from "@/lib/iso/path";

// The way a prop's front points at each facing (PropFacing): +gy at 0, then towards +gx, -gy and -gx. The baked
// sprites are drawn to this, so the layout has to ask for these facings and no others.
const FRONT: Record<number, [number, number]> = { 0: [0, 1], 90: [1, 0], 180: [0, -1], 270: [-1, 0] };
const heading = (facing: Facing8) => {
  const move = MOVES.find((m) => m.facing === facing)!;
  return [move.dx, move.dy];
};
const area = (rects: readonly { w: number; d: number }[]) => rects.reduce((sum, r) => sum + r.w * r.d, 0);
const inRect = (r: { tx: number; ty: number; w: number; d: number }, tx: number, ty: number) => tx >= r.tx && tx < r.tx + r.w && ty >= r.ty && ty < r.ty + r.d;

const keys = (n: number, prefix = "agent") => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

describe("iso/layout minCapacity", () => {
  it("counts the slots in use as one past the highest home, even when fewer agents are online", () => {
    expect(slotsInUse([])).toBe(0);
    expect(slotsInUse([{ home: 0 }, { home: 1 }])).toBe(2);
    expect(slotsInUse([{ home: 40 }])).toBe(41);
  });

  it("never seats fewer slots than a caller already handed out, and never moves a slot", () => {
    const small = buildLayout(5);
    const held = buildLayout(5, 40);
    expect(small.capacity).toBe(6);
    expect(held.capacity).toBe(40);
    for (const id of ZONE_ORDER) {
      small.zones[id].slots.forEach((s, i) => expect([held.zones[id].slots[i].tx, held.zones[id].slots[i].ty]).toEqual([s.tx, s.ty]));
    }
    expect(buildLayout(30, 5).capacity).toBe(layoutCapacity(30));
    expect(buildLayout(5, 1e9).capacity).toBe(layoutCapacity(MAX_AGENTS));
  });
});

describe("iso/layout capacity", () => {
  it("is ceil(count * 1.1) with a minimum, at 0, 1, 20 and 21 agents", () => {
    for (const [count, capacity] of [[0, MIN_CAPACITY], [1, MIN_CAPACITY], [20, 22], [21, 24]]) {
      // ceil(1.1) = 2 is below the minimum; 20 * 1.1 is 22.000000000000004 in floats, which would give 23.
      expect(layoutCapacity(count)).toBe(capacity);
      expect(buildLayout(count).capacity).toBe(capacity);
    }
  });

  it("follows ceil(count * 1.1) once above the minimum", () => {
    for (let n = 4; n <= 120; n++) expect(layoutCapacity(n)).toBe(n + Math.ceil(n / 10));
  });

  it("treats a bad count as empty", () => {
    expect(layoutCapacity(-3)).toBe(MIN_CAPACITY);
    expect(layoutCapacity(Number.NaN)).toBe(MIN_CAPACITY);
    expect(layoutCapacity(20.9)).toBe(22);
  });

  it("clamps a huge count instead of building an unbounded scene", () => {
    const cap = layoutCapacity(MAX_AGENTS);
    for (const n of [MAX_AGENTS + 1, 1e9, 1e308, Infinity]) expect(layoutCapacity(n)).toBe(cap);
    expect(buildLayout(1e308).capacity).toBe(cap);
  });

  it("gives every zone exactly `capacity` numbered slots", () => {
    for (const n of [0, 1, 20, 21]) {
      const layout = buildLayout(n);
      for (const id of ZONE_ORDER) {
        const slots = layout.zones[id].slots;
        expect(slots).toHaveLength(layout.capacity);
        expect(slots.map((s) => s.index)).toEqual(slots.map((_, i) => i));
        expect(slots.every((s) => s.key === `${id}:${s.index}`)).toBe(true);
      }
    }
  });
});

describe("iso/layout geometry", () => {
  it("never puts two slots on one tile or a slot on a blocked tile", () => {
    for (const n of [0, 1, 20, 21, 60]) {
      const layout = buildLayout(n);
      const seen = new Set<number>();
      for (const id of ZONE_ORDER) {
        for (const s of layout.zones[id].slots) {
          const k = tileKey(s.tx, s.ty);
          expect(seen.has(k)).toBe(false);
          seen.add(k);
          expect(layout.walkable.has(tileKey(s.tx, s.ty))).toBe(true);
        }
      }
    }
  });

  it("keeps every slot inside its zone's floor block and the scene bounds", () => {
    const layout = buildLayout(21);
    for (const id of ZONE_ORDER) {
      const z = layout.zones[id];
      for (const s of z.slots) {
        expect(s.tx).toBeGreaterThanOrEqual(z.tx);
        expect(s.tx).toBeLessThan(z.tx + z.w);
        expect(s.ty).toBeGreaterThanOrEqual(z.ty);
        expect(s.ty).toBeLessThan(z.ty + z.d);
      }
    }
    expect([layout.bounds.minGx, layout.bounds.minGy]).toEqual([0, 0]);
  });

  it("lays the room out as an L: whiteboards down the back-left wall, the library along the back-right wall, the rest in the centre", () => {
    for (const n of [0, 21, 61]) {
      const { zones, bounds } = buildLayout(n);
      const { whiteboard, library, workstation, waiting, arcade } = zones;
      // The whiteboards take the whole back-left wall; the library runs from them to the far end of the back-right wall.
      expect([whiteboard.tx, whiteboard.ty, whiteboard.d]).toEqual([0, 0, bounds.maxGy]);
      expect([library.tx, library.ty, library.tx + library.w]).toEqual([whiteboard.w, 0, bounds.maxGx]);
      // The centre zones sit side by side, one corridor tile clear of both wall zones, and reach the front edge.
      expect(workstation.tx).toBe(whiteboard.w + 1);
      expect(waiting.tx).toBe(workstation.tx + workstation.w);
      expect(arcade.tx).toBe(waiting.tx + waiting.w);
      for (const z of [workstation, waiting, arcade]) {
        expect(z.ty).toBe(library.d + 1);
        expect(z.ty + z.d).toBe(bounds.maxGy);
      }
      expect(arcade.tx + arcade.w).toBeLessThanOrEqual(bounds.maxGx);
    }
  });

  it("is one rectangle of floor while the library is no longer than the centre is wide, as in the approved mock", () => {
    for (const n of [0, 12, 22]) {
      const { floors, bounds, walkable, props } = buildLayout(n);
      expect(floors).toEqual([{ tx: 0, ty: 0, w: bounds.maxGx, d: bounds.maxGy }]);
      const blocked = new Set(props.filter((p) => p.blocks).flatMap((p) => Array.from({ length: Math.ceil(p.w) * p.d }, (_, i) => tileKey(p.tx + (i % Math.ceil(p.w)), p.ty + Math.floor(i / Math.ceil(p.w))))));
      expect(walkable.size).toBe(bounds.maxGx * bounds.maxGy - blocked.size);
    }
  });

  it("becomes an L when the library outgrows the centre: the corner in front of it is not floor", () => {
    for (const n of [30, 61, 250]) {
      const layout = buildLayout(n);
      const { floors, bounds, zones } = layout;
      const [core, arm] = floors;
      const centreRight = zones.arcade.tx + zones.arcade.w;
      // The centre block at full depth, and the library with its corridor running on past it.
      expect(core).toEqual({ tx: 0, ty: 0, w: centreRight, d: bounds.maxGy });
      expect(arm).toEqual({ tx: centreRight, ty: 0, w: bounds.maxGx - centreRight, d: zones.library.d + 1 });
      expect(floors).toHaveLength(2);
      // Everything the room holds stands on its floor.
      const onFloor = (tx: number, ty: number) => floors.some((f) => inRect(f, tx, ty));
      for (const id of ZONE_ORDER) for (const s of zones[id].slots) expect(onFloor(s.tx, s.ty), s.key).toBe(true);
      for (const p of layout.props) {
        for (let x = p.tx; x < p.tx + p.w; x++) for (let y = p.ty; y < p.ty + p.d; y++) expect(onFloor(x, y), p.id).toBe(true);
      }
      for (const w of layout.walls) expect(onFloor(w.tx, w.ty), `${w.edge} wall ${w.tx},${w.ty}`).toBe(true);
      // Nobody can walk off it, and the bare corner is no part of the room.
      for (const key of layout.walkable) expect(onFloor(Math.floor(key / 65536), key % 65536)).toBe(true);
      expect(layout.walkable.has(tileKey(bounds.maxGx - 1, bounds.maxGy - 1))).toBe(false);
      expect(layout.walkable.has(tileKey(centreRight, zones.library.d + 1))).toBe(false);
    }
  });

  it("grows its floor with headcount along each wall, not by their product", () => {
    const floor = (n: number) => area(buildLayout(n).floors);
    const box = (n: number) => buildLayout(n).bounds.maxGx * buildLayout(n).bounds.maxGy;
    // Four times the agents is about four times the floor, while the box round it grows about sixteen times.
    expect(floor(1000) / floor(250)).toBeLessThan(4.5);
    expect(box(1000) / box(250)).toBeGreaterThan(12);
    expect(buildLayout(1000).walkable.size).toBeLessThan(floor(1000));
  });

  it("never lets two zone floors overlap", () => {
    const { zones } = buildLayout(21);
    const rects = ZONE_ORDER.map((id) => zones[id]);
    for (const [i, a] of rects.entries()) {
      for (const b of rects.slice(i + 1)) {
        expect(a.tx < b.tx + b.w && b.tx < a.tx + a.w && a.ty < b.ty + b.d && b.ty < a.ty + a.d, `${a.id} over ${b.id}`).toBe(false);
      }
    }
  });

  it("bridges tiles to grid metres, and draws a desk chair at the middle of its desk, pulled up to it", () => {
    const layout = buildLayout(8);
    const slot = layout.zones.workstation.slots[0];
    expect(tileCentre(slot.tx, slot.ty)).toEqual({ gx: slot.tx + 0.5, gy: slot.ty + 0.5 });
    // The first seat is on a bench's back side, with its desk on the camera side of it: two tiles wide, one row on.
    const desk = propDrawable(layout.props.find((p) => p.id === "workstation:0:desk")!);
    expect(desk).toEqual({ id: "workstation:0:desk", gx: slot.tx + 1, gy: slot.ty + 1.5, w: 2, d: 1 });
    // The chair stays on the slot's tile for paths and blocking, and is drawn half a tile along and 0.55 m in.
    const chair = layout.props.find((p) => p.id === "workstation:0:chair")!;
    expect([chair.tx, chair.ty, chair.w, chair.d, chair.blocks]).toEqual([slot.tx, slot.ty, 1, 1, false]);
    expect(propDrawable(chair)).toEqual({ id: chair.id, gx: desk.gx, gy: desk.gy - 0.45, w: 1, d: 1, under: desk.id });
    // Its footprint now reaches under the desk's, where the smaller of two is drawn in front: the desk is named.
    for (const pair of [[propDrawable(chair), desk], [desk, propDrawable(chair)]]) expect(sortDrawables(pair).map((d) => d.id)).toEqual([chair.id, desk.id]);
    // Across the bench the chair is the nearer of the two, which the footprints already say.
    const front = layout.zones.workstation.slots[4];
    const frontDesk = propDrawable(layout.props.find((p) => p.id === "workstation:4:desk")!);
    const frontChair = propDrawable(layout.props.find((p) => p.id === "workstation:4:chair")!);
    expect(frontChair).toEqual({ id: "workstation:4:chair", gx: frontDesk.gx, gy: frontDesk.gy + 0.45, w: 1, d: 1 });
    expect(frontChair.gx).toBe(front.tx + 1);
    expect(frontChair.gy).toBeCloseTo(front.ty - 0.05);
    expect(sortDrawables([frontChair, frontDesk]).map((d) => d.id)).toEqual([frontDesk.id, frontChair.id]);
    // An agent on the chair's footprint is the smaller of the two and is drawn over it.
    const agent = { id: "0-agent", gx: desk.gx, gy: desk.gy - 0.6, w: 0.4, d: 0.4 };
    const order = sortDrawables([agent, propDrawable(chair)]).map((d) => d.id);
    expect(order).toEqual([chair.id, agent.id]);
  });

  it("draws every desk chair at its own desk at any headcount, and no chair where another is", () => {
    for (const count of [1, 8, 20, 60]) {
      const layout = buildLayout(count);
      const byId = new Map(layout.props.map((p) => [p.id, p]));
      const seen = new Set<string>();
      for (const slot of layout.zones.workstation.slots) {
        const chair = propDrawable(byId.get(slot.prop!)!);
        const desk = propDrawable(byId.get(`workstation:${slot.index}:desk`)!);
        expect(chair.gx, slot.key).toBe(desk.gx);
        expect(chair.gy - desk.gy, slot.key).toBeCloseTo(slot.facing === "sw" ? -0.45 : 0.45);
        expect(chair.under, slot.key).toBe(slot.facing === "sw" ? desk.id : undefined);
        expect(seen.has(`${chair.gx},${chair.gy}`)).toBe(false);
        seen.add(`${chair.gx},${chair.gy}`);
      }
    }
  });

  it("blocks exactly the tiles of blocking props", () => {
    const layout = buildLayout(5);
    for (const p of layout.props) {
      for (let x = p.tx; x < p.tx + p.w; x++) {
        for (let y = p.ty; y < p.ty + p.d; y++) expect(layout.walkable.has(tileKey(x, y))).toBe(!p.blocks);
      }
    }
    expect(layout.props.some((p) => p.kind === "desk" && p.blocks)).toBe(true);
    expect(layout.props.some((p) => p.kind === "chair" && !p.blocks)).toBe(true);
  });

  it("makes every slot reachable from every zone through the corridor", () => {
    // 0 and 21 cover both bench shifts; 61 (68 slots) adds a partly filled bench, bay and bank far from the corner.
    for (const n of [0, 21, 61]) {
      const layout = buildLayout(n);
      const nav = navGridFromLayout(layout);
      const first = layout.zones.workstation.slots[0];
      const origin = { tx: first.tx, ty: first.ty };
      for (const id of ZONE_ORDER) {
        for (const s of layout.zones[id].slots) expect(findPath(nav, origin, s)).not.toBeNull();
      }
    }
  });

  it("walls off the back corner and divides the centre zones", () => {
    const layout = buildLayout(0);
    const { maxGx, maxGy } = layout.bounds;
    expect(layout.walls.filter((w) => w.edge === "gy" && w.ty === 0 && w.height === "full")).toHaveLength(maxGx);
    expect(layout.walls.filter((w) => w.edge === "gx" && w.tx === 0 && w.height === "full")).toHaveLength(maxGy);
    const dividers = layout.walls.filter((w) => w.height === "half");
    expect(dividers.every((w) => w.edge === "gx" && w.ty >= layout.zones.workstation.ty)).toBe(true);
    expect(new Set(dividers.map((w) => w.tx))).toEqual(new Set([layout.zones.waiting.tx, layout.zones.arcade.tx]));
  });
});

describe("iso/layout growth", () => {
  it("does not move an existing slot or prop when capacity grows", () => {
    const small = buildLayout(1);
    const large = buildLayout(21);
    for (const id of ZONE_ORDER) {
      expect(large.zones[id].tx).toBe(small.zones[id].tx);
      expect(large.zones[id].slots.slice(0, small.capacity)).toEqual(small.zones[id].slots);
    }
    const bySlot = new Map(large.props.map((p) => [p.id, p]));
    for (const p of small.props) expect(bySlot.get(p.id)).toEqual(p);
  });

  it("gives a slot the same tile, pose and seat at any headcount", () => {
    const whole = buildLayout(MAX_AGENTS);
    for (const n of [0, 7, 22, 61, 250]) {
      const layout = buildLayout(n);
      for (const id of ZONE_ORDER) expect(layout.zones[id].slots).toEqual(whole.zones[id].slots.slice(0, layout.capacity));
    }
  });

  it("only adds to the far end of the book wall when the room gets wider", () => {
    const wall = (n: number) => buildLayout(n).props.filter((p) => p.zone === "library" && p.index === -1);
    const small = wall(22);
    const large = wall(61);
    expect(large.length).toBeGreaterThan(small.length);
    expect(large.slice(0, small.length)).toEqual(small);
  });
});

describe("iso/layout slot assignment", () => {
  it("gives each online agent one slot below capacity, none shared", () => {
    for (const n of [0, 1, 20, 21]) {
      const layout = buildLayout(n);
      const homes = assignHomeSlots(keys(n), new Map(), layout.capacity);
      expect(homes.size).toBe(n);
      const used = [...homes.values()];
      expect(new Set(used).size).toBe(n);
      expect(used.every((i) => i >= 0 && i < layout.capacity)).toBe(true);
    }
  });

  it("keeps every agent in its slot while the count grows, and lets only newcomers take free ones", () => {
    let previous = new Map<string, number>();
    let online: string[] = [];
    for (const n of [1, 5, 20, 21, 30]) {
      online = keys(n);
      const next = assignHomeSlots(online, previous, buildLayout(n).capacity);
      for (const [key, idx] of previous) expect(next.get(key)).toBe(idx);
      expect(new Set(next.values()).size).toBe(n);
      previous = next;
    }
  });

  it("does not move an agent on shrink unless its slot no longer exists", () => {
    const before = assignHomeSlots(keys(21), new Map(), buildLayout(21).capacity);
    const stay = keys(10);
    const after = assignHomeSlots(stay, before, buildLayout(10).capacity);
    for (const key of stay) {
      const prev = before.get(key)!;
      if (prev < buildLayout(10).capacity) expect(after.get(key)).toBe(prev);
    }
    expect(new Set(after.values()).size).toBe(10);
  });
});

describe("iso/layout slots", () => {
  it("stores slot facings the renderer can use", () => {
    const layout = buildLayout(8);
    // A bench's back side faces the camera across the desks; its front side faces away.
    expect(layout.zones.workstation.slots[0]).toMatchObject({ seated: true, facing: "sw" });
    expect(layout.zones.workstation.slots[4]).toMatchObject({ seated: true, facing: "ne" });
    // Waiting agents sit on their stools, facing the rug between the two rows.
    expect(layout.zones.waiting.slots[0]).toMatchObject({ seated: true, facing: "sw" });
    expect(layout.zones.waiting.slots[3]).toMatchObject({ seated: true, facing: "ne" });
  });

  it("seats every reader, because the reading clip is a seated one, and stands everyone at the boards and cabinets", () => {
    const layout = buildLayout(22);
    expect(layout.zones.library.slots.every((s) => s.seated)).toBe(true);
    expect(layout.zones.whiteboard.slots.some((s) => s.seated)).toBe(false);
    expect(layout.zones.arcade.slots.some((s) => s.seated)).toBe(false);
  });

  it("mounts one whiteboard on the back-left wall for every six places, the group standing in front of it", () => {
    const layout = buildLayout(22);
    const boards = layout.props.filter((p) => p.kind === "board");
    expect(boards).toHaveLength(Math.ceil(layout.capacity / 6));
    for (const b of boards) {
      // Against the wall: a thin footprint at gx 0, two tiles along it, blocking those tiles, always the wall-mounted art.
      expect([b.tx, b.d, b.variant, b.blocks, b.mounted]).toEqual([0, 2, 1, true, true]);
      expect(b.w).toBeLessThan(1);
      // Its front faces the room, away from the wall at gx 0.
      expect(FRONT[b.facing!]).toEqual([1, 0]);
      for (let y = b.ty; y < b.ty + b.d; y++) expect(layout.walkable.has(tileKey(0, y))).toBe(false);
    }
    // A board every four tiles leaves two tiles of bare wall between neighbours.
    expect(boards[1].ty - boards[0].ty).toBe(4);
    for (const slot of layout.zones.whiteboard.slots) {
      const own = boards.find((b) => b.index === slot.index - (slot.index % 6))!;
      // In front of the wall and within a tile of the board's span along it, so nobody stands at a neighbour's board.
      expect(slot.tx).toBeGreaterThan(0);
      expect(slot.ty).toBeGreaterThanOrEqual(own.ty - 1);
      expect(slot.ty).toBeLessThanOrEqual(own.ty + own.d);
    }
    // The first board starts clear of the coffee point in the corner.
    const coffee = layout.props.find((p) => p.kind === "coffee" && p.zone === "whiteboard")!;
    expect(boards[0].ty - coffee.ty).toBeGreaterThan(layout.zones.library.d);
  });

  it("turns every seat's front the way its occupant faces", () => {
    const layout = buildLayout(22);
    const used = new Set<number>();
    for (const id of ZONE_ORDER) {
      for (const slot of layout.zones[id].slots.filter((s) => s.seated)) {
        const seat = layout.props.find((p) => p.index === slot.index && p.zone === id && !p.blocks && p.tx === slot.tx && p.ty === slot.ty && p.kind !== "rug")!;
        expect(seat, slot.key).toBeDefined();
        expect(FRONT[seat.facing ?? 0], slot.key).toEqual(heading(slot.facing));
        used.add(seat.facing ?? 0);
      }
    }
    // The library ring uses all four, so both quarter turns are covered.
    expect(used).toEqual(new Set([0, 90, 180, 270]));
  });

  it("turns every desk's front to the seat it belongs to", () => {
    const layout = buildLayout(22);
    for (const slot of layout.zones.workstation.slots) {
      const desk = layout.props.find((p) => p.id === `workstation:${slot.index}:desk`)!;
      expect(FRONT[desk.facing ?? 0], slot.key).toEqual([0, Math.sign(slot.ty - desk.ty)]);
    }
  });
});

describe("iso/layout room", () => {
  it("seats desks as benches of eight facing each other, every other bench shifted a tile", () => {
    const layout = buildLayout(22);
    const desk = (i: number) => layout.props.find((p) => p.id === `workstation:${i}:desk`)!;
    const slots = layout.zones.workstation.slots;
    // Slots 0-3 are a bench's back side: four desks in one line, two tiles each.
    expect([0, 1, 2, 3].map((i) => desk(i).ty)).toEqual(Array(4).fill(desk(0).ty));
    expect([0, 1, 2, 3].map((i) => desk(i).tx - desk(0).tx)).toEqual([0, 2, 4, 6]);
    // Slots 0 and 4 sit across from each other: their desks touch and face opposite ways.
    expect(desk(4).ty).toBe(desk(0).ty + 1);
    expect([desk(0).facing, desk(4).facing]).toEqual([180, 0]);
    expect([slots[4].tx - slots[0].tx, slots[4].ty - slots[0].ty]).toEqual([0, 3]);
    // The second bench (slots 8-15) is one tile along from the first, and the third is back in line with it.
    expect(desk(8).tx).toBe(desk(0).tx + 1);
    expect(desk(16).tx).toBe(desk(0).tx);
    expect(desk(8).ty - desk(0).ty).toBe(desk(16).ty - desk(8).ty);
  });

  it("stands arcade cabinets shoulder to shoulder in banks of three, a player in front of each", () => {
    const layout = buildLayout(22);
    const cabinet = (i: number) => layout.props.find((p) => p.id === `arcade:${i}:arcade`)!;
    const slots = layout.zones.arcade.slots;
    for (let bank = 0; bank < 4; bank++) {
      const first = cabinet(bank * 3);
      expect([1, 2].map((i) => [cabinet(bank * 3 + i).tx - first.tx, cabinet(bank * 3 + i).ty - first.ty])).toEqual([[1, 0], [2, 0]]);
      for (let i = bank * 3; i < bank * 3 + 3; i++) expect([slots[i].tx, slots[i].ty, slots[i].facing]).toEqual([cabinet(i).tx, cabinet(i).ty + 1, "ne"]);
    }
    // The second bank stands in front of the first with a walkway between; the third is across a one-tile aisle.
    expect([cabinet(3).tx - cabinet(0).tx, cabinet(3).ty - cabinet(0).ty]).toEqual([0, 3]);
    expect([cabinet(6).tx - cabinet(2).tx, cabinet(6).ty - cabinet(0).ty]).toEqual([2, 0]);
  });

  it("rings each library bay's rug with six seats", () => {
    const layout = buildLayout(22);
    const rugs = layout.props.filter((p) => p.kind === "rug" && p.zone === "library");
    expect(rugs).toHaveLength(Math.ceil(layout.capacity / 6));
    const slots = layout.zones.library.slots;
    for (const [bay, rug] of rugs.entries()) {
      for (const s of slots.slice(bay * 6, bay * 6 + 6)) {
        // Every seat touches the rug's two tiles, from one side or a corner.
        expect(s.tx).toBeGreaterThanOrEqual(rug.tx - 1);
        expect(s.tx).toBeLessThanOrEqual(rug.tx + rug.w);
        expect(Math.abs(s.ty - rug.ty)).toBeLessThanOrEqual(1);
      }
    }
    // A bay is five tiles of wall, so the next bay's seats start five tiles along.
    expect(slots[6].tx - slots[0].tx).toBe(5);
  });

  it("books the whole back-right wall at any headcount, in bays of four shelves and a lamp", () => {
    for (const n of [0, 21, 61]) {
      const layout = buildLayout(n);
      const { library } = layout.zones;
      const wall = layout.props.filter((p) => p.zone === "library" && p.index === -1);
      expect(wall.map((p) => [p.tx, p.ty])).toEqual(Array.from({ length: library.w }, (_, i) => [library.tx + i, 0]));
      expect(wall.slice(0, 10).map((p) => (p.kind === "shelf" ? p.variant : p.kind))).toEqual([0, 1, 0, 2, "lamp", 0, 1, 0, 2, "lamp"]);
      expect(wall.every((p) => p.blocks)).toBe(true);
    }
  });

  it("keeps the room's fixed decor off the corridors, which stay open from end to end", () => {
    for (const n of [0, 21]) {
      const layout = buildLayout(n);
      const decor = layout.props.filter((p) => p.index === -1);
      expect(new Set(decor.map((p) => p.kind))).toEqual(new Set(["plant", "lamp", "cooler", "coffee", "clock", "shelf"]));
      // The corridor in front of the library, and the one between the whiteboards and the centre.
      const { library, whiteboard } = layout.zones;
      for (let tx = 0; tx < layout.bounds.maxGx; tx++) expect(layout.walkable.has(tileKey(tx, library.d)), `row tile ${tx}`).toBe(true);
      for (let ty = library.d; ty < layout.bounds.maxGy; ty++) expect(layout.walkable.has(tileKey(whiteboard.w, ty)), `column tile ${ty}`).toBe(true);
    }
  });

  it("stands no decor where a blocking prop one tile nearer the camera would hide it", () => {
    for (const n of [0, 12, 22, 61]) {
      const layout = buildLayout(n);
      const tall = new Set(layout.props.filter((p) => p.blocks && p.index >= 0 && p.kind !== "desk").map((p) => tileKey(p.tx, p.ty)));
      // A tile's screen column is gx - gy, so the tile at (+1, +1) is straight in front of it.
      for (const p of layout.props.filter((d) => d.index === -1 && d.blocks && d.kind !== "shelf")) expect(tall.has(tileKey(p.tx + 1, p.ty + 1)), p.id).toBe(false);
    }
  });

  it("hangs the clock on the back wall, where it blocks nothing", () => {
    const layout = buildLayout(0);
    const clock = layout.props.find((p) => p.kind === "clock")!;
    expect([clock.ty, clock.blocks, clock.mounted]).toEqual([0, false, true]);
    expect(clock.d).toBeLessThan(1);
    // On the back-right wall, facing the room.
    expect(FRONT[clock.facing ?? 0]).toEqual([0, 1]);
    // Nothing else hangs: only the boards and the clock are mounted.
    expect(new Set(buildLayout(22).props.filter((p) => p.mounted).map((p) => p.kind))).toEqual(new Set(["board", "clock"]));
    expect(layout.walkable.has(tileKey(clock.tx, clock.ty))).toBe(true);
  });

  it("names the furniture each slot's agent uses: its seat, its stool or its cabinet, and none at a whiteboard", () => {
    for (const count of [0, 12, 22, 60]) {
      const layout = buildLayout(count);
      const byId = new Map(layout.props.map((p) => [p.id, p]));
      const kind = { workstation: "chair", library: "libseat", waiting: "wait", arcade: "arcade" } as const;
      for (const zone of ["workstation", "library", "waiting", "arcade"] as const) {
        for (const slot of layout.zones[zone].slots) {
          const prop = byId.get(slot.prop!)!;
          expect([prop.kind, prop.zone, prop.index], slot.key).toEqual([kind[zone], zone, slot.index]);
          // A seat is on the slot's own tile; a cabinet is the tile its player faces.
          expect([prop.tx, prop.ty]).toEqual(zone === "arcade" ? [slot.tx, slot.ty - 1] : [slot.tx, slot.ty]);
        }
      }
      for (const slot of layout.zones.whiteboard.slots) expect(slot.prop).toBeUndefined();
    }
  });

  it("lays two rugs end to end under each arcade bank, off their footprint's centre, so all three players stand on one", () => {
    const layout = buildLayout(22);
    const rugs = layout.props.filter((p) => p.zone === "arcade" && p.kind === "rug");
    const banks = layout.props.filter((p) => p.zone === "arcade" && p.kind === "arcade" && p.index % 3 === 0);
    expect(rugs).toHaveLength(2 * banks.length);
    for (const bank of banks) {
      const pair = rugs.filter((r) => r.index === bank.index);
      expect(pair.map((r) => r.id)).toEqual([`arcade:${bank.index}:rug`, `arcade:${bank.index}:rug:2`]);
      for (const r of pair) {
        // The footprint is the bank's three player tiles, as it was with one rug: the room is no larger for it.
        expect([r.tx, r.ty, r.w, r.d, r.facing]).toEqual([bank.tx, bank.ty + 1, 3, 1, 90]);
        expect(propDrawable(r)).toMatchObject({ gx: r.at!.gx, gy: r.at!.gy, w: 3, d: 1 });
      }
      // Each 2 m long: together they run half a metre past either end of the 3 m bank, meeting under the middle player.
      expect(pair.map((r) => r.at!.gx - bank.tx)).toEqual([0.5, 2.5]);
      // Along the middle of the players' row, a little towards the cabinets they stand up to.
      for (const r of pair) expect(r.at!.gy - bank.ty).toBeCloseTo(1.3);
    }
    // Only these rugs and the desk chairs are drawn off their footprint's centre.
    expect(layout.props.filter((p) => p.at).every((p) => (p.kind === "rug" && p.zone === "arcade") || p.kind === "chair")).toBe(true);
  });

  it("lays rugs flat: never blocking, never under a blocking prop", () => {
    const layout = buildLayout(22);
    const rugs = layout.props.filter((p) => p.kind === "rug");
    expect(rugs.length).toBeGreaterThan(0);
    for (const r of rugs) {
      expect(r.blocks).toBe(false);
      for (let x = r.tx; x < r.tx + r.w; x++) for (let y = r.ty; y < r.ty + r.d; y++) expect(layout.walkable.has(tileKey(x, y))).toBe(true);
    }
  });

  it("gives every prop a unique id, numbering the repeats of one kind of room decor", () => {
    const layout = buildLayout(22);
    expect(new Set(layout.props.map((p) => p.id)).size).toBe(layout.props.length);
    const shelves = layout.props.filter((p) => p.kind === "shelf").map((p) => p.id);
    expect(shelves.slice(0, 3)).toEqual(["library:-1:shelf", "library:-1:shelf:2", "library:-1:shelf:3"]);
    expect(layout.props.some((p) => p.id === "workstation:0:desk")).toBe(true);
  });
});
