import { describe, expect, it } from "vitest";
import { MOVES, createNavGrid, findPath, tileKey, type NavGrid, type Tile, type WallEdge } from "@/lib/iso/path";
import { gridToScreen } from "@/lib/iso/projection";

function room(w: number, h: number, blocked: [number, number][] = [], walls: WallEdge[] = []) {
  const walkable = new Set<number>();
  const hard = new Set(blocked.map(([x, y]) => tileKey(x, y)));
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) if (!hard.has(tileKey(x, y))) walkable.add(tileKey(x, y));
  return createNavGrid(walkable, walls);
}

// Reference: relax every move until nothing improves (Bellman-Ford), under the same movement rules.
function shortestCost(nav: NavGrid, from: Tile, to: Tile): number | null {
  const dist = new Map<string, number>([[`${from.tx},${from.ty}`, 0]]);
  const open = (ax: number, ay: number, bx: number, by: number) => nav.isWalkable(bx, by) && !nav.wallBetween(ax, ay, bx, by);
  for (let changed = true; changed; ) {
    changed = false;
    for (const k of [...dist.keys()]) {
      const [x, y] = k.split(",").map(Number);
      for (const { dx, dy } of MOVES) {
        const diagonal = dx !== 0 && dy !== 0;
        const ok = diagonal
          ? open(x, y, x + dx, y) && open(x + dx, y, x + dx, y + dy) && open(x, y, x, y + dy) && open(x, y + dy, x + dx, y + dy)
          : open(x, y, x + dx, y + dy);
        const next = dist.get(k)! + (diagonal ? Math.SQRT2 : 1);
        if (ok && next < (dist.get(`${x + dx},${y + dy}`) ?? Infinity) - 1e-9) {
          dist.set(`${x + dx},${y + dy}`, next);
          changed = true;
        }
      }
    }
  }
  return dist.get(`${to.tx},${to.ty}`) ?? null;
}

const nonNull = <T,>(v: T | null): T => {
  expect(v).not.toBeNull();
  return v!;
};
const tiles = (path: { tx: number; ty: number }[] | null) => path?.map((s) => [s.tx, s.ty]);

