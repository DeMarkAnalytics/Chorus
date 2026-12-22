// Tile pathfinding for walking agents. Tile (tx, ty) covers grid cell [tx, tx+1) x [ty, ty+1).

/** Screen compass of a step: gx+ runs down-right (se), gy+ down-left (sw), gx+gy+ straight down (s). */
export type Facing8 = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

export interface Tile {
  tx: number;
  ty: number;
}

export interface PathStep extends Tile {
  // Direction of the move that arrives on this tile.
  facing: Facing8;
}

/**
 * A wall on one tile edge. "gx" is the edge on the line gx = tx (between tiles (tx-1, ty) and (tx, ty));
 * "gy" is the edge on the line gy = ty (between tiles (tx, ty-1) and (tx, ty)).
 */
export interface WallEdge extends Tile {
  edge: "gx" | "gy";
}

export const tileKey = (tx: number, ty: number): string => `${tx},${ty}`;

const STEP_FACING: Readonly<Record<string, Facing8>> = {
  "1,0": "se",
  "0,1": "sw",
  "-1,0": "nw",
  "0,-1": "ne",
  "1,1": "s",
  "-1,-1": "n",
  "1,-1": "e",
  "-1,1": "w",
};

export function stepFacing(dx: number, dy: number): Facing8 {
  return STEP_FACING[`${Math.sign(dx)},${Math.sign(dy)}`] ?? "s";
}

export interface NavGrid {
  isWalkable(tx: number, ty: number): boolean;
  /** True when a wall edge lies between two orthogonally adjacent tiles. */
  wallBetween(ax: number, ay: number, bx: number, by: number): boolean;
}

export function createNavGrid(walkable: ReadonlySet<string>, walls: readonly WallEdge[]): NavGrid {
  const blocked = new Set(walls.map((w) => `${w.edge}:${w.tx},${w.ty}`));
  return {
    isWalkable: (tx, ty) => walkable.has(tileKey(tx, ty)),
    wallBetween(ax, ay, bx, by) {
      if (ay === by) return blocked.has(`gx:${Math.max(ax, bx)},${ay}`);
      return blocked.has(`gy:${ax},${Math.max(ay, by)}`);
    },
  };
}

function orthogonalOpen(nav: NavGrid, ax: number, ay: number, bx: number, by: number): boolean {
  return nav.isWalkable(bx, by) && !nav.wallBetween(ax, ay, bx, by);
}

// A diagonal needs both of its two-step orthogonal routes open, so a path never cuts a wall or furniture corner.
function canMove(nav: NavGrid, ax: number, ay: number, dx: number, dy: number): boolean {
  if (dx === 0 || dy === 0) return orthogonalOpen(nav, ax, ay, ax + dx, ay + dy);
  return (
    orthogonalOpen(nav, ax, ay, ax + dx, ay) &&
    orthogonalOpen(nav, ax + dx, ay, ax + dx, ay + dy) &&
    orthogonalOpen(nav, ax, ay, ax, ay + dy) &&
    orthogonalOpen(nav, ax, ay + dy, ax + dx, ay + dy)
  );
}

const DIRECTIONS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
];

interface Node {
  tx: number;
  ty: number;
  g: number;
  f: number;
  order: number;
}

const before = (a: Node, b: Node) => a.f < b.f || (a.f === b.f && (a.g > b.g || (a.g === b.g && a.order < b.order)));

class MinHeap {
  private items: Node[] = [];

  get size() {
    return this.items.length;
  }

  push(node: Node) {
    const items = this.items;
    let i = items.push(node) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!before(items[i], items[parent])) break;
      [items[i], items[parent]] = [items[parent], items[i]];
      i = parent;
    }
  }

  pop(): Node {
    const items = this.items;
    const top = items[0];
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let best = i;
        if (l < items.length && before(items[l], items[best])) best = l;
        if (r < items.length && before(items[r], items[best])) best = r;
        if (best === i) break;
        [items[i], items[best]] = [items[best], items[i]];
        i = best;
      }
    }
    return top;
  }
}

/**
 * Shortest 8-connected tile path from `from` to `to`, excluding the start tile.
 * Empty when already there; null when either end is not walkable or no route exists.
 */
export function findPath(nav: NavGrid, from: Tile, to: Tile): PathStep[] | null {
  if (!nav.isWalkable(from.tx, from.ty) || !nav.isWalkable(to.tx, to.ty)) return null;
  if (from.tx === to.tx && from.ty === to.ty) return [];

  const heuristic = (tx: number, ty: number) => {
    const dx = Math.abs(tx - to.tx);
    const dy = Math.abs(ty - to.ty);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };
  const best = new Map<string, number>([[tileKey(from.tx, from.ty), 0]]);
  const parent = new Map<string, string>();
  const open = new MinHeap();
  let order = 0;
  open.push({ tx: from.tx, ty: from.ty, g: 0, f: heuristic(from.tx, from.ty), order: order++ });

  while (open.size > 0) {
    const node = open.pop();
    const key = tileKey(node.tx, node.ty);
    if (node.g > (best.get(key) ?? Infinity)) continue;
    if (node.tx === to.tx && node.ty === to.ty) return rebuild(parent, from, to);
    for (const [dx, dy] of DIRECTIONS) {
      if (!canMove(nav, node.tx, node.ty, dx, dy)) continue;
      const nx = node.tx + dx;
      const ny = node.ty + dy;
      const g = node.g + (dx !== 0 && dy !== 0 ? Math.SQRT2 : 1);
      const nKey = tileKey(nx, ny);
      if (g >= (best.get(nKey) ?? Infinity)) continue;
      best.set(nKey, g);
      parent.set(nKey, key);
      open.push({ tx: nx, ty: ny, g, f: g + heuristic(nx, ny), order: order++ });
    }
  }
  return null;
}

function rebuild(parent: ReadonlyMap<string, string>, from: Tile, to: Tile): PathStep[] {
  const tiles: Tile[] = [];
  let key = tileKey(to.tx, to.ty);
  const start = tileKey(from.tx, from.ty);
  while (key !== start) {
    const [tx, ty] = key.split(",").map(Number);
    tiles.push({ tx, ty });
    key = parent.get(key)!;
  }
  tiles.push(from);
  tiles.reverse();
  return tiles.slice(1).map((t, i) => ({ ...t, facing: stepFacing(t.tx - tiles[i].tx, t.ty - tiles[i].ty) }));
}
