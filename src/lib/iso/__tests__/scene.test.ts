import { describe, expect, it } from "vitest";
import { drawVerdict, mergeDrawables, sortDrawables } from "@/lib/iso/depth";
import { FLAT_KINDS, buildLayout, tileCentre } from "@/lib/iso/layout";
import type { AgentPose } from "@/lib/iso/motion";
import { gridToScreen } from "@/lib/iso/projection";
import { agentHitBounds, agentItem, buildStatics, fitScene } from "@/lib/iso/scene";

const pose = (key: string, gx: number, gy: number): AgentPose => ({ key, gx, gy, facing: "s", walking: false, step: 0 });

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("buildStatics", () => {
  it("lists every prop and wall of the layout once, turning wall edges to lie along their edge", () => {
    const layout = buildLayout(20);
    const statics = buildStatics(layout);
    // Rugs lie flat and are drawn with the floor, so they never join the depth sort.
    const standing = layout.props.filter((p) => !FLAT_KINDS.has(p.kind));
    expect(standing.length).toBeLessThan(layout.props.length);
    expect(statics).toHaveLength(standing.length + layout.walls.length);
    expect(new Set(statics.map((s) => s.id)).size).toBe(statics.length);
    const back = statics.find((s) => s.kind === "wall" && s.id.startsWith("wall:gy:0:0"))!;
    expect([back.facing, back.w, back.d]).toEqual([0, 1, 0.15]);
    const side = statics.find((s) => s.kind === "wall" && s.id.startsWith("wall:gx:0:0"))!;
    expect([side.facing, side.w, side.d]).toEqual([90, 0.15, 1]);
  });

  it("uses each prop's own facing, else facing 0", () => {
    const layout = buildLayout(4);
    const byId = new Map(layout.props.map((p) => [p.id, p]));
    const props = buildStatics(layout).filter((s) => s.kind === "prop");
    for (const s of props) {
      const p = byId.get(s.id)!;
      expect(s.facing).toBe(p.facing ?? 0);
    }
    // Both kinds of entry occur: turned props and props left at the default.
    expect(props.some((s) => byId.get(s.id)!.facing !== undefined)).toBe(true);
    expect(props.some((s) => byId.get(s.id)!.facing === undefined)).toBe(true);
  });
});

describe("agents merged into the statics", () => {
  const layout = buildLayout(20);
  const statics = buildStatics(layout);
  const index = (order: { id: string }[], id: string) => order.findIndex((o) => o.id === id);

  it("draws an agent in front of its own seat and behind the desk in front of it", () => {
    const slot = layout.zones.workstation.slots[4];
    const c = tileCentre(slot.tx, slot.ty);
    const order = mergeDrawables(statics, [agentItem(pose("a", c.gx, c.gy))]);
    expect(index(order, "a")).toBeGreaterThan(index(order, `workstation:4:chair`));
    // The next row's desk is nearer the camera and draws over the agent's back.
    expect(index(order, "a")).toBeLessThan(index(order, `workstation:7:desk`));
  });

  it("puts an agent standing behind a shelf before it", () => {
    const shelf = layout.props.find((p) => p.kind === "shelf" && p.index === 4)!;
    const order = mergeDrawables(statics, [agentItem(pose("a", shelf.tx + 0.5, shelf.ty - 0.6))]);
    expect(index(order, "a")).toBeLessThan(index(order, shelf.id));
  });

  it("honours every order the footprints force, between agents and statics and between agents, at random walkable positions", { timeout: 30_000 }, () => {
    const rand = mulberry32(7);
    const tiles = [...layout.walkable].map((k) => ({ tx: Math.floor(k / 65536), ty: k % 65536 }));
    for (let round = 0; round < 40; round++) {
      const agents = Array.from({ length: 20 }, (_, i) => {
        const t = tiles[Math.floor(rand() * tiles.length)];
        return agentItem(pose(`agent-${round}-${i}`, t.tx + 0.5, t.ty + 0.5));
      });
      const merged = mergeDrawables(statics, agents);
      expect(merged).toHaveLength(statics.length + agents.length);
      const rank = new Map(merged.map((d, i) => [d.id, i]));
      for (const a of agents) {
        for (const other of [...statics, ...agents.filter((x) => x !== a)]) {
          const verdict = drawVerdict(a, other);
          if (verdict !== 0) expect(Math.sign(rank.get(other.id)! - rank.get(a.id)!), `${a.id} vs ${other.id}`).toBe(-verdict);
        }
      }
    }
  });
});

