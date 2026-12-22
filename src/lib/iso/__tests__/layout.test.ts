import { describe, expect, it } from "vitest";
import { sortDrawables } from "@/lib/iso/depth";
import { MAX_AGENTS, MIN_CAPACITY, SLOTS_PER_ROW, ZONE_ORDER, buildLayout, layoutCapacity, navGridFromLayout, propDrawable, tileCentre } from "@/lib/iso/layout";
import { assignHomeSlots } from "@/lib/pixel-scene-layout";
import { findPath, tileKey } from "@/lib/iso/path";

const keys = (n: number, prefix = "agent") => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

describe("iso/layout minCapacity", () => {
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
    expect(layout.bounds.minGx).toBe(0);
    expect(layout.bounds.maxGx).toBe(ZONE_ORDER.reduce((w, id) => w + layout.zones[id].w, 0));
    // Two corridor rows, then the zone blocks.
    expect(ZONE_ORDER.every((id) => layout.zones[id].ty === 2)).toBe(true);
    expect(layout.bounds.maxGy).toBe(2 + Math.max(...ZONE_ORDER.map((id) => layout.zones[id].d)));
  });

  it("gives every zone the full depth, so zone floors cover the whole walkable area", () => {
    for (const n of [0, 21]) {
      const layout = buildLayout(n);
      for (const id of ZONE_ORDER) expect(layout.zones[id].ty + layout.zones[id].d).toBe(layout.bounds.maxGy);
    }
  });

  it("bridges tiles to grid metres and draws a seated agent over its seat", () => {
    const layout = buildLayout(0);
    const slot = layout.zones.workstation.slots[0];
    const chair = layout.props.find((p) => p.id === "workstation:0:chair")!;
    expect(propDrawable(chair)).toEqual({ id: chair.id, gx: slot.tx + 0.5, gy: slot.ty + 0.5, w: 1, d: 1 });
    expect(tileCentre(slot.tx, slot.ty)).toEqual({ gx: slot.tx + 0.5, gy: slot.ty + 0.5 });
    // The first seat is in a pod's back row, with its desk on the camera side of it.
    const desk = propDrawable(layout.props.find((p) => p.id === "workstation:0:desk")!);
    expect(desk).toMatchObject({ gx: slot.tx + 1, gy: slot.ty + 1.5, w: 2, d: 1 });
    const agent = { id: "0-agent", ...tileCentre(slot.tx, slot.ty), w: 0.6, d: 0.6 };
    const order = sortDrawables([agent, propDrawable(chair), desk]).map((d) => d.id);
    expect(order.indexOf(agent.id)).toBeGreaterThan(order.indexOf(chair.id));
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
    // 0 and 21 cover both pod parities and mirrored whiteboard rows; 61 (68 slots) adds a partly filled row far back.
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

  it("walls off the back corner and divides zones below the corridor", () => {
    const layout = buildLayout(0);
    const width = layout.bounds.maxGx;
    expect(layout.walls.filter((w) => w.edge === "gy" && w.ty === 0 && w.height === "full")).toHaveLength(width);
    const dividers = layout.walls.filter((w) => w.height === "half");
    expect(dividers.every((w) => w.edge === "gx" && w.ty >= 1)).toBe(true);
    expect(new Set(dividers.map((w) => w.tx)).size).toBe(ZONE_ORDER.length - 1);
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
    const layout = buildLayout(0);
    // A pod's back row faces the camera across the desks; its front row faces away.
    expect(layout.zones.workstation.slots[0]).toMatchObject({ seated: true, facing: "sw" });
    expect(layout.zones.workstation.slots[3]).toMatchObject({ seated: true, facing: "ne" });
    expect(layout.zones.waiting.slots[0]).toMatchObject({ seated: false, facing: "sw" });
  });

  it("stands whiteboard agents on the board's front side, clear of any board in front of them", () => {
    const layout = buildLayout(22);
    const boards = layout.props.filter((p) => p.kind === "board");
    for (const slot of layout.zones.whiteboard.slots) {
      const own = boards.find((b) => b.index === slot.index - (slot.index % SLOTS_PER_ROW))!;
      // The board is turned side-on (one tile along gx, two along gy) and its front faces the group.
      expect([own.w, own.d]).toEqual([1, 2]);
      expect(own.facing === 270 ? slot.tx > own.tx : slot.tx < own.tx).toBe(true);
      expect(slot).toMatchObject({ seated: false });
      expect(layout.walkable.has(tileKey(slot.tx, slot.ty))).toBe(true);
      // No board sits in the slot's screen column (same gx - gy) within two tiles in front of it.
      for (const b of boards) {
        for (let x = b.tx; x < b.tx + b.w; x++) {
          for (let y = b.ty; y < b.ty + b.d; y++) {
            const ahead = x + y - (slot.tx + slot.ty);
            if (x - y === slot.tx - slot.ty) expect(ahead <= 0 || ahead > 2, `board ${b.id} hides ${slot.key}`).toBe(true);
          }
        }
      }
    }
    // Alternate rows turn the board the other way from the far side, so boards are not lined up behind each other.
    expect(boards.slice(0, 2).map((b) => b.facing)).toEqual([270, 90]);
    expect(boards[0].tx).not.toBe(boards[1].tx);
  });

  it("seats every seated agent facing the way its seat faces", () => {
    // Seat facing 0 faces +gy ("sw"); each quarter turn swings it a quarter round.
    const SEAT: Record<string, number> = { sw: 0, nw: 90, ne: 180, se: 270 };
    const layout = buildLayout(22);
    for (const id of ZONE_ORDER) {
      for (const slot of layout.zones[id].slots.filter((s) => s.seated)) {
        const seat = layout.props.find((p) => p.index === slot.index && p.zone === id && !p.blocks && p.tx === slot.tx && p.ty === slot.ty && p.kind !== "rug")!;
        expect(seat, slot.key).toBeDefined();
        expect(seat.facing ?? 0, slot.key).toBe(SEAT[slot.facing]);
      }
    }
  });
});

describe("iso/layout room", () => {
  it("pairs desk rows into pods facing each other, every other pod shifted a tile", () => {
    const layout = buildLayout(22);
    const desk = (i: number) => layout.props.find((p) => p.id === `workstation:${i}:desk`)!;
    // Slots 0 and 3 are the back and front rows of the first pod: their desks touch and face opposite ways.
    expect(desk(3).ty).toBe(desk(0).ty + 1);
    expect([desk(0).facing, desk(3).facing]).toEqual([180, 0]);
    expect(layout.zones.workstation.slots[3].ty - layout.zones.workstation.slots[0].ty).toBe(3);
    // The second pod (slots 6-11) is one tile along from the first.
    expect(desk(6).tx).toBe(desk(0).tx + 1);
  });

  it("keeps fixed decor on the corridor's back row and leaves its second row open end to end", () => {
    for (const n of [0, 21]) {
      const layout = buildLayout(n);
      const decor = layout.props.filter((p) => p.index === -1);
      expect(new Set(decor.map((p) => p.kind))).toEqual(new Set(["plant", "lamp", "cooler", "coffee", "clock"]));
      expect(decor.every((p) => p.ty === 0)).toBe(true);
      for (let tx = 0; tx < layout.bounds.maxGx; tx++) expect(layout.walkable.has(tileKey(tx, 1))).toBe(true);
    }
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

  it("gives every prop a unique id, numbering a second prop of one kind on one slot", () => {
    const layout = buildLayout(22);
    expect(new Set(layout.props.map((p) => p.id)).size).toBe(layout.props.length);
    expect(layout.props.some((p) => p.id === "library:0:shelf:2")).toBe(true);
  });
});
