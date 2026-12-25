import { describe, expect, it } from "vitest";
import { buildLayout, navGridFromLayout, propDrawable, tileCentre } from "@/lib/iso/layout";
import { IsoMotion, STEP_MS, TILES_PER_SECOND, settledPosition, type AgentPose, type MotionTarget } from "@/lib/iso/motion";
import { PLACES } from "@/lib/iso/places";
import { mergeDrawables } from "@/lib/iso/depth";
import { agentItem, buildStatics } from "@/lib/iso/scene";
import { settledPose, targetAt } from "@/lib/iso/__tests__/settled";
import type { ZoneId } from "@/lib/pixel-scene-layout";
import { MOVES, createNavGrid, headingFromGrid, tileKey } from "@/lib/iso/path";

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

describe("IsoMotion with places", () => {
  const FRAME = 16;
  // The furthest an agent moves in one frame, and the most its height changes: the deepest seat over the shortest leg.
  const STEP = (TILES_PER_SECOND * FRAME) / 1000 + 1e-9;
  const RISE = 0.12 * (STEP / 0.5);
  const place = (zone: ZoneId, home: number) => targetAt(layout, zone, home);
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
    const statics = buildStatics(layout);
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