describe("agentHitBounds", () => {
  it("keeps the sprite's size at native scale and a usable click target when the scene is scaled far down", () => {
    // The 2D placeholder by default; the atlas character is wider and its head reaches about 1.78 m (155.88 px/m of height).
    expect(agentHitBounds(1)).toMatchObject({ left: -26, right: 26 });
    expect(agentHitBounds(1).top).toBeCloseTo(-(1.2 * 155.88 + 8), 0);
    expect(agentHitBounds(1, true)).toMatchObject({ left: -40, right: 40 });
    expect(agentHitBounds(1, true).top).toBeCloseTo(-(1.78 * 155.88 + 8), 0);
    for (const scale of [0.5, 0.106, 0.044]) {
      const b = agentHitBounds(scale);
      expect((b.right - b.left) * scale).toBeGreaterThanOrEqual(24 - 1e-9);
      expect((b.bottom - b.top) * scale).toBeGreaterThanOrEqual(36 - 1e-9);
    }
    expect(agentHitBounds(0).left).toBeLessThan(0);
  });
});

describe("mergeDrawables", () => {
  it("returns the sorted items unchanged with no movers, and keeps their order with movers added", () => {
    const items = sortDrawables([
      { id: "back", gx: 1, gy: 1, w: 1, d: 1 },
      { id: "front", gx: 5, gy: 5, w: 1, d: 1 },
    ]);
    expect(mergeDrawables(items, []).map((d) => d.id)).toEqual(["back", "front"]);
    const merged = mergeDrawables(items, [{ id: "mid", gx: 3, gy: 3, w: 0.4, d: 0.4 }]);
    expect(merged.map((d) => d.id)).toEqual(["back", "mid", "front"]);
  });

  it("orders movers among themselves back to front", () => {
    const merged = mergeDrawables([], [
      { id: "near", gx: 4, gy: 4, w: 0.4, d: 0.4 },
      { id: "far", gx: 2, gy: 2, w: 0.4, d: 0.4 },
    ]);
    expect(merged.map((d) => d.id)).toEqual(["far", "near"]);
  });
});

describe("fitScene", () => {
  const { bounds } = buildLayout(20);

  it("fits the floor and the walls above it inside the canvas at several widths, with the same camera at any DPR", () => {
    for (const width of [480, 896, 1400]) {
      const view = fitScene(bounds, width);
      const corners = [
        gridToScreen(bounds.minGx, bounds.maxGy, 0, view.camera),
        gridToScreen(bounds.maxGx, bounds.minGy, 0, view.camera),
        gridToScreen(bounds.maxGx, bounds.maxGy, 0, view.camera),
        gridToScreen(bounds.minGx, bounds.minGy, 2.4, view.camera),
      ];
      for (const c of corners) {
        expect(c.sx).toBeGreaterThanOrEqual(0);
        expect(c.sx).toBeLessThanOrEqual(width);
        expect(c.sy).toBeGreaterThanOrEqual(0);
        expect(c.sy).toBeLessThanOrEqual(view.height);
      }
      expect(view.width).toBe(width);
    }
  });

  it("never draws larger than the art's native scale", () => {
    expect(fitScene(bounds, 100_000).camera.pxPerM).toBe(180);
  });

  it("copes with a zero-width container", () => {
    const view = fitScene(bounds, 0);
    expect(Number.isFinite(view.height)).toBe(true);
    expect(view.camera.pxPerM).toBeGreaterThan(0);
  });
});
