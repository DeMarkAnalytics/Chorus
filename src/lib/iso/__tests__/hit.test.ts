import { describe, expect, it } from "vitest";
import { hitTest, type HitDrawable } from "@/lib/iso/hit";
import { gridToScreen } from "@/lib/iso/projection";

const sprite = { left: -20, top: -90, right: 20, bottom: 0 };
const agent = (id: string, gx: number, gy: number, extra: Partial<HitDrawable> = {}): HitDrawable => ({
  id,
  kind: "agent",
  gx,
  gy,
  w: 0.6,
  d: 0.6,
  sprite,
  ...extra,
});

describe("iso/hit", () => {
  it("returns nothing on empty ground", () => {
    expect(hitTest(0, 5000, [agent("a", 3, 3)])).toEqual([]);
    expect(hitTest(0, 0, [])).toEqual([]);
  });

  it("hits an agent by sprite bounds, above its feet", () => {
    const a = agent("a", 3, 3);
    const base = gridToScreen(3, 3);
    expect(hitTest(base.sx, base.sy - 60, [a])).toEqual([a]);
    expect(hitTest(base.sx + 21, base.sy - 60, [a])).toEqual([]);
    expect(hitTest(base.sx, base.sy - 91, [a])).toEqual([]);
  });

  it("hits by footprint where the sprite does not reach", () => {
    const a = agent("a", 3, 3, { sprite: undefined });
    const base = gridToScreen(3, 3);
    expect(hitTest(base.sx, base.sy, [a])).toEqual([a]);
    const edge = gridToScreen(3.29, 3);
    expect(hitTest(edge.sx, edge.sy, [a])).toEqual([a]);
    const outside = gridToScreen(3.31, 3);
    expect(hitTest(outside.sx, outside.sy, [a])).toEqual([]);
  });

  it("tests a non-square footprint on both axes, at the drawable's height", () => {
    const a = agent("a", 3, 3, { sprite: undefined, w: 1.0, d: 0.2, gz: 0.5 });
    const inside = gridToScreen(3.45, 3.05, 0.5);
    expect(hitTest(inside.sx, inside.sy, [a])).toEqual([a]);
    const longAxisOut = gridToScreen(3.55, 3, 0.5);
    expect(hitTest(longAxisOut.sx, longAxisOut.sy, [a])).toEqual([]);
    const shortAxisOut = gridToScreen(3, 3.15, 0.5);
    expect(hitTest(shortAxisOut.sx, shortAxisOut.sy, [a])).toEqual([]);
    // The same grid point on the floor is not under the raised footprint's screen shape.
    const floor = gridToScreen(3.45, 3.05, 0);
    expect(hitTest(floor.sx, floor.sy, [a])).toEqual([]);
  });

  it("returns every overlapping agent, topmost (drawn last) first", () => {
    const back = agent("back", 3, 3);
    const mid = agent("mid", 3.3, 3.1);
    const front = agent("front", 3.6, 3.4);
    const far = agent("far", 9, 9);
    const p = gridToScreen(3.3, 3.1);
    const hits = hitTest(p.sx, p.sy - 30, [back, far, front, mid]);
    expect(hits.map((h) => h.id)).toEqual(["front", "mid", "back"]);
  });

  it("returns only agents, never props", () => {
    const desk: HitDrawable = { id: "desk", kind: "desk", gx: 3, gy: 3, w: 2, d: 1, sprite: { left: -60, top: -100, right: 60, bottom: 0 } };
    const a = agent("a", 3, 3);
    const base = gridToScreen(3, 3);
    expect(hitTest(base.sx, base.sy - 10, [desk, a]).map((h) => h.id)).toEqual(["a"]);
  });

  it("follows the camera origin and scale", () => {
    const a = agent("a", 3, 3);
    const camera = { pxPerM: 90, originX: 200, originY: 100 };
    const base = gridToScreen(3, 3, 0, camera);
    expect(hitTest(base.sx, base.sy - 40, [a], camera)).toEqual([a]);
    // The sprite halves with the camera scale: 60 px above the feet is outside its 45 px height.
    expect(hitTest(base.sx, base.sy - 60, [a], camera)).toEqual([]);
    // Its half-width halves too: 15 px right of centre is outside the 10 px bound.
    expect(hitTest(base.sx + 9, base.sy - 20, [a], camera)).toEqual([a]);
    expect(hitTest(base.sx + 15, base.sy - 20, [a], camera)).toEqual([]);
  });

  it("hits an agent by its name tag, which sits apart from sprite and footprint", () => {
    const tag = { x: 400, y: 50, w: 60, h: 15 };
    const a = agent("a", 3, 3, { tag });
    expect(hitTest(430, 57, [a])).toEqual([a]);
    expect(hitTest(400, 50, [a])).toEqual([a]);
    expect(hitTest(461, 57, [a])).toEqual([]);
    expect(hitTest(430, 66, [a])).toEqual([]);
    // Without the tag, the same point is empty ground.
    expect(hitTest(430, 57, [agent("a", 3, 3)])).toEqual([]);
  });

  it("puts an agent hit through its tag before one hit through its body, as tags draw above bodies", () => {
    const base = gridToScreen(3, 3);
    // The back agent's tag hangs over the front agent's body.
    const back = agent("back", 2, 2, { tag: { x: base.sx - 30, y: base.sy - 70, w: 60, h: 15 } });
    const front = agent("front", 3, 3);
    expect(hitTest(base.sx, base.sy - 65, [back, front]).map((h) => h.id)).toEqual(["back", "front"]);
  });

  it("orders agents hit through stacked tags topmost (drawn last) first, each once", () => {
    const tag = { x: 0, y: 0, w: 60, h: 15 };
    const back = agent("back", 2, 2, { tag });
    const front = agent("front", 3, 3, { tag });
    expect(hitTest(30, 7, [front, back]).map((h) => h.id)).toEqual(["front", "back"]);
  });

  it("ignores a drawable with neither sprite nor footprint", () => {
    const ghost: HitDrawable = { id: "g", kind: "agent", gx: 1, gy: 1 };
    const p = gridToScreen(1, 1);
    expect(hitTest(p.sx, p.sy, [ghost])).toEqual([]);
  });

  it("moves the sprite's click bounds with the body's lift, up or down, and leaves the footprint on the floor", () => {
    const base = gridToScreen(3, 3);
    const drop = gridToScreen(3, 3, -0.5).sy - base.sy;
    expect(drop).toBeGreaterThan(50);
    const sunk = agent("a", 3, 3, { lift: -0.5, w: 0.2, d: 0.2 });
    // Just under the top of where the sprite would be without the lift: above the sunk sprite now.
    expect(hitTest(base.sx, base.sy - 89, [agent("a", 3, 3, { w: 0.2, d: 0.2 })])).toHaveLength(1);
    expect(hitTest(base.sx, base.sy - 89, [sunk])).toEqual([]);
    expect(hitTest(base.sx, base.sy - 89 + drop, [sunk])).toEqual([sunk]);
    // Below the unlifted sprite's feet, inside the sunk one.
    expect(hitTest(base.sx, base.sy + drop - 1, [sunk])).toEqual([sunk]);
    expect(hitTest(base.sx, base.sy + drop + 1, [sunk])).toEqual([]);
    // The footprint has not moved.
    expect(hitTest(base.sx, base.sy, [{ ...sunk, sprite: undefined }])).toHaveLength(1);
    const raised = agent("a", 3, 3, { lift: 0.5, w: 0.2, d: 0.2 });
    expect(hitTest(base.sx, base.sy - 89 - drop, [raised])).toEqual([raised]);
    // A body lowered onto its seat: the top of the bounds comes down, the bottom stays.
    const sat = agent("a", 3, 3, { sit: 0.5, w: 0.2, d: 0.2 });
    expect(hitTest(base.sx, base.sy - 89, [sat])).toEqual([]);
    expect(hitTest(base.sx, base.sy - 89 + drop, [sat])).toEqual([sat]);
    expect(hitTest(base.sx, base.sy + 1, [sat])).toEqual([sat]);
    expect(hitTest(base.sx, base.sy + drop - 1, [{ ...sat, w: 0, d: 0 }])).toEqual([]);
    // On top of a height that also sorts.
    const both = agent("a", 3, 3, { gz: 0.5, lift: -0.5, w: 0.2, d: 0.2 });
    expect(hitTest(base.sx, base.sy - 89, [both])).toEqual([both]);
  });
});
