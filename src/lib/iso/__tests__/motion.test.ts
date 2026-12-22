import { describe, expect, it } from "vitest";
import { buildLayout, navGridFromLayout, tileCentre } from "@/lib/iso/layout";
import { IsoMotion, STEP_MS, TILES_PER_SECOND, type MotionTarget } from "@/lib/iso/motion";
import { MOVES, createNavGrid, tileKey } from "@/lib/iso/path";
import { headingFromGrid } from "@/lib/iso/characters";

const layout = buildLayout(20);
const nav = navGridFromLayout(layout);
const slot = (zone: keyof typeof layout.zones, index: number): MotionTarget => {
  const s = layout.zones[zone].slots[index];
  return { key: "a", tx: s.tx, ty: s.ty, facing: s.facing };
};
const at = (t: MotionTarget) => tileCentre(t.tx, t.ty);

function pose(m: IsoMotion, now: number) {
  return m.poses(now).find((p) => p.key === "a")!;
}

describe("IsoMotion", () => {
  it("places a new agent in its slot with the slot's pose, without walking", () => {
    const m = new IsoMotion();
    const home = slot("workstation", 4);
    m.update([home], nav, 0, false);
    expect(pose(m, 0)).toMatchObject({ ...at(home), facing: home.facing, walking: false });
    expect(m.walking).toBe(false);
  });

  it("walks tile by tile to a new slot at a steady speed, then takes the new slot's pose", () => {
    const m = new IsoMotion();
    const from = slot("workstation", 4);
    const to = slot("arcade", 4);
    m.update([from], nav, 0, false);
    m.update([to], nav, 1000, false);
    expect(m.walking).toBe(true);

    const facings = new Set(MOVES.map((mv) => mv.facing));
    let previous = pose(m, 1000);
    let walked = 0;
    const steps = new Set<number>();
    let walkedAfterOneSecond = 0;
    for (let t = 1000; t < 60_000 && pose(m, t).walking; t += 16) {
      const p = pose(m, t);
      if (t >= 2000 && !walkedAfterOneSecond) walkedAfterOneSecond = walked;
      expect(facings.has(p.facing)).toBe(true);
      expect(nav.isWalkable(Math.floor(p.gx), Math.floor(p.gy))).toBe(true);
      walked += Math.hypot(p.gx - previous.gx, p.gy - previous.gy);
      steps.add(p.step);
      previous = p;
    }
    // The first second of walking covers TILES_PER_SECOND tiles, to within the frame step.
    expect(walkedAfterOneSecond).toBeCloseTo(TILES_PER_SECOND, 1);
    expect(walked).toBeGreaterThan(10);
    expect(steps).toEqual(new Set([0, 1]));
    expect(pose(m, 60_000)).toMatchObject({ ...at(to), facing: to.facing, walking: false });
    expect(m.walking).toBe(false);
  });

  it("holds the start of a walk when the frame clock reads a little before the walk began", () => {
    const m = new IsoMotion();
    const from = slot("workstation", 4);
    m.update([from], nav, 0, false);
    m.update([slot("arcade", 4)], nav, 100, false);
    const early = pose(m, 90);
    expect(early).toMatchObject({ ...at(from), walking: true });
  });

  it("alternates the step on the step interval", () => {
    const m = new IsoMotion();
    m.update([slot("workstation", 4)], nav, 0, false);
    m.update([slot("arcade", 4)], nav, 0, false);
    expect(pose(m, 1).step).toBe(0);
    expect(pose(m, STEP_MS + 1).step).toBe(1);
    expect(pose(m, 2 * STEP_MS + 1).step).toBe(0);
  });

  it("redirects from where the agent stands without a jump", () => {
    const m = new IsoMotion();
    m.update([slot("workstation", 4)], nav, 0, false);
    m.update([slot("arcade", 4)], nav, 0, false);
    const mid = pose(m, 1500);
    m.update([slot("library", 2)], nav, 1500, false);
    const after = pose(m, 1500);
    expect(Math.hypot(after.gx - mid.gx, after.gy - mid.gy)).toBeLessThan(1e-9);
    // The next frames stay within a step's reach of it.
    const soon = pose(m, 1516);
    expect(Math.hypot(soon.gx - mid.gx, soon.gy - mid.gy)).toBeLessThan((16 / 1000) * TILES_PER_SECOND * 1.5);
    expect(pose(m, 120_000)).toMatchObject({ ...at(slot("library", 2)), walking: false });
  });

  it("faces along the direction it is actually moving on every frame of a walk, including a redirect", () => {
    const m = new IsoMotion();
    m.update([slot("workstation", 4)], nav, 0, false);
    m.update([slot("arcade", 4)], nav, 0, false);
    let previous = pose(m, 0);
    const check = (t: number) => {
      const p = pose(m, t);
      if (!p.walking) return false;
      const moved = headingFromGrid(p.gx - previous.gx, p.gy - previous.gy);
      // A frame that crosses a corner moves along two legs; only frames on one leg must match exactly.
      if (moved && Math.hypot(p.gx - previous.gx, p.gy - previous.gy) > 1e-6 && previous.facing === p.facing) expect(p.facing).toBe(moved);
      previous = p;
      return true;
    };
    for (let t = 16; t < 1500; t += 16) check(t);
    m.update([slot("library", 2)], nav, 1500, false);
    for (let t = 1500; t < 120_000 && check(t); t += 16);
  });

  it("snaps straight to the slot under reduced motion", () => {
    const m = new IsoMotion();
    m.update([slot("workstation", 4)], nav, 0, true);
    const to = slot("arcade", 4);
    m.update([to], nav, 10, true);
    expect(pose(m, 10)).toMatchObject({ ...at(to), walking: false });
    expect(m.walking).toBe(false);
  });

  it("leaves a standing agent where it is when the layout grows", () => {
    const m = new IsoMotion();
    const home = slot("library", 5);
    m.update([home], nav, 0, false);
    const bigger = buildLayout(60);
    m.update([home], navGridFromLayout(bigger), 100, false);
    expect(pose(m, 100)).toMatchObject({ ...at(home), walking: false });
  });

  it("keeps a walk going to the same slot when the layout grows underneath it", () => {
    const m = new IsoMotion();
    m.update([slot("workstation", 4)], nav, 0, false);
    const to = slot("arcade", 4);
    m.update([to], nav, 0, false);
    const before = pose(m, 800);
    m.update([to], navGridFromLayout(buildLayout(60)), 800, false);
    const after = pose(m, 800);
    expect(Math.hypot(after.gx - before.gx, after.gy - before.gy)).toBeLessThan(1e-9);
    expect(pose(m, 120_000)).toMatchObject({ ...at(to), walking: false });
  });

  it("routes a walk in flight around a tile the new layout blocks", () => {
    const open = new Set<number>();
    for (let tx = 0; tx < 10; tx++) for (let ty = 0; ty < 2; ty++) open.add(tileKey(tx, ty));
    const blockedTile = (tx: number, ty: number) => tileKey(tx, ty);
    const before = createNavGrid(open, []);
    const after = createNavGrid(new Set([...open].filter((k) => k !== blockedTile(5, 0))), []);
    const m = new IsoMotion();
    m.update([{ key: "a", tx: 0, ty: 0, facing: "se" }], before, 0, false);
    m.update([{ key: "a", tx: 9, ty: 0, facing: "se" }], before, 0, false);
    m.update([{ key: "a", tx: 9, ty: 0, facing: "se" }], after, 700, false);
    for (let t = 700; t < 10_000; t += 16) {
      const p = pose(m, t);
      expect(Math.floor(p.gx) === 5 && Math.floor(p.gy) === 0, `in the blocked tile at ${t} ms`).toBe(false);
    }
    expect(pose(m, 10_000)).toMatchObject({ gx: 9.5, gy: 0.5, walking: false });
  });

  it("drops an agent that is no longer a target", () => {
    const m = new IsoMotion();
    m.update([slot("workstation", 4)], nav, 0, false);
    m.update([], nav, 1, false);
    expect(m.poses(1)).toEqual([]);
  });

  it("snaps when no route exists", () => {
    const m = new IsoMotion();
    m.update([slot("workstation", 4)], nav, 0, false);
    // A target tile inside a desk is not walkable.
    const desk = layout.props.find((p) => p.kind === "desk")!;
    m.update([{ key: "a", tx: desk.tx, ty: desk.ty, facing: "se" }], nav, 10, false);
    expect(pose(m, 10)).toMatchObject({ ...tileCentre(desk.tx, desk.ty), walking: false });
  });
});
