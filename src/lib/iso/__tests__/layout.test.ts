import { describe, expect, it } from "vitest";
import { sortDrawables } from "@/lib/iso/depth";
import { MAX_AGENTS, MIN_CAPACITY, ZONE_ORDER, buildLayout, layoutCapacity, navGridFromLayout, propDrawable, tileCentre } from "@/lib/iso/layout";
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
    expect(layout.bounds.maxGy).toBe(1 + Math.max(...ZONE_ORDER.map((id) => layout.zones[id].d)));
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
    const desk = propDrawable(layout.props.find((p) => p.id === "workstation:0:desk")!);
    expect(desk).toMatchObject({ gx: 1, gy: 1.5, w: 2, d: 1 });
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
    for (const n of [0, 21]) {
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
    expect(layout.zones.workstation.slots[0]).toMatchObject({ seated: true, facing: "ne" });
    expect(layout.zones.waiting.slots[0]).toMatchObject({ seated: false, facing: "sw" });
  });

  it("stands whiteboard agents beside their board, clear of the wide panel of the row in front", () => {
    const layout = buildLayout(22);
    const boards = layout.props.filter((p) => p.kind === "board");
    for (const slot of layout.zones.whiteboard.slots) {
      const own = boards.find((b) => b.index === slot.index)!;
      expect(slot).toMatchObject({ tx: own.tx - 1, ty: own.ty, seated: false, facing: "sw" });
      // The zone divider on the presenter's side is the one behind them (the zone's left edge), never the one ahead.
      expect(slot.tx).toBeLessThan(layout.zones.whiteboard.tx + layout.zones.whiteboard.w - 1);
      expect(layout.walkable.has(tileKey(slot.tx, slot.ty))).toBe(true);
      // No board sits in the slot's screen column (same gx - gy) within one tile in front of it.
      for (const b of boards) {
        for (let x = b.tx; x < b.tx + b.w; x++) {
          const ahead = x + b.ty - (slot.tx + slot.ty);
          if (x - b.ty === slot.tx - slot.ty) expect(ahead <= 0 || ahead > 2, `board ${b.id} hides ${slot.key}`).toBe(true);
        }
      }
    }
  });
});
