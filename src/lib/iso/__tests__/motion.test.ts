import { describe, expect, it } from "vitest";
import { buildLayout, navGridFromLayout, propDrawable, tileCentre } from "@/lib/iso/layout";
import { IsoMotion, RISE_PER_TILE, STEP_MS, TILES_PER_SECOND, settledPosition, type AgentPose, type MotionTarget } from "@/lib/iso/motion";
import { PLACES } from "@/lib/iso/places";
import { mergeDrawables } from "@/lib/iso/depth";
import { agentItem, buildStatics } from "@/lib/iso/scene";
import { settledPose, targetAt } from "@/lib/iso/__tests__/settled";
import { propArtId } from "@/lib/iso/assets";
import { seatTarget } from "@/lib/iso/targets";
import type { ZoneId } from "@/lib/pixel-scene-layout";
import { MOVES, canMove, createNavGrid, headingFromGrid, tileKey, tileOfKey, type NavGrid } from "@/lib/iso/path";

const layout = buildLayout(20);
const nav = navGridFromLayout(layout);
const slot = (zone: keyof typeof layout.zones, index: number): MotionTarget => {
  const s = layout.zones[zone].slots[index];
  return { key: "a", tx: s.tx, ty: s.ty, facing: s.facing };
};
const at = (t: MotionTarget) => tileCentre(t.tx, t.ty);
const FRAME = 16;
// The furthest an agent moves in one frame.
const STEP = (TILES_PER_SECOND * FRAME) / 1000 + 1e-9;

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

  // Furniture a bigger room adds on floor the smaller room leaves bare, and a walk across it in the smaller room.
  const small = buildLayout(0, 4);
  const grown = buildLayout(0, 5);
  const smallNav = navGridFromLayout(small);
  const grownNav = navGridFromLayout(grown);
  const lands = (kind: string) => grown.props.find((p) => p.kind === kind && p.blocks && small.walkable.has(tileKey(p.tx, p.ty)))!;

  // Whether a wall lies on the way from one tile to a tile next to it, straight or across the corner.
  const walled = (grid: NavGrid, a: { tx: number; ty: number }, b: { tx: number; ty: number }) =>
    a.tx === b.tx || a.ty === b.ty
      ? grid.wallBetween(a.tx, a.ty, b.tx, b.ty)
      : grid.wallBetween(a.tx, a.ty, b.tx, a.ty) || grid.wallBetween(b.tx, a.ty, b.tx, b.ty) || grid.wallBetween(a.tx, a.ty, a.tx, b.ty) || grid.wallBetween(a.tx, b.ty, b.tx, b.ty);

  // Walk from `from` to `to` in the room `before`, let the room grow to `after` at `growAt`, and follow the agent to
  // its place. Returns the furthest it moved in one frame, whether it stepped onto a tile the grown room has no floor
  // on, and whether it went through a wall.
  function growDuring(from: { tx: number; ty: number }, to: { tx: number; ty: number }, growAt: number, before = smallNav, after = grown) {
    const afterNav = after === grown ? grownNav : navGridFromLayout(after);
    const m = new IsoMotion();
    const target = (tile: { tx: number; ty: number }): MotionTarget => ({ key: "a", ...tile, facing: "s" });
    m.update([target(from)], before, 0, false);
    m.update([target(to)], before, 0, false);
    const tileOf = (p: AgentPose) => ({ tx: Math.floor(p.gx), ty: Math.floor(p.gy) });
    const onFloor = (p: AgentPose) => after.walkable.has(tileKey(Math.floor(p.gx), Math.floor(p.gy)));
    let previous = pose(m, 0);
    for (let t = 16; t <= growAt; t += 16) previous = pose(m, t);
    m.update([target(to)], afterNav, growAt, false);
    let furthest = 0;
    let stepsOn = false;
    let throughWall = false;
    let wasOnFloor = onFloor(previous);
    for (let t = growAt; t < growAt + 60_000; t += 16) {
      const p = pose(m, t);
      furthest = Math.max(furthest, Math.hypot(p.gx - previous.gx, p.gy - previous.gy));
      if (wasOnFloor && !onFloor(p)) stepsOn = true;
      if (walled(afterNav, tileOf(previous), tileOf(p))) throughWall = true;
      wasOnFloor = onFloor(p);
      previous = p;
      if (!p.walking) break;
    }
    expect(previous, `grown at ${growAt} ms`).toMatchObject({ ...tileCentre(to.tx, to.ty), walking: false });
    return { furthest, stepsOn, throughWall };
  }

  it("turns back without a jump when the room grows and a new arcade cabinet lands on the tile it is about to step on", () => {
    const cabinet = lands("arcade");
    expect(cabinet.id).toBe("arcade:4:arcade");
    const from = { tx: cabinet.tx, ty: cabinet.ty - 1 };
    const to = { tx: cabinet.tx, ty: cabinet.ty + 1 };
    // Straight across the cabinet's tile, 667 ms in the small room. The room grows at each frame of that walk: before
    // the agent is on the cabinet's tile, while it is, and once it is walking off it.
    for (let growAt = 16; growAt < 660; growAt += 16) {
      const { furthest, stepsOn } = growDuring(from, to, growAt);
      expect(furthest, `grown at ${growAt} ms`).toBeLessThanOrEqual(STEP);
      // Not yet on the cabinet's tile when it lands, it never steps onto it. On it, it walks off and stays off.
      expect(stepsOn, `grown at ${growAt} ms`).toBe(false);
    }
  });

  it("walks off new furniture without a jump when a new desk lands on both tiles of the step it is on", () => {
    const desk = lands("desk");
    expect([desk.id, desk.w, desk.d]).toEqual(["workstation:4:desk", 2, 1]);
    expect(small.walkable.has(tileKey(desk.tx + 1, desk.ty))).toBe(true);
    const from = { tx: desk.tx - 1, ty: desk.ty };
    const to = { tx: desk.tx + 2, ty: desk.ty };
    // Along the row the desk lands on: from 333 to 667 ms the agent is between the centres of the desk's two tiles.
    for (let growAt = 16; growAt < 1000; growAt += 16) {
      const { furthest, stepsOn } = growDuring(from, to, growAt);
      expect(furthest, `grown at ${growAt} ms`).toBeLessThanOrEqual(STEP);
      // Not yet on the desk's tiles when it lands, it never steps onto them. On them, it walks off and stays off.
      expect(stepsOn, `grown at ${growAt} ms`).toBe(false);
    }
  });

  it("steps off new furniture by a step a walk may take, not through the wall next to it", () => {
    // From 11 to 16 slots a zone, desks land on (13,12) and (13,13), beside the half wall to the waiting area. The
    // nearest floor in a straight line is on the other side of that wall.
    const before = buildLayout(0, 11);
    const after = buildLayout(0, 16);
    const from = { tx: 13, ty: 11 };
    const to = { tx: 13, ty: 15 };
    for (const tile of [from, to, { tx: 13, ty: 12 }, { tx: 13, ty: 13 }]) expect(before.walkable.has(tileKey(tile.tx, tile.ty))).toBe(true);
    for (const tile of [{ tx: 13, ty: 12 }, { tx: 13, ty: 13 }]) expect(after.walkable.has(tileKey(tile.tx, tile.ty))).toBe(false);
    expect(navGridFromLayout(after).wallBetween(13, 13, 14, 13)).toBe(true);
    for (let growAt = 16; growAt < 1340; growAt += 16) {
      const { furthest, stepsOn, throughWall } = growDuring(from, to, growAt, navGridFromLayout(before), after);
      expect(furthest, `grown at ${growAt} ms`).toBeLessThanOrEqual(STEP);
      expect(stepsOn, `grown at ${growAt} ms`).toBe(false);
      expect(throughWall, `grown at ${growAt} ms`).toBe(false);
    }
  });

  it("walks off a tile furniture has landed on when it is sent to a new place from there, and snaps only with no step to floor", () => {
    const open = new Set<number>();
    for (let tx = 0; tx < 10; tx++) for (let ty = 0; ty < 6; ty++) open.add(tileKey(tx, ty));
    const before = createNavGrid(open, []);
    // Furniture two tiles wide lands under the agent, with a wall along its far side.
    const landed = new Set([...open].filter((k) => !(tileOfKey(k).ty === 3 && (tileOfKey(k).tx === 4 || tileOfKey(k).tx === 5))));
    const after = createNavGrid(landed, [{ tx: 4, ty: 3, edge: "gy" }]);
    const m = new IsoMotion();
    m.update([{ key: "a", tx: 4, ty: 3, facing: "se" }], before, 0, false);
    m.update([{ key: "a", tx: 9, ty: 1, facing: "se" }], after, 0, false);
    expect(m.walking).toBe(true);
    let previous = pose(m, 0);
    const tiles = new Set<string>();
    for (let t = 16; pose(m, t).walking; t += 16) {
      const p = pose(m, t);
      expect(Math.hypot(p.gx - previous.gx, p.gy - previous.gy), `step at ${t} ms`).toBeLessThanOrEqual(STEP);
      expect(walled(after, { tx: Math.floor(previous.gx), ty: Math.floor(previous.gy) }, { tx: Math.floor(p.gx), ty: Math.floor(p.gy) }), `wall at ${t} ms`).toBe(false);
      tiles.add(`${Math.floor(p.gx)},${Math.floor(p.gy)}`);
      previous = p;
    }
    // Off the furniture to the side that has no wall, though its place lies the other way.
    expect(tiles.has("4,4")).toBe(true);
    expect(tiles.has("4,2")).toBe(false);
    expect(pose(m, 60_000)).toMatchObject({ gx: 9.5, gy: 1.5, walking: false });
    // Furniture all around: no step a walk may take leads to floor, so it is put in its place.
    const boxed = new Set([...open].filter((k) => Math.abs(tileOfKey(k).tx - 4) > 1 || Math.abs(tileOfKey(k).ty - 3) > 1));
    const stuck = new IsoMotion();
    stuck.update([{ key: "a", tx: 4, ty: 3, facing: "se" }], before, 0, false);
    stuck.update([{ key: "a", tx: 9, ty: 3, facing: "se" }], createNavGrid(boxed, []), 0, false);
    expect(pose(stuck, 0)).toMatchObject({ gx: 9.5, gy: 3.5, walking: false });
  });

  it("has a step to floor from every tile that furniture lands on when a room grows", () => {
    // Every size from 4 to 20 slots a zone and eight larger ones, each grown to each larger size.
    const sizes = [...Array.from({ length: 17 }, (_, i) => i + 4), 24, 28, 32, 40, 48, 60, 100, 250];
    const rooms = new Map(sizes.map((size) => [size, buildLayout(0, size)]));
    let tiles = 0;
    for (const from of sizes) {
      const before = rooms.get(from)!;
      for (const to of sizes) {
        if (to <= from) continue;
        const after = rooms.get(to)!;
        const afterNav = navGridFromLayout(after);
        for (const key of before.walkable) {
          if (after.walkable.has(key)) continue;
          const { tx, ty } = tileOfKey(key);
          expect(MOVES.some(({ dx, dy }) => canMove(afterNav, tx, ty, dx, dy)), `${tx},${ty} from ${from} to ${to}`).toBe(true);
          tiles++;
        }
      }
    }
    expect(tiles).toBeGreaterThan(1000);
  });

  it("tells the tile a settled agent is on, and the tiles a walker has yet to leave", () => {
    const m = new IsoMotion();
    const from = slot("workstation", 4);
    const to = slot("arcade", 4);
    expect(m.route("a")).toBeUndefined();
    m.update([from], nav, 0, false);
    expect(m.route("a")).toEqual({ settled: true, tiles: [{ tx: from.tx, ty: from.ty }] });

    m.update([to], nav, 0, false);
    const whole = m.route("a")!;
    expect(whole.settled).toBe(false);
    expect(whole.tiles[0]).toEqual({ tx: from.tx, ty: from.ty });
    expect(whole.tiles.at(-1)).toEqual({ tx: to.tx, ty: to.ty });
    // Each step is to a neighbouring tile, or stays on the tile (the legs out of and into a place).
    for (let i = 1; i < whole.tiles.length; i++) {
      expect(Math.max(Math.abs(whole.tiles[i].tx - whole.tiles[i - 1].tx), Math.abs(whole.tiles[i].ty - whole.tiles[i - 1].ty))).toBeLessThanOrEqual(1);
    }
    // On the way, the first tile is always the one the agent is on or is just walking off, and the list only shrinks.
    let left = whole.tiles.length;
    for (let t = 16; pose(m, t).walking; t += 16) {
      const p = pose(m, t);
      const route = m.route("a")!;
      expect(route.tiles.length).toBeLessThanOrEqual(left);
      left = route.tiles.length;
      expect(route.tiles.slice(0, 2).some((tile) => tile.tx === Math.floor(p.gx) && tile.ty === Math.floor(p.gy)), `at ${t} ms`).toBe(true);
    }
    expect(left).toBeLessThan(whole.tiles.length);
    expect(m.route("a")).toEqual({ settled: true, tiles: [{ tx: to.tx, ty: to.ty }] });
  });

  it("still counts the tile a redirected walker is walking off", () => {
    const m = new IsoMotion();
    const from = slot("workstation", 4);
    m.update([from], nav, 0, false);
    m.update([slot("arcade", 4)], nav, 0, false);
    // Half a second in, between two tile centres: turned round, it has not left the tile behind it.
    pose(m, 500);
    const [behind] = m.route("a")!.tiles;
    m.update([from], nav, 500, false);
    expect(m.route("a")!.tiles[0]).toEqual(behind);
    expect(m.route("a")!.tiles.at(-1)).toEqual({ tx: from.tx, ty: from.ty });
  });

  it("says whether every agent is on, and bound across, only tiles of a given floor", () => {
    const m = new IsoMotion();
    const big = buildLayout(60);
    const bigNav = navGridFromLayout(big);
    const far = big.zones.workstation.slots.at(-1)!;
    expect(layout.walkable.has(tileKey(far.tx, far.ty))).toBe(false);
    expect(m.within(layout.walkable)).toBe(true);
    m.update([{ key: "a", tx: far.tx, ty: far.ty, facing: far.facing }, { ...slot("library", 0), key: "b" }], bigNav, 0, false);
    expect(m.within(big.walkable)).toBe(true);
    expect(m.within(layout.walkable)).toBe(false);
    // Sent to a slot of the small room: outside it until the walk has left the part only the big room has.
    m.update([{ ...slot("workstation", 4), key: "a" }, { ...slot("library", 0), key: "b" }], bigNav, 0, false);
    expect(m.within(layout.walkable)).toBe(false);
    let inside = 0;
    for (let t = 16; pose(m, t).walking; t += 16) {
      const p = pose(m, t);
      if (m.within(layout.walkable)) {
        inside++;
        expect(layout.walkable.has(tileKey(Math.floor(p.gx), Math.floor(p.gy))), `at ${t} ms`).toBe(true);
      } else {
        expect(inside, `back outside at ${t} ms`).toBe(0);
      }
    }
    expect(inside).toBeGreaterThan(0);
    expect(m.within(layout.walkable)).toBe(true);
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

describe("IsoMotion and the places of other agents (FR-12)", () => {
  const floor = (w: number, h: number) => {
    const open = new Set<number>();
    for (let tx = 0; tx < w; tx++) for (let ty = 0; ty < h; ty++) open.add(tileKey(tx, ty));
    return createNavGrid(open, []);
  };
  const at = (key: string, tx: number, ty: number): MotionTarget => ({ key, tx, ty, facing: "se" });
  const route = (m: IsoMotion, key: string) => m.route(key)!.tiles.map((t) => `${t.tx},${t.ty}`);
  const of = (m: IsoMotion, key: string, now: number) => m.poses(now).find((p) => p.key === key)!;
  // The nearest "a" comes to "b" until it has arrived, in tiles.
  const nearest = (m: IsoMotion, from: number) => {
    let least = Infinity;
    for (let t = from; t < from + 20_000 && of(m, "a", t).walking; t += 16) {
      const a = of(m, "a", t);
      const b = of(m, "b", t);
      least = Math.min(least, Math.hypot(a.gx - b.gx, a.gy - b.gy));
    }
    return least;
  };

  it("goes around the tile another agent is settled on, where the floor has a way around", () => {
    const m = new IsoMotion();
    const wide = floor(9, 3);
    m.update([at("a", 0, 1), at("b", 4, 1)], wide, 0, false);
    m.update([at("a", 8, 1), at("b", 4, 1)], wide, 0, false);
    expect(route(m, "a")).not.toContain("4,1");
    // It passes on the next tile, cutting its corner at most: never nearer than a diagonal step passes a tile centre.
    expect(nearest(m, 0)).toBeGreaterThan(0.7);
    expect(of(m, "a", 20_000)).toMatchObject({ gx: 8.5, gy: 1.5, walking: false });
    // The same walk with nobody there goes straight through that tile.
    const alone = new IsoMotion();
    alone.update([at("a", 0, 1)], wide, 0, false);
    alone.update([at("a", 8, 1)], wide, 0, false);
    expect(route(alone, "a")).toContain("4,1");
  });

  it("goes around the place another agent is still on its way to", () => {
    const m = new IsoMotion();
    const wide = floor(9, 3);
    m.update([at("a", 0, 1), at("b", 8, 2)], wide, 0, false);
    m.update([at("a", 8, 1), at("b", 4, 1)], wide, 0, false);
    expect(m.route("b")!.settled).toBe(false);
    expect(route(m, "a")).not.toContain("4,1");
  });

  it("goes through, and still arrives, where the floor has no way around", () => {
    const m = new IsoMotion();
    const narrow = floor(9, 1);
    m.update([at("a", 0, 0), at("b", 4, 0)], narrow, 0, false);
    m.update([at("a", 8, 0), at("b", 4, 0)], narrow, 0, false);
    expect(route(m, "a")).toContain("4,0");
    expect(nearest(m, 0)).toBeLessThan(0.1);
    expect(of(m, "a", 20_000)).toMatchObject({ gx: 8.5, gy: 0.5, walking: false });
  });

  it("walks off a tile that has become another agent's place, and onto its own place: neither costs it the walk", () => {
    const m = new IsoMotion();
    const wide = floor(9, 3);
    m.update([at("a", 0, 1), at("b", 8, 1)], wide, 0, false);
    // The two swap places: each starts on the tile the other is given, and ends on a tile that is a place.
    m.update([at("a", 8, 1), at("b", 0, 1)], wide, 0, false);
    for (const [key, from, to] of [["a", "0,1", "8,1"], ["b", "8,1", "0,1"]]) {
      expect(m.route(key)!.settled, key).toBe(false);
      expect(route(m, key)[0]).toBe(from);
      expect(route(m, key).at(-1)).toBe(to);
      expect(route(m, key).length).toBeGreaterThanOrEqual(9);
    }
    // They walk the whole way: a second in, each is three tiles from where it started.
    expect(of(m, "a", 1000)).toMatchObject({ walking: true });
    expect(of(m, "a", 1000).gx).toBeCloseTo(3.5, 1);
    expect(of(m, "b", 1000).gx).toBeCloseTo(5.5, 1);
    expect(of(m, "a", 20_000)).toMatchObject({ gx: 8.5, gy: 1.5, walking: false });
    expect(of(m, "b", 20_000)).toMatchObject({ gx: 0.5, gy: 1.5, walking: false });
  });

  it("plans a walk again, without a jump, when another agent takes a place on the rest of its path", () => {
    const m = new IsoMotion();
    const wide = floor(9, 3);
    m.update([at("a", 0, 1), at("b", 6, 2)], wide, 0, false);
    m.update([at("a", 8, 1), at("b", 6, 2)], wide, 0, false);
    expect(route(m, "a")).toContain("6,1");
    const before = of(m, "a", 500);
    m.update([at("a", 8, 1), at("b", 6, 1)], wide, 500, false);
    expect(route(m, "a")).not.toContain("6,1");
    const after = of(m, "a", 500);
    expect(Math.hypot(after.gx - before.gx, after.gy - before.gy)).toBeLessThan(1e-9);
    const soon = of(m, "a", 516);
    expect(Math.hypot(soon.gx - before.gx, soon.gy - before.gy)).toBeLessThan((16 / 1000) * TILES_PER_SECOND * 1.5);
    expect(nearest(m, 2_000)).toBeGreaterThan(0.7);
    expect(of(m, "a", 20_000)).toMatchObject({ gx: 8.5, gy: 1.5, walking: false });
  });

  it("finishes the tile step it is on when that tile is the one taken", () => {
    const m = new IsoMotion();
    const wide = floor(9, 3);
    m.update([at("a", 0, 1), at("b", 8, 2)], wide, 0, false);
    m.update([at("a", 8, 1), at("b", 8, 2)], wide, 0, false);
    // Half a second in, it is between the centres of (1, 1) and (2, 1).
    of(m, "a", 500);
    expect(route(m, "a").slice(0, 2)).toEqual(["1,1", "2,1"]);
    m.update([at("a", 8, 1), at("b", 2, 1)], wide, 500, false);
    expect(route(m, "a").slice(0, 2)).toEqual(["1,1", "2,1"]);
    expect(of(m, "a", 20_000)).toMatchObject({ gx: 8.5, gy: 1.5, walking: false });
  });

  // A wall across a room with two doorways, at (3, 0) and (3, 2).
  const twoDoors = () => {
    const open = new Set<number>();
    for (let tx = 0; tx < 7; tx++) for (let ty = 0; ty < 3; ty++) if (tx !== 3 || ty !== 1) open.add(tileKey(tx, ty));
    return createNavGrid(open, []);
  };

  it("crosses the place an agent is still walking to, not a settled agent, where both ways have one", () => {
    const m = new IsoMotion();
    const doors = twoDoors();
    m.update([at("a", 0, 0), at("b", 3, 0), at("c", 6, 2)], doors, 0, false);
    // "c" sets off for the far doorway; the near one has "b" in it.
    m.update([at("a", 6, 0), at("b", 3, 0), at("c", 3, 2)], doors, 0, false);
    expect(m.route("c")!.settled).toBe(false);
    expect(route(m, "a")).toContain("3,2");
    expect(route(m, "a")).not.toContain("3,0");
    // With "c" settled in the far doorway too, the walk takes the near one: it is shorter, and no way is free.
    const both = new IsoMotion();
    both.update([at("a", 0, 0), at("b", 3, 0), at("c", 3, 2)], doors, 0, false);
    both.update([at("a", 6, 0), at("b", 3, 0), at("c", 3, 2)], doors, 0, false);
    expect(route(both, "a")).toContain("3,0");
    expect(of(both, "a", 20_000)).toMatchObject({ gx: 6.5, gy: 0.5, walking: false });
  });

  it("goes on with its walk when the places are given out again and there is no better way", () => {
    // A corridor one tile wide with "b" in the middle: the places are given out on every frame, unchanged.
    const narrow = floor(9, 1);
    const run = (again: boolean) => {
      const m = new IsoMotion();
      m.update([at("a", 0, 0), at("b", 4, 0)], narrow, 0, false);
      m.update([at("a", 8, 0), at("b", 4, 0)], narrow, 0, false);
      const steps = new Set<number>();
      let t = 0;
      for (; t < 10_000 && of(m, "a", t).walking; t += 16) {
        steps.add(of(m, "a", t).step);
        if (again) m.update([at("a", 8, 0), at("b", 4, 0)], narrow, t + 16, false);
      }
      return { arrived: t, steps: steps.size };
    };
    const once = run(false);
    expect(once.arrived).toBeGreaterThan(2_600);
    expect(once.arrived).toBeLessThan(2_800);
    // The same walk, to the frame, and the step still alternates.
    expect(run(true)).toEqual(once);
    expect(once.steps).toBe(2);
  });

  it("does not plan a walk again that crosses nobody's place", () => {
    // A floor with a way around "b": a frame after the places were given out again, the walk that was planned
    // around "b" is where the untouched walk is.
    const wide = floor(9, 3);
    const around = (again: boolean) => {
      const m = new IsoMotion();
      m.update([at("a", 0, 1), at("b", 4, 1)], wide, 0, false);
      m.update([at("a", 8, 1), at("b", 4, 1)], wide, 0, false);
      of(m, "a", 300);
      if (again) m.update([at("a", 8, 1), at("b", 4, 1)], wide, 316, false);
      return { route: route(m, "a"), pose: of(m, "a", 316) };
    };
    expect(around(false).route).not.toContain("4,1");
    expect(around(false).pose.walking).toBe(true);
    expect(around(true)).toEqual(around(false));
  });

  it("counts an agent that has just appeared as settled, and one that is walking back to its place as on its way", () => {
    // "b" appears in the near doorway in the update that sends "a" off; "c" is still on its way to the far one.
    const fresh = new IsoMotion();
    const doors = twoDoors();
    fresh.update([at("a", 0, 0), at("c", 6, 2)], doors, 0, false);
    fresh.update([at("a", 6, 0), at("b", 3, 0), at("c", 3, 2)], doors, 0, false);
    expect(route(fresh, "a")).toContain("3,2");
    expect(route(fresh, "a")).not.toContain("3,0");

    // "c" has left the far doorway and is two tiles off when it is sent back; "b" sits in the near one.
    const back = new IsoMotion();
    back.update([at("a", 0, 0), at("b", 3, 0), at("c", 3, 2)], doors, 0, false);
    back.update([at("a", 0, 0), at("b", 3, 0), at("c", 6, 2)], doors, 0, false);
    expect(of(back, "c", 700).gx).toBeGreaterThan(5);
    back.update([at("a", 6, 0), at("b", 3, 0), at("c", 3, 2)], doors, 700, false);
    expect(back.route("c")!.settled).toBe(false);
    expect(route(back, "a")).toContain("3,2");
    expect(route(back, "a")).not.toContain("3,0");
  });

  it("takes a way that opens while it is on a walk through a settled agent", () => {
    const m = new IsoMotion();
    const doors = twoDoors();
    m.update([at("a", 0, 0), at("b", 3, 0), at("c", 3, 2)], doors, 0, false);
    m.update([at("a", 6, 0), at("b", 3, 0), at("c", 3, 2)], doors, 0, false);
    expect(route(m, "a")).toContain("3,0");
    // A third of a second in, "c" leaves its doorway.
    const before = of(m, "a", 300);
    m.update([at("a", 6, 0), at("b", 3, 0), at("c", 6, 2)], doors, 300, false);
    expect(route(m, "a")).not.toContain("3,0");
    expect(route(m, "a")).toContain("3,2");
    const after = of(m, "a", 300);
    expect(Math.hypot(after.gx - before.gx, after.gy - before.gy)).toBeLessThan(1e-9);
    expect(nearest(m, 300)).toBeGreaterThan(0.7);
    expect(of(m, "a", 20_000)).toMatchObject({ gx: 6.5, gy: 0.5, walking: false });
  });

  it("uses the other way into the waiting area when an agent sits in one, and walks past one when agents sit in both", () => {
    const stools = layout.zones.waiting.slots;
    const tile = (i: number) => `${stools[i].tx},${stools[i].ty}`;
    const start = layout.zones.workstation.slots[0];
    const inside = stools[4];
    const walk = (sitting: number[]) => {
      const m = new IsoMotion();
      const others = sitting.map((i) => at(`s${i}`, stools[i].tx, stools[i].ty));
      m.update([at("a", start.tx, start.ty), ...others], nav, 0, false);
      m.update([at("a", inside.tx, inside.ty), ...others], nav, 0, false);
      const tiles = route(m, "a");
      expect(of(m, "a", 60_000)).toMatchObject({ ...tileCentre(inside.tx, inside.ty), walking: false });
      return tiles;
    };
    expect(walk([0])).not.toContain(tile(0));
    expect(walk([0])).toContain(tile(2));
    expect(walk([2])).not.toContain(tile(2));
    expect(walk([2])).toContain(tile(0));
    // The tiles of stools 0 and 2 are the only ways in: with both taken the walk crosses one of them, and arrives.
    const both = walk([0, 2]);
    expect([tile(0), tile(2)].filter((t) => both.includes(t))).toHaveLength(1);
  });
});

describe("IsoMotion with places", () => {
  // The most an agent's height changes in one frame: the deepest seat over the shortest leg.
  const RISE = 0.12 * (STEP / 0.5);
  const place = (zone: ZoneId, home: number) => targetAt(layout, zone, home);
  const statics = buildStatics(layout);
  const props = new Map(layout.props.map((p) => [p.id, p]));
  // The place of a waiting agent in a library seat or on a stool.
  const waitingIn = (zone: ZoneId, home: number) => {
    const seat = layout.zones[zone].slots[home];
    return seatTarget("a", seat, props.get(seat.prop!), true);
  };
  // Whether the agent is inside a prop's footprint, and whether it is drawn in front of the prop.
  const onProp = (p: AgentPose, id: string) => {
    const drawn = propDrawable(props.get(id)!);
    return Math.abs(p.gx - drawn.gx) < 0.5 && Math.abs(p.gy - drawn.gy) < 0.5;
  };
  const drawnOver = (p: AgentPose, id: string) => {
    const order = mergeDrawables(statics, [agentItem(p)]).map((d) => d.id);
    return order.indexOf("a") > order.indexOf(id);
  };
  const places: [ZoneId, number][] = [["workstation", 0], ["workstation", 4], ["library", 0], ["library", 1], ["library", 3], ["waiting", 0], ["waiting", 3], ["arcade", 4], ["whiteboard", 1]];

  // Run the walk in flight to its end, checking every frame against the one before.
  function run(m: IsoMotion, from: number, last: AgentPose, each?: (p: AgentPose) => void): { pose: AgentPose; frames: number } {
    let previous = last;
    let frames = 0;
    for (let t = from; t < from + 120_000; t += FRAME) {
      const p = pose(m, t);
      expect(Math.hypot(p.gx - previous.gx, p.gy - previous.gy), `step at ${t} ms`).toBeLessThanOrEqual(STEP);
      expect(Math.abs(p.gz - previous.gz), `rise at ${t} ms`).toBeLessThanOrEqual(RISE);
      previous = p;
      if (!p.walking) break;
      each?.(p);
      frames++;
    }
    return { pose: previous, frames };
  }

  it("settles a new agent in its place: off the tile centre, lowered into a seat, under a seat that has its back to the viewer", () => {
    for (const [zone, home] of places) {
      const m = new IsoMotion();
      const target = place(zone, home);
      m.update([target], nav, 0, false);
      expect(pose(m, 0), `${zone} ${home}`).toEqual(settledPose(target));
      expect(m.walking).toBe(false);
    }
    // The places differ from the tile centre, each in its own way.
    expect(settledPosition(place("library", 1)).gz).toBeLessThan(0);
    const seat = place("workstation", 4);
    expect(seat.under).toBe("workstation:4:chair");
    // In the chair, which is drawn at the middle of its desk and not on the tile's centre, and lowered onto its seat.
    const chair = propDrawable(layout.props.find((p) => p.id === seat.under)!);
    expect(settledPosition(seat)).toEqual({ gx: chair.gx, gy: chair.gy, gz: 0 });
    expect(seat.sit).toBe(PLACES["chair-a"].sit);
    expect(settledPose(seat).sit).toBe(seat.sit);
    // Seated only: on the way to another chair the walker carries no seat depth.
    const m = new IsoMotion();
    m.update([seat], nav, 0, false);
    expect(pose(m, 0).sit).toBe(seat.sit);
    m.update([place("workstation", 0)], nav, 0, false);
    expect(pose(m, 200)).toMatchObject({ walking: true });
    expect(pose(m, 200).sit).toBeUndefined();
    expect(chair.gx).not.toBe(at(seat).gx);
    expect(settledPosition(place("arcade", 4)).gy).toBeLessThan(at(place("arcade", 4)).gy);
  });

  it("walks from place to place without a jump at either end, on the floor and as a walker in between", () => {
    let floor = 0;
    // Each place as the start of two walks and the end of two others: every kind of place at both ends.
    for (const [i, [fromZone, fromHome]] of places.entries()) {
      for (const [toZone, toHome] of [places[(i + 1) % places.length], places[(i + 4) % places.length]]) {
        const m = new IsoMotion();
        const from = place(fromZone, fromHome);
        const to = place(toZone, toHome);
        m.update([from], nav, 0, false);
        const start = pose(m, 0);
        m.update([to], nav, 0, false);
        expect(m.walking, `${fromZone} ${fromHome} to ${toZone} ${toHome}`).toBe(true);
        const a = settledPosition(from);
        const b = settledPosition(to);
        const end = run(m, 0, start, (p) => {
          // A walking agent has no place: no clip of its own and no seat drawn over it. Only a desk that stands in
          // front of its chair stays in front, and only next to that chair.
          expect(p.clip).toBeUndefined();
          if (p.under !== undefined) {
            const near = p.under === from.walkUnder ? a : b;
            expect([from.walkUnder, to.walkUnder]).toContain(p.under);
            expect(Math.hypot(p.gx - near.gx, p.gy - near.gy)).toBeLessThanOrEqual(Math.SQRT2 + 0.8);
          }
          // Away from both ends the walk is on the floor.
          if (Math.hypot(p.gx - a.gx, p.gy - a.gy) > 2 && Math.hypot(p.gx - b.gx, p.gy - b.gy) > 2) {
            expect(p.gz).toBe(0);
            floor++;
          }
        });
        expect(end.pose).toEqual(settledPose(to));
      }
    }
    expect(floor).toBeGreaterThan(300);
  });

  it("keeps a desk in front of an agent that leaves or reaches the chair behind it, and no seat's own back", () => {
    const behindDesk = place("workstation", 0);
    const desk = behindDesk.walkUnder!;
    expect(desk).toBe("workstation:0:desk");
    expect(behindDesk.under).toBe(desk);
    const deskOver = (p: AgentPose) => {
      const order = mergeDrawables(statics, [agentItem(p)]).map((d) => d.id);
      return order.indexOf(desk) > order.indexOf("a");
    };
    // Out of the chair, across the room and back into it: the desk is drawn over the agent on the first leg and on the
    // last one, as it is while the agent sits there. Without that the two swap for the first frames of the walk.
    for (const [from, to] of [[behindDesk, place("arcade", 4)], [place("arcade", 4), behindDesk]]) {
      const m = new IsoMotion();
      m.update([from], nav, 0, false);
      m.update([to], nav, 0, false);
      const seat = settledPosition(behindDesk);
      let covered = 0;
      let free = 0;
      run(m, 0, pose(m, 0), (p) => {
        if (p.under === undefined) return free++;
        expect(p.under).toBe(desk);
        expect(deskOver(p)).toBe(true);
        expect(Math.hypot(p.gx - seat.gx, p.gy - seat.gy)).toBeLessThanOrEqual(Math.SQRT2 + 0.8);
        covered++;
      });
      expect(covered).toBeGreaterThan(3);
      expect(free).toBeGreaterThan(covered);
    }
    // Turned round on the way out: still next to the desk, so still under it, and not once the floor is reached.
    const m = new IsoMotion();
    m.update([behindDesk], nav, 0, false);
    m.update([place("arcade", 4)], nav, 0, false);
    expect(pose(m, 48).under).toBe(desk);
    m.update([place("library", 0)], nav, 48, false);
    expect(pose(m, 64)).toMatchObject({ walking: true, under: desk });
    expect(pose(m, 1500)).toMatchObject({ walking: true });
    m.update([place("arcade", 4)], nav, 1500, false);
    expect(pose(m, 1516)).toMatchObject({ walking: true });
    expect(pose(m, 1516).under).toBeUndefined();
    // Two changes of place before a frame is drawn: the walk still starts under the desk.
    const twice = new IsoMotion();
    twice.update([behindDesk], nav, 0, false);
    twice.update([place("arcade", 4)], nav, 0, false);
    twice.update([place("library", 0)], nav, 0, false);
    expect(pose(twice, 16)).toMatchObject({ walking: true, under: desk });
    // A chair with its back to the viewer covers only the agent that sits in it.
    const hidden = place("workstation", 4);
    expect(hidden.under).toBe("workstation:4:chair");
    expect(hidden.walkUnder).toBeUndefined();
    const leaving = new IsoMotion();
    leaving.update([hidden], nav, 0, false);
    leaving.update([place("arcade", 4)], nav, 0, false);
    run(leaving, 0, pose(leaving, 0), (p) => expect(p.under).toBeUndefined());
  });

  it("draws an agent in front of a seat that does not hide it from its first step out of the seat to its last step into it", () => {
    const elsewhere = [place("arcade", 4), place("whiteboard", 1), place("workstation", 6), place("library", 3)];
    // Every seat design that faces the viewer, the stools in both rows, and a library seat as a waiting agent sits in it.
    const seats: [ZoneId, number, boolean][] = [["workstation", 0, false], ["workstation", 1, false], ["library", 0, false], ["library", 2, false], ["library", 5, false], ["library", 0, true], ["library", 5, true], ["waiting", 0, true], ["waiting", 1, true], ["waiting", 3, true], ["waiting", 4, true]];
    // Per design: frames on the seat, and those of them in which a walker that did not name the seat is drawn under it.
    const frames = new Map<string, { on: number; under: number }>();
    for (const [zone, home, waits] of seats) {
      const slot = layout.zones[zone].slots[home];
      const prop = props.get(slot.prop!)!;
      const seat = waits ? waitingIn(zone, home) : place(zone, home);
      const art = propArtId(prop);
      const count = frames.get(art) ?? { on: 0, under: 0 };
      frames.set(art, count);
      expect(seat.under, `${zone} ${home}`).not.toBe(prop.id);
      const onSeat = (p: AgentPose) => onProp(p, prop.id);
      const inFront = (p: AgentPose) => drawnOver(p, prop.id);
      const unnamed = (p: AgentPose): AgentPose => ({ ...p, over: undefined });
      for (const other of elsewhere) {
        for (const [from, to] of [[seat, other], [other, seat]]) {
          const label = `${zone} ${home}${waits ? " waiting" : ""}, ${from === seat ? "out to" : "in from"} ${other.tx},${other.ty}`;
          const m = new IsoMotion();
          m.update([from], nav, 0, false);
          m.update([to], nav, 0, false);
          const walk: AgentPose[] = [];
          run(m, 0, pose(m, 0), (p) => walk.push(p));
          // The start of the walk out, and the end of the walk in: the agent is on its seat there.
          const [first, last] = from === seat ? [walk[0], walk[1]] : [walk.at(-1)!, walk.at(-2)!];
          expect(onSeat(first) && onSeat(last), label).toBe(true);
          expect(inFront(first) && inFront(last), label).toBe(true);
          for (const p of walk) {
            if (!onSeat(p)) continue;
            expect(inFront(p), `${label} at ${p.gx.toFixed(2)},${p.gy.toFixed(2)}`).toBe(true);
            // By the rule a walker has for its own seat, not by where the two happen to be.
            expect(p.over, label).toContain(prop.id);
            count.on++;
            if (!inFront(unnamed(p))) count.under++;
          }
          // Settled at either end it is in front as well, by its footprint.
          expect(inFront(settledPose(seat)), label).toBe(true);
        }
      }
    }
    expect([...frames.keys()].sort()).toEqual(["chair-a", "chair-b", "libseat-a", "libseat-b", "wait-a", "wait-b"]);
    for (const [art, count] of frames) {
      expect(count.on, art).toBeGreaterThan(60);
      expect(count.under, art).toBeGreaterThan(10);
    }
  });

  it("leaves a walker on its way into or out of a seat with its back to the viewer to the centres, and draws the seat over it once it sits", () => {
    for (const [zone, home] of [["workstation", 4], ["library", 1], ["library", 3], ["library", 4]] as [ZoneId, number][]) {
      const seat = place(zone, home);
      const prop = layout.zones[zone].slots[home].prop!;
      expect(seat.under, `${zone} ${home}`).toBe(prop);
      expect(seat.walkOver).toBeUndefined();
      expect(drawnOver(settledPose(seat), prop), `${zone} ${home}`).toBe(false);
      for (const [from, to] of [[seat, place("arcade", 4)], [place("arcade", 4), seat]]) {
        const m = new IsoMotion();
        m.update([from], nav, 0, false);
        m.update([to], nav, 0, false);
        run(m, 0, pose(m, 0), (p) => expect(p.over).toBeUndefined());
      }
      // A change of place within the seat is no step out of it: the seat stays over the agent on every frame.
      if (zone !== "library") continue;
      for (const [from, to] of [[seat, waitingIn(zone, home)], [waitingIn(zone, home), seat]]) {
        expect(to.under).toBe(prop);
        const m = new IsoMotion();
        m.update([from], nav, 0, false);
        m.update([to], nav, 0, false);
        const moved = run(m, 0, pose(m, 0), (p) => expect(drawnOver(p, prop), `library ${home}`).toBe(false));
        expect(moved.frames).toBeGreaterThan(0);
        expect(moved.pose).toEqual(settledPose(to));
        // Planned again during that move, for the place it came from or because the room is laid out again: it has
        // not left the seat, so the seat is still over it.
        for (const [again, grid] of [[from, nav], [to, navGridFromLayout(layout)]] as const) {
          const back = new IsoMotion();
          back.update([from], nav, 0, false);
          back.update([to], nav, 0, false);
          const here = pose(back, FRAME);
          expect(here).toMatchObject({ walking: true, under: prop });
          back.update([again], grid, FRAME, false);
          const rest = run(back, FRAME, here, (p) => expect(p.under, `library ${home}`).toBe(prop));
          expect(rest.frames).toBeGreaterThan(0);
          expect(rest.pose).toEqual(settledPose(again));
        }
        // Sent out of the seat on a frame of that move: it steps out in front, as it does from settled.
        for (let frame = 0; frame <= moved.frames; frame++) {
          const out = new IsoMotion();
          out.update([from], nav, 0, false);
          out.update([to], nav, 0, false);
          const here = pose(out, frame * FRAME);
          out.update([place("arcade", 4)], nav, frame * FRAME, false);
          const walked = run(out, frame * FRAME, here, (p) => expect(p.under, `library ${home}, sent at frame ${frame}`).toBeUndefined());
          expect(walked.frames).toBeGreaterThan(100);
        }
      }
    }
  });

  it("keeps the cover of the leg it is on when a walk is planned again for a place on the same tile", () => {
    // On the way to a seat with its back to the viewer, changed to the other place in that seat: far from the seat,
    // nothing covers the walker.
    const hidden = place("library", 1);
    expect(hidden.under).toBe(layout.zones.library.slots[1].prop);
    const far = new IsoMotion();
    far.update([place("arcade", 4)], nav, 0, false);
    far.update([hidden], nav, 0, false);
    const before = pose(far, 600);
    expect(before).toMatchObject({ walking: true });
    expect(before.under).toBeUndefined();
    far.update([waitingIn("library", 1)], nav, 600, false);
    const reached = run(far, 600, before, (p) => expect(p.under).toBeUndefined());
    expect(reached.pose).toEqual(settledPose(waitingIn("library", 1)));
    // On the leg out of a chair behind its desk when the room is laid out again: still under that desk, whatever
    // the place it is walking to is under.
    const desk = place("workstation", 0).walkUnder!;
    for (const to of [place("workstation", 2), hidden]) {
      const out = new IsoMotion();
      out.update([place("workstation", 0)], nav, 0, false);
      out.update([to], nav, 0, false);
      expect(pose(out, 48)).toMatchObject({ walking: true, under: desk });
      out.update([to], navGridFromLayout(layout), 48, false);
      for (const t of [64, 80, 96]) expect(pose(out, t)).toMatchObject({ walking: true, under: desk });
    }
  });

  it("stays in front of the seat it was reaching when it is sent elsewhere on its last steps, until it has walked off it", () => {
    const seat = place("library", 5);
    const prop = layout.zones.library.slots[5].prop!;
    const m = new IsoMotion();
    m.update([place("arcade", 4)], nav, 0, false);
    m.update([seat], nav, 0, false);
    const walkMs = run(m, 0, pose(m, 0)).frames * FRAME;
    const again = new IsoMotion();
    again.update([place("arcade", 4)], nav, 0, false);
    again.update([seat], nav, 0, false);
    expect(pose(again, walkMs - 2 * FRAME)).toMatchObject({ walking: true, over: [prop] });
    again.update([place("whiteboard", 1)], nav, walkMs - 2 * FRAME, false);
    // Turned away in the seat: still on it for the first frames of the new walk. It keeps the seat's name for the
    // rest of that walk, where it is off the seat and the name decides nothing.
    expect(pose(again, walkMs - FRAME)).toMatchObject({ walking: true, over: [prop] });
    expect(onProp(pose(again, walkMs - FRAME), prop)).toBe(true);
    expect(pose(again, walkMs + 2000)).toMatchObject({ walking: true, over: [prop] });
    expect(onProp(pose(again, walkMs + 2000), prop)).toBe(false);
    expect(pose(again, 60_000)).toEqual(settledPose(place("whiteboard", 1)));
    // Turned away on any frame of the last tile step in: it finishes the step to the middle of the seat and walks
    // off from there, in front of the seat for as long as it is on it.
    let leaving = 0;
    for (let back = 1; back <= 20; back++) {
      const turned = new IsoMotion();
      turned.update([place("arcade", 4)], nav, 0, false);
      turned.update([seat], nav, 0, false);
      const here = pose(turned, walkMs - back * FRAME);
      turned.update([place("whiteboard", 1)], nav, walkMs - back * FRAME, false);
      run(turned, walkMs - back * FRAME, here, (p) => {
        if (!onProp(p, prop)) return;
        expect(drawnOver(p, prop), `turned ${back} frames from the end, at ${p.gx.toFixed(2)},${p.gy.toFixed(2)}`).toBe(true);
        leaving++;
      });
    }
    expect(leaving).toBeGreaterThan(200);
    // Two changes of place before a frame is drawn: the walk still starts in front of the seat.
    const twice = new IsoMotion();
    twice.update([seat], nav, 0, false);
    twice.update([place("arcade", 4)], nav, 0, false);
    twice.update([place("whiteboard", 1)], nav, 0, false);
    expect(pose(twice, 16)).toMatchObject({ walking: true, over: [prop] });
    // Sent back and forth between two seats on one walk: each seat is named once.
    const other = layout.zones.library.slots[2].prop!;
    const forth = new IsoMotion();
    forth.update([seat], nav, 0, false);
    for (let i = 0; i < 6; i++) forth.update([place("library", i % 2 ? 5 : 2)], nav, i * 48, false);
    expect(pose(forth, 6 * 48)).toMatchObject({ walking: true, over: [prop, other] });
    // Sent on once it is a whole tile step away from the seat it left: the name is dropped. Back across that seat's
    // tile, it takes its order from the centres like any walker that crosses a seat.
    const away = new IsoMotion();
    away.update([seat], nav, 0, false);
    away.update([place("arcade", 4)], nav, 0, false);
    let at = 0;
    while (away.route("a")!.tiles.slice(0, 2).some((tile) => tile.tx === seat.tx && tile.ty === seat.ty)) pose(away, (at += FRAME));
    expect(pose(away, at)).toMatchObject({ walking: true, over: [prop] });
    away.update([{ key: "a", tx: seat.tx - 1, ty: seat.ty, facing: "s" }], nav, at, false);
    let crossing = 0;
    run(away, at, pose(away, at), (p) => {
      expect(p.over).toBeUndefined();
      if (onProp(p, prop)) crossing++;
    });
    expect(crossing).toBeGreaterThan(5);
  });

  it("stays in front of both seats on a single step from a seat into the one next to it", () => {
    // Two library seats side by side that face the viewer, as a reader's and as a waiting agent's, and two stools.
    const pairs: [MotionTarget, MotionTarget][] = [[place("library", 2), place("library", 5)], [waitingIn("library", 2), waitingIn("library", 5)], [waitingIn("waiting", 0), waitingIn("waiting", 1)]];
    for (const pair of pairs) {
      for (const [from, to] of [pair, [pair[1], pair[0]]]) {
        expect(Math.abs(from.tx - to.tx) + Math.abs(from.ty - to.ty)).toBe(1);
        const m = new IsoMotion();
        m.update([from], nav, 0, false);
        m.update([to], nav, 0, false);
        const on = new Map([[from.walkOver!, 0], [to.walkOver!, 0]]);
        run(m, 0, pose(m, 0), (p) => {
          expect(p.over).toEqual([from.walkOver, to.walkOver]);
          for (const seat of on.keys()) {
            if (!onProp(p, seat)) continue;
            expect(drawnOver(p, seat), `${from.walkOver} to ${to.walkOver}, on ${seat}`).toBe(true);
            on.set(seat, on.get(seat)! + 1);
          }
        });
        for (const [seat, frames] of on) expect(frames, seat).toBeGreaterThan(5);
      }
    }
  });

  it("stays in front of the seat next to the one it was reaching when it is sent there on its last steps", () => {
    // Into a seat from across the room, and on to the seat next to it from each frame of the last tile step in: the
    // new walk finishes that step, then takes one more into the neighbour.
    const pairs: [MotionTarget, MotionTarget][] = [[place("library", 2), place("library", 5)], [place("library", 5), place("library", 2)], [waitingIn("waiting", 0), waitingIn("waiting", 1)]];
    for (const [seat, neighbour] of pairs) {
      const walkIn = () => {
        const m = new IsoMotion();
        m.update([place("arcade", 4)], nav, 0, false);
        m.update([seat], nav, 0, false);
        return m;
      };
      const walkMs = run(walkIn(), 0, settledPose(place("arcade", 4))).frames * FRAME;
      const on = new Map([[seat.walkOver!, 0], [neighbour.walkOver!, 0]]);
      for (let back = 1; back <= 20; back++) {
        const m = walkIn();
        const turn = walkMs - back * FRAME;
        const here = pose(m, turn);
        m.update([neighbour], nav, turn, false);
        const end = run(m, turn, here, (p) => {
          for (const id of on.keys()) {
            if (!onProp(p, id)) continue;
            expect(drawnOver(p, id), `${seat.walkOver} to ${neighbour.walkOver}, ${back} frames from the end, on ${id}`).toBe(true);
            on.set(id, on.get(id)! + 1);
          }
        });
        expect(end.pose).toEqual(settledPose(neighbour));
      }
      for (const [id, frames] of on) expect(frames, id).toBeGreaterThan(100);
    }
  });

  it("rises and sinks no faster than on any walk when it gets a new place on its last steps into a seat", () => {
    const reading = (home: number) => place("library", home);
    const waiting = (home: number) => waitingIn("library", home);
    // The case the code review measured: library 2 to library 1, sent on to library 4 at 800 of 864 ms. The new walk
    // first goes to the centre of the tile, at floor height, and that was 0.1 m up in one frame.
    const m = new IsoMotion();
    m.update([reading(2)], nav, 0, false);
    m.update([reading(1)], nav, 0, false);
    const sunk = pose(m, 800);
    expect(sunk.gz).toBeLessThan(-0.09);
    m.update([reading(4)], nav, 800, false);
    expect(Math.abs(pose(m, 816).gz - sunk.gz)).toBeLessThanOrEqual(RISE);
    expect(run(m, 800, sunk).pose).toEqual(settledPose(reading(4)));

    // Every library seat of a bay, as a reader's place and as a waiting agent's, reached from the seat across the bay
    // and from the corridor. On each frame of the last tile step in, the agent is sent to another seat, back where it
    // came from, to a spot on the floor of the same tile, and to the other place in the same seat.
    const spot = (tx: number, ty: number, facing: MotionTarget["facing"] = "s"): MotionTarget => ({ key: "a", tx, ty, facing });
    let late = 0;
    let deepest = 0;
    for (const home of [0, 1, 2, 3, 4, 5]) {
      for (const seat of [reading(home), waiting(home)]) {
        const other = seat === reading(home) ? waiting(home) : reading(home);
        for (const origin of [reading((home + 3) % 6), spot(seat.tx, layout.zones.library.d)]) {
          const walkIn = () => {
            const walker = new IsoMotion();
            walker.update([origin], nav, 0, false);
            walker.update([seat], nav, 0, false);
            return walker;
          };
          const walkMs = run(walkIn(), 0, settledPose(origin)).frames * FRAME;
          for (let back = 1; back <= 20; back++) {
            for (const next of [reading((home + 2) % 6), origin, spot(seat.tx, seat.ty, seat.facing), other]) {
              const walker = walkIn();
              const turn = walkMs - back * FRAME;
              const here = pose(walker, turn);
              expect(here.walking).toBe(true);
              walker.update([next], nav, turn, false);
              // Every frame from the change on: no step and no rise beyond those of a walk. Held once for each of
              // these 1,920 walks, not on every frame as `run` does it.
              const label = `library ${home}, ${back} frames from the end`;
              let previous = here;
              let step = 0;
              let rise = 0;
              for (let t = turn; t < turn + 60_000; t += FRAME) {
                const p = pose(walker, t);
                step = Math.max(step, Math.hypot(p.gx - previous.gx, p.gy - previous.gy));
                rise = Math.max(rise, Math.abs(p.gz - previous.gz));
                previous = p;
                if (!p.walking) break;
              }
              expect(step, label).toBeLessThanOrEqual(STEP);
              expect(rise, label).toBeLessThanOrEqual(RISE);
              expect(previous, label).toEqual(settledPose(next));
              late++;
              deepest = Math.max(deepest, Math.abs(here.gz));
            }
          }
        }
      }
    }
    expect(late).toBe(6 * 2 * 2 * 20 * 4);
    // Among them, changes that come with the body nearly all the way down in the beanbag.
    expect(deepest).toBeGreaterThan(0.11);
  });

  it("needs no more time than the walk itself for the height of any seat: its legs in and out are long enough", () => {
    let legs = 0;
    for (const zone of Object.values(layout.zones)) {
      for (const slot of zone.slots) {
        const prop = slot.prop === undefined ? undefined : props.get(slot.prop);
        const targets = [place(zone.id, slot.index)];
        if (prop && (zone.id === "library" || zone.id === "waiting")) targets.push(seatTarget("a", slot, prop, true));
        for (const target of targets) {
          const seat = settledPosition(target);
          for (const { dx, dy } of MOVES) {
            if (!nav.isWalkable(slot.tx + dx, slot.ty + dy)) continue;
            const next = tileCentre(slot.tx + dx, slot.ty + dy);
            expect(Math.abs(seat.gz) / Math.hypot(next.gx - seat.gx, next.gy - seat.gy), `${slot.key} by ${dx},${dy}`).toBeLessThan(RISE_PER_TILE);
            legs++;
          }
        }
      }
    }
    expect(legs).toBeGreaterThan(300);
    // The limit is the one these tests hold every frame of a walk to.
    expect(RISE_PER_TILE * STEP).toBeCloseTo(RISE, 12);
  });

  it("starts a walk from a writing spot, whose drawn position is inside the board's blocked tile", () => {
    const writer = place("whiteboard", 1);
    const drawn = settledPosition(writer);
    expect(nav.isWalkable(writer.tx, writer.ty)).toBe(true);
    expect(nav.isWalkable(Math.floor(drawn.gx), Math.floor(drawn.gy))).toBe(false);
    const m = new IsoMotion();
    m.update([writer], nav, 0, false);
    const start = pose(m, 0);
    const desk = place("workstation", 4);
    m.update([desk], nav, 0, false);
    // A walk, not a snap across the room.
    expect(m.walking).toBe(true);
    expect(pose(m, 0)).toMatchObject({ gx: drawn.gx, gy: drawn.gy, walking: true });
    const end = run(m, 0, start);
    expect(end.frames).toBeGreaterThan(60);
    expect(end.pose).toEqual(settledPose(desk));
  });

  it("turns back without a jump from anywhere on the way into or out of a writing spot", () => {
    const writer = place("whiteboard", 1);
    const desk = place("workstation", 4);
    const walkMs = (() => {
      const m = new IsoMotion();
      m.update([desk], nav, 0, false);
      m.update([writer], nav, 0, false);
      return run(m, 0, pose(m, 0)).frames * FRAME;
    })();
    // Sent back at every tenth of the walk in, the last of them on the leg that reaches into the board's tile.
    for (let k = 1; k <= 10; k++) {
      const turn = Math.round(((walkMs - FRAME) * k) / 10 / FRAME) * FRAME;
      const m = new IsoMotion();
      m.update([desk], nav, 0, false);
      m.update([writer], nav, 0, false);
      const before = run(m, 0, pose(m, 0), (p) => expect(p.walking).toBe(true)).pose;
      expect(before).toEqual(settledPose(writer));
      // Again, this time turned back on the way.
      const again = new IsoMotion();
      again.update([desk], nav, 0, false);
      again.update([writer], nav, 0, false);
      const here = pose(again, turn);
      expect(here.walking, `turn ${k}`).toBe(true);
      again.update([desk], nav, turn, false);
      expect(again.walking, `turn ${k}`).toBe(true);
      expect(run(again, turn, here).pose, `turn ${k}`).toEqual(settledPose(desk));
    }
  });

  it("moves within one tile when only the place on it changes, and takes a new height where it stands", () => {
    const m = new IsoMotion();
    const centre: MotionTarget = { key: "a", tx: 2, ty: 9, facing: "n" };
    m.update([centre], nav, 0, false);
    const aside: MotionTarget = { ...centre, dx: 0.3 };
    m.update([aside], nav, 0, false);
    expect(m.walking).toBe(true);
    const end = run(m, 0, pose(m, 0));
    expect(end.frames).toBeGreaterThan(3);
    expect(end.pose).toMatchObject({ gx: 2.8, gy: 9.5, gz: 0, walking: false });
    // No distance to cover: nothing to walk.
    m.update([{ ...aside, dz: -0.1 }], nav, 5000, false);
    expect(m.walking).toBe(false);
    expect(pose(m, 5000)).toMatchObject({ gx: 2.8, gy: 9.5, gz: -0.1, walking: false });
  });

  it("takes a new clip or covering seat at once when the place itself does not move", () => {
    const m = new IsoMotion();
    const watcher: MotionTarget = { key: "a", tx: 3, ty: 8, facing: "nw", clip: "idle-wait" };
    m.update([watcher], nav, 0, false);
    expect(pose(m, 0).clip).toBe("idle-wait");
    m.update([{ key: "a", tx: 3, ty: 8, facing: "nw" }], nav, 10, false);
    expect(m.walking).toBe(false);
    expect(pose(m, 10).clip).toBeUndefined();
  });

  it("snaps into the place under reduced motion", () => {
    const m = new IsoMotion();
    m.update([place("whiteboard", 1)], nav, 0, true);
    const seat = place("library", 3);
    m.update([seat], nav, 10, true);
    expect(pose(m, 10)).toEqual(settledPose(seat));
  });
});
