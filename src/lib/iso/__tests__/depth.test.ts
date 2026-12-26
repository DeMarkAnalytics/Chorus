import { describe, expect, it } from "vitest";
import { drawVerdict, mergeDrawables, sortDrawables, type Drawable } from "@/lib/iso/depth";

const ids = (list: Drawable[]) => list.map((d) => d.id);

describe("iso/depth", () => {
  it("draws nearer points later (larger gx + gy)", () => {
    const sorted = sortDrawables([
      { id: "near", gx: 5, gy: 5 },
      { id: "far", gx: 1, gy: 1 },
      { id: "mid", gx: 4, gy: 2 },
    ]);
    expect(ids(sorted)).toEqual(["far", "mid", "near"]);
  });

  it("breaks equal distance by height, then id", () => {
    const sorted = sortDrawables([
      { id: "b", gx: 2, gy: 2 },
      { id: "a", gx: 3, gy: 1 },
      { id: "0-high", gx: 1, gy: 3, gz: 1 },
      { id: "c", gx: 4, gy: 0 },
    ]);
    expect(ids(sorted)).toEqual(["a", "b", "c", "0-high"]);
  });

  it("orders a long desk against an agent beside its end by footprint, not centre distance", () => {
    // Desk spans gx 3..7, gy 4.5..5.5 (centre distance 10). The agent at distance 9.7 stands in front of it.
    const desk = { id: "desk", gx: 5, gy: 5, w: 4, d: 1 };
    const inFront = { id: "agent", gx: 3.5, gy: 6.2 };
    expect(ids(sortDrawables([inFront, desk]))).toEqual(["desk", "agent"]);
    // Mirror: an agent behind the desk at greater centre distance than the desk centre is still drawn first.
    const behind = { id: "behind", gx: 6.8, gy: 3.9 };
    expect(behind.gx + behind.gy).toBeGreaterThan(desk.gx + desk.gy);
    expect(ids(sortDrawables([desk, behind]))).toEqual(["behind", "desk"]);
  });

  it("does not let the footprint rule reorder drawables that do not overlap on screen", () => {
    // Diagonal neighbours: x says one order, y the other. The distance key decides.
    const sorted = sortDrawables([
      { id: "p", gx: 6.5, gy: 3.6 },
      { id: "q", gx: 5, gy: 5, w: 2, d: 1 },
    ]);
    expect(ids(sorted)).toEqual(["q", "p"]);
  });

  it("draws the lower of two overlapping footprints first", () => {
    const sorted = sortDrawables([
      { id: "lamp", gx: 2, gy: 2, gz: 0.75, w: 0.4, d: 0.4 },
      { id: "desk", gx: 2, gy: 2, w: 1.2, d: 0.7 },
    ]);
    expect(ids(sorted)).toEqual(["desk", "lamp"]);
  });

  it("lets height decide overlapping footprints even when the centre distance disagrees", () => {
    // The shelf's centre (distance 8) is nearer the back than the big rug's (10), but it rests on the rug.
    const sorted = sortDrawables([
      { id: "shelf", gx: 4, gy: 4, gz: 1, w: 0.5, d: 0.5 },
      { id: "rug", gx: 5, gy: 5, w: 4, d: 4 },
    ]);
    expect(ids(sorted)).toEqual(["rug", "shelf"]);
  });

  it("draws an occupant in front of the seat it stands on, whatever the ids", () => {
    // Same base centre and height; the smaller footprint is the occupant.
    const chair = { id: "workstation:0:chair", gx: 0.5, gy: 1.5, w: 1, d: 1 };
    for (const id of ["a-agent", "zz-agent"]) {
      const agent = { id, gx: 0.5, gy: 1.5, w: 0.6, d: 0.6 };
      expect(ids(sortDrawables([agent, chair]))).toEqual([chair.id, id]);
      expect(ids(sortDrawables([chair, agent]))).toEqual([chair.id, id]);
    }
    expect(ids(sortDrawables([chair, { id: "point", gx: 0.5, gy: 1.5 }]))).toEqual([chair.id, "point"]);
  });

  it("puts a small prop in front of the larger footprint it overlaps even when its centre is nearer the back", () => {
    const rug = { id: "rug", gx: 2, gy: 2, w: 4, d: 4 };
    const plant = { id: "plant", gx: 1, gy: 1, w: 0.5, d: 0.5 };
    expect(plant.gx + plant.gy).toBeLessThan(rug.gx + rug.gy);
    expect(ids(sortDrawables([plant, rug]))).toEqual(["rug", "plant"]);
  });

  it("orders a point marked as one by the centres inside a footprint, and by the footprint outside it", () => {
    // A chair drawn towards the back of where it stands, and a walker on the tile behind it. With its own footprint
    // the walker overlaps the chair and, being the smaller, would be drawn over it.
    const chair = { id: "chair", gx: 6, gy: 7.05, w: 1, d: 1 };
    const walker = { id: "walker", gx: 6.4, gy: 6.5, w: 0.5, d: 0.5 };
    expect(drawVerdict(walker, chair)).toBe(1);
    expect(drawVerdict({ ...walker, point: true }, chair)).toBe(-1);
    expect(drawVerdict(chair, { ...walker, point: true })).toBe(1);
    // Inside the chair's footprint the centres decide: further away than the chair's centre, then nearer.
    const inside = { ...walker, gx: 5.9, gy: 6.9, point: true as const };
    expect(drawVerdict(inside, chair)).toBe(0);
    expect(ids(sortDrawables([chair, inside]))).toEqual(["walker", "chair"]);
    expect(ids(sortDrawables([chair, { ...inside, gy: 7.3 }]))).toEqual(["chair", "walker"]);
    // Height still decides before that, and the stated rule before everything.
    expect(drawVerdict({ ...inside, gz: 1 }, chair)).toBe(1);
    expect(drawVerdict({ ...inside, gy: 7.3, under: "chair" }, chair)).toBe(-1);
  });

  it("draws a point over the footprint it names for as long as it is inside it", () => {
    // A walker on its first step out of a seat that faces the viewer, or its last step into it: behind the seat's
    // centre, where the centres would draw the seat over it.
    const seat = { id: "seat", gx: 6, gy: 7, w: 1, d: 1 };
    const walker = { id: "walker", gx: 6, gy: 6.8, w: 0.4, d: 0.4, point: true as const };
    expect(ids(sortDrawables([seat, walker]))).toEqual(["walker", "seat"]);
    const leaving = { ...walker, over: ["seat"] };
    expect(drawVerdict(leaving, seat)).toBe(1);
    expect(drawVerdict(seat, leaving)).toBe(-1);
    expect(ids(sortDrawables([leaving, seat]))).toEqual(["seat", "walker"]);
    expect(ids(mergeDrawables([seat], [leaving]))).toEqual(["seat", "walker"]);
    // Any other footprint it is inside still goes by the centres. It can name two: the seat it leaves, and the one next
    // to it that it steps into.
    expect(drawVerdict(leaving, { ...seat, id: "other" })).toBe(0);
    expect(drawVerdict({ ...leaving, over: ["seat", "other"] }, { ...seat, id: "other" })).toBe(1);
    // Outside the seat it is behind it like behind any furniture: on the tile at the back, and level with its edge.
    expect(drawVerdict({ ...leaving, gy: 6.3 }, seat)).toBe(-1);
    expect(drawVerdict({ ...leaving, gy: 6.5 }, seat)).toBe(-1);
    // And the rule is a walker's: an agent standing still keeps the order its footprint gives it.
    const standing = { id: "walker", gx: 5.8, gy: 7, w: 1.6, d: 1.6, over: ["seat"] };
    expect(drawVerdict(standing, seat)).toBe(-1);
  });

  it("is independent of input order", () => {
    const list: Drawable[] = [
      { id: "desk", gx: 5, gy: 5, w: 4, d: 1 },
      { id: "a", gx: 3.5, gy: 6.2 },
      { id: "b", gx: 6.8, gy: 3.9 },
      { id: "c", gx: 9, gy: 9 },
      { id: "d", gx: 1, gy: 1 },
      { id: "e", gx: 5, gy: 7, w: 1, d: 1 },
    ];
    const expected = ids(sortDrawables(list));
    for (let shift = 1; shift < list.length; shift++) {
      expect(ids(sortDrawables([...list.slice(shift), ...list.slice(0, shift)]))).toEqual(expected);
    }
    expect(ids(sortDrawables([...list].reverse()))).toEqual(expected);
  });

  it("still orders every drawable once, deterministically, when footprints and heights form a cycle", () => {
    // Found by fuzzing: every one of these must be drawn after another, so none is free to go first.
    const loop: Drawable[] = [
      { id: "a", gx: 2.5, gy: 3, gz: 2, w: 1.5, d: 1.5 },
      { id: "b", gx: 1.5, gy: 2, gz: 2, w: 2, d: 1 },
      { id: "c", gx: 3, gy: 2.5, gz: 1, w: 2.5, d: 2.5 },
      { id: "d", gx: 4.5, gy: 3.5, gz: 0, w: 2, d: 0 },
    ];
    const copy = [...loop];
    const expected = ids(sortDrawables(loop));
    expect([...expected].sort()).toEqual(["a", "b", "c", "d"]);
    expect(loop).toEqual(copy);
    expect(ids(sortDrawables([...loop].reverse()))).toEqual(expected);
    expect(ids(sortDrawables([loop[2], loop[0], loop[3], loop[1]]))).toEqual(expected);
    // The loop is broken at the lowest key (b, distance 3.5), then the rest follow their constraints.
    expect(expected).toEqual(["b", "c", "a", "d"]);
    expect(sortDrawables([])).toEqual([]);
  });

  it("draws a seat over the occupant that names it, whatever the footprints, heights and input order say", () => {
    const chair = { id: "workstation:4:chair", gx: 0.5, gy: 1.5, w: 1, d: 1 };
    // The footprint rule alone puts the smaller occupant in front.
    const plain = { id: "a", gx: 0.5, gy: 1.6, w: 0.4, d: 0.4 };
    expect(ids(sortDrawables([chair, plain]))).toEqual([chair.id, "a"]);
    const under = { ...plain, under: chair.id };
    expect(ids(sortDrawables([chair, under]))).toEqual(["a", chair.id]);
    expect(ids(sortDrawables([under, chair]))).toEqual(["a", chair.id]);
    expect(drawVerdict(under, chair)).toBe(-1);
    expect(drawVerdict(chair, under)).toBe(1);
    // Also for an occupant that would sort as higher, or whose centre is nearer the camera than the seat's.
    expect(ids(sortDrawables([chair, { ...under, gz: 0.2 }]))).toEqual(["a", chair.id]);
    expect(ids(sortDrawables([chair, { ...under, gy: 1.95 }]))).toEqual(["a", chair.id]);
    expect(ids(mergeDrawables([chair], [under]))).toEqual(["a", chair.id]);
  });

  it("applies that rule to the one pair only: the occupant keeps its footprint order against everything else", () => {
    // A bench's front side: the desk is behind the seat, and a neighbour's seat stands two metres along.
    const desk = { id: "desk", gx: 1, gy: 0.5, w: 2, d: 1 };
    const chair = { id: "chair", gx: 0.5, gy: 1.5, w: 1, d: 1 };
    const next = { id: "next", gx: 2.5, gy: 1.5, w: 1, d: 1 };
    const behind = { id: "behind", gx: -0.5, gy: 1.5, w: 1, d: 1 };
    const agent = { id: "a", gx: 0.5, gy: 1.6, w: 0.4, d: 0.4, under: "chair" };
    const neighbour = { id: "b", gx: 2.5, gy: 1.6, w: 0.4, d: 0.4, under: "next" };
    const order = ids(sortDrawables([next, agent, chair, neighbour, desk, behind]));
    const before = (x: string, y: string) => expect(order.indexOf(x), `${x} before ${y}`).toBeLessThan(order.indexOf(y));
    before("desk", "a");
    before("a", "chair");
    before("behind", "a");
    before("a", "next");
    before("chair", "b");
    before("b", "next");
    // Naming a seat that is not in the scene changes nothing.
    const lost = { ...agent, under: "gone" };
    expect(ids(sortDrawables([chair, lost]))).toEqual(["chair", "a"]);
    expect(drawVerdict(lost, desk)).toBe(drawVerdict({ ...agent, under: undefined }, desk));
  });
});