describe("iso/path", () => {
  it("returns an empty path when already there and null for a blocked end", () => {
    const nav = room(4, 4, [[2, 2]]);
    expect(findPath(nav, { tx: 1, ty: 1 }, { tx: 1, ty: 1 })).toEqual([]);
    expect(findPath(nav, { tx: 1, ty: 1 }, { tx: 2, ty: 2 })).toBeNull();
    expect(findPath(nav, { tx: 2, ty: 2 }, { tx: 1, ty: 1 })).toBeNull();
    expect(findPath(nav, { tx: 1, ty: 1 }, { tx: 9, ty: 9 })).toBeNull();
  });

  it("walks a straight line one tile per step with the step's facing", () => {
    const nav = room(6, 6);
    expect(findPath(nav, { tx: 0, ty: 0 }, { tx: 3, ty: 0 })).toEqual([
      { tx: 1, ty: 0, facing: "se" },
      { tx: 2, ty: 0, facing: "se" },
      { tx: 3, ty: 0, facing: "se" },
    ]);
    expect(findPath(nav, { tx: 3, ty: 3 }, { tx: 3, ty: 1 })?.map((s) => s.facing)).toEqual(["ne", "ne"]);
  });

  it("cuts diagonals in open ground", () => {
    const nav = room(6, 6);
    const path = findPath(nav, { tx: 0, ty: 0 }, { tx: 4, ty: 4 })!;
    expect(path).toHaveLength(4);
    expect(path.every((s) => s.facing === "s")).toBe(true);
  });

  it("routes around blocked tiles", () => {
    // A wall of blocked tiles across x = 2 with a gap at y = 4.
    const nav = room(5, 5, [[2, 0], [2, 1], [2, 2], [2, 3]]);
    const path = findPath(nav, { tx: 0, ty: 0 }, { tx: 4, ty: 0 })!;
    expect(path).not.toBeNull();
    expect(path.some((s) => s.tx === 2 && s.ty === 4)).toBe(true);
    expect(path.every((s) => nav.isWalkable(s.tx, s.ty))).toBe(true);
  });

  it("does not cross a wall edge, orthogonally or diagonally", () => {
    // A wall on the line gx = 2 for ty 0..3, open at ty = 4.
    const walls: WallEdge[] = [0, 1, 2, 3].map((ty) => ({ tx: 2, ty, edge: "gx" }));
    const nav = room(5, 5, [], walls);
    const path = findPath(nav, { tx: 1, ty: 0 }, { tx: 3, ty: 0 })!;
    expect(path.some((s) => s.ty === 4)).toBe(true);
    let at = { tx: 1, ty: 0 };
    for (const s of path) {
      const crosses =
        s.tx !== at.tx && at.ty <= 3 && s.ty <= 3 && Math.max(s.tx, at.tx) === 2 && s.ty === at.ty;
      expect(crosses).toBe(false);
      at = s;
    }
    // A horizontal wall on gy = 2 splits the room completely.
    const split = room(4, 4, [], [0, 1, 2, 3].map((tx) => ({ tx, ty: 2, edge: "gy" as const })));
    expect(findPath(split, { tx: 0, ty: 0 }, { tx: 0, ty: 3 })).toBeNull();
    expect(findPath(split, { tx: 0, ty: 0 }, { tx: 3, ty: 1 })).not.toBeNull();
  });

  it("does not cut a corner past a wall or blocked tile", () => {
    const nav = room(3, 3, [[1, 0]]);
    // (0,0) -> (1,1) would clip the corner of the blocked tile (1,0).
    expect(tiles(findPath(nav, { tx: 0, ty: 0 }, { tx: 1, ty: 1 }))).toEqual([[0, 1], [1, 1]]);
    const walled = room(3, 3, [], [{ tx: 1, ty: 0, edge: "gx" }]);
    expect(tiles(findPath(walled, { tx: 0, ty: 0 }, { tx: 1, ty: 1 }))).toEqual([[0, 1], [1, 1]]);
    const walledY = room(3, 3, [], [{ tx: 0, ty: 1, edge: "gy" }]);
    expect(tiles(findPath(walledY, { tx: 0, ty: 0 }, { tx: 1, ty: 1 }))).toEqual([[1, 0], [1, 1]]);
  });

  it("checks all four orthogonal legs of a diagonal", () => {
    // Each wall sits on one leg of the (0,0) -> (1,1) diagonal; every one must send the path round.
    const legs: WallEdge[] = [
      { tx: 1, ty: 0, edge: "gx" }, // (0,0) -> (1,0)
      { tx: 1, ty: 1, edge: "gy" }, // (1,0) -> (1,1)
      { tx: 0, ty: 1, edge: "gy" }, // (0,0) -> (0,1)
      { tx: 1, ty: 1, edge: "gx" }, // (0,1) -> (1,1)
    ];
    for (const wall of legs) {
      const path = nonNull(findPath(room(3, 3, [], [wall]), { tx: 0, ty: 0 }, { tx: 1, ty: 1 }));
      expect(path.length).toBeGreaterThan(1);
    }
  });

  it("keeps the two edge kinds of one tile apart", () => {
    // A wall on a tile's gy edge must not stop sideways moves across its gx edge, and the reverse.
    const northOnly = room(4, 4, [], [{ tx: 2, ty: 2, edge: "gy" }]);
    expect(nonNull(findPath(northOnly, { tx: 1, ty: 2 }, { tx: 2, ty: 2 }))).toHaveLength(1);
    const westOnly = room(4, 4, [], [{ tx: 2, ty: 2, edge: "gx" }]);
    expect(nonNull(findPath(westOnly, { tx: 2, ty: 1 }, { tx: 2, ty: 2 }))).toHaveLength(1);
  });

  it("returns null when the target is sealed off", () => {
    const nav = room(5, 5, [[1, 0], [1, 1], [0, 1]]);
    expect(findPath(nav, { tx: 0, ty: 0 }, { tx: 4, ty: 4 })).toBeNull();
  });

  it("is deterministic", () => {
    const nav = room(12, 12, [[3, 3], [3, 4], [3, 5], [4, 5], [5, 5]], [{ tx: 7, ty: 6, edge: "gx" }, { tx: 8, ty: 7, edge: "gy" }]);
    const a = findPath(nav, { tx: 0, ty: 0 }, { tx: 10, ty: 9 });
    expect(a).not.toBeNull();
    expect(findPath(nav, { tx: 0, ty: 0 }, { tx: 10, ty: 9 })).toEqual(a);
  });

  it("matches an exhaustive search on random rooms: same reachability, same cost", () => {
    let seed = 20261221;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const N = 10;
    for (let round = 0; round < 80; round++) {
      const blocked: [number, number][] = [];
      for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) if (rand() < 0.22) blocked.push([x, y]);
      const walls: WallEdge[] = Array.from({ length: 12 }, () => ({
        tx: 1 + Math.floor(rand() * (N - 1)),
        ty: 1 + Math.floor(rand() * (N - 1)),
        edge: rand() < 0.5 ? ("gx" as const) : ("gy" as const),
      }));
      const nav = room(N, N, blocked, walls);
      const free: Tile[] = [];
      for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) if (nav.isWalkable(x, y)) free.push({ tx: x, ty: y });
      const from = free[Math.floor(rand() * free.length)];
      const to = free[Math.floor(rand() * free.length)];
      const expected = shortestCost(nav, from, to);
      const path = findPath(nav, from, to);
      if (expected === null) expect(path).toBeNull();
      else {
        expect(path).not.toBeNull();
        // Single-letter facings are the diagonal steps.
        expect(path!.reduce((c, s) => c + (s.facing.length === 1 ? Math.SQRT2 : 1), 0)).toBeCloseTo(expected, 9);
      }
    }
  });

  it("names each move's facing by where the step lands on screen", () => {
    expect(MOVES).toHaveLength(8);
    for (const { dx, dy, facing } of MOVES) {
      const to = gridToScreen(dx, dy);
      const vertical = to.sy < -1e-9 ? "n" : to.sy > 1e-9 ? "s" : "";
      const horizontal = to.sx < -1e-9 ? "w" : to.sx > 1e-9 ? "e" : "";
      expect(facing).toBe(`${vertical}${horizontal}`);
    }
    expect(new Set(MOVES.map((m) => m.facing)).size).toBe(8);
  });
});

describe("iso/path with a toll on tiles", () => {
  const toll = (cost: number, ...held: [number, number][]) => (tx: number, ty: number) => (held.some(([x, y]) => x === tx && y === ty) ? cost : 0);

  it("goes around a tile with a toll where the floor has a way around", () => {
    const nav = room(5, 3);
    expect(tiles(findPath(nav, { tx: 0, ty: 1 }, { tx: 4, ty: 1 }))).toContainEqual([2, 1]);
    const around = nonNull(findPath(nav, { tx: 0, ty: 1 }, { tx: 4, ty: 1 }, toll(1000, [2, 1])));
    expect(tiles(around)).not.toContainEqual([2, 1]);
    expect(around.at(-1)).toMatchObject({ tx: 4, ty: 1 });
    // Every step is still one move on open floor.
    let at = { tx: 0, ty: 1 };
    for (const step of around) {
      expect(Math.max(Math.abs(step.tx - at.tx), Math.abs(step.ty - at.ty))).toBe(1);
      at = step;
    }
  });

  it("goes through it where there is no other way: a path always exists", () => {
    const corridor = room(5, 1);
    expect(tiles(findPath(corridor, { tx: 0, ty: 0 }, { tx: 4, ty: 0 }, toll(1000, [2, 0])))).toEqual([[1, 0], [2, 0], [3, 0], [4, 0]]);
    // A doorway in a wall of blocked tiles, and both of two doorways.
    const door = room(5, 3, [[2, 0], [2, 2]]);
    expect(tiles(findPath(door, { tx: 0, ty: 1 }, { tx: 4, ty: 1 }, toll(1000, [2, 1])))).toContainEqual([2, 1]);
    const doors = room(5, 3, [[2, 1]]);
    const through = nonNull(findPath(doors, { tx: 0, ty: 1 }, { tx: 4, ty: 1 }, toll(1000, [2, 0], [2, 2])));
    expect(through.filter((s) => s.tx === 2)).toHaveLength(1);
    expect(through.at(-1)).toMatchObject({ tx: 4, ty: 1 });
  });

  it("takes the cheaper of the toll and the way around", () => {
    // A wall with a doorway at (3, 1), and a second way round its far end: eight steps longer.
    const nav = room(7, 6, [[3, 0], [3, 2], [3, 3], [3, 4]]);
    const from = { tx: 2, ty: 1 };
    const to = { tx: 4, ty: 1 };
    const direct = nonNull(findPath(nav, from, to));
    expect(tiles(direct)).toEqual([[3, 1], [4, 1]]);
    expect(tiles(findPath(nav, from, to, toll(2, [3, 1])))).toEqual(tiles(direct));
    const round = nonNull(findPath(nav, from, to, toll(50, [3, 1])));
    expect(tiles(round)).not.toContainEqual([3, 1]);
    expect(tiles(round)).toContainEqual([3, 5]);
  });

  it("asks no toll for the tile the path ends on, so a place that costs to cross is found as fast as any other", () => {
    const nav = room(12, 12);
    const from = { tx: 0, ty: 5 };
    const to = { tx: 11, ty: 5 };
    const asked: string[] = [];
    const path = findPath(nav, from, to, (tx, ty) => {
      asked.push(`${tx},${ty}`);
      return tx === to.tx && ty === to.ty ? 1000 : 0;
    });
    expect(asked.length).toBeGreaterThan(0);
    expect(asked).not.toContain("11,5");
    expect(path).toEqual(findPath(nav, from, to));
    // The search goes straight there: it does not first try the rest of the floor, as it would if the last step cost 1000.
    expect(new Set(asked).size).toBeLessThan(60);
    // A toll on the tile it starts on changes nothing either: a path never steps back onto it.
    expect(findPath(nav, from, to, (tx, ty) => (tx === from.tx && ty === from.ty ? 1000 : 0))).toEqual(path);
  });

  it("is the same path as without a toll when no tile on any way has one", () => {
    const nav = room(6, 6, [[2, 2], [3, 2]]);
    expect(findPath(nav, { tx: 0, ty: 0 }, { tx: 5, ty: 5 }, () => 0)).toEqual(findPath(nav, { tx: 0, ty: 0 }, { tx: 5, ty: 5 }));
  });
});
