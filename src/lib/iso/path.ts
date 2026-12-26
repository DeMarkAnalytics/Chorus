// Tile pathfinding for walking agents. Tile (tx, ty) covers grid cell [tx, tx+1) x [ty, ty+1).

import { MinHeap } from "@/lib/iso/heap";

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

// One number per tile (tx, ty in 0..65535), so sets and maps avoid building strings.
export const tileKey = (tx: number, ty: number): number => tx * 65536 + ty;
export const tileOfKey = (key: number): Tile => ({ tx: Math.floor(key / 65536), ty: key % 65536 });

export interface NavGrid {
  isWalkable(tx: number, ty: number): boolean;
  /** True when a wall edge lies between two orthogonally adjacent tiles. */
  wallBetween(ax: number, ay: number, bx: number, by: number): boolean;
}

// An edge key is its tile's key doubled, plus one for a "gy" edge.
const edgeKey = (tx: number, ty: number, edge: WallEdge["edge"]): number => tileKey(tx, ty) * 2 + (edge === "gy" ? 1 : 0);

export function createNavGrid(walkable: ReadonlySet<number>, walls: readonly WallEdge[]): NavGrid {
  const blocked = new Set(walls.map((w) => edgeKey(w.tx, w.ty, w.edge)));
  return {
    isWalkable: (tx, ty) => walkable.has(tileKey(tx, ty)),
    wallBetween(ax, ay, bx, by) {
      if (ay === by) return blocked.has(edgeKey(Math.max(ax, bx), ay, "gx"));
      return blocked.has(edgeKey(ax, Math.max(ay, by), "gy"));
    },
  };
}

function orthogonalOpen(nav: NavGrid, ax: number, ay: number, bx: number, by: number): boolean {
  return nav.isWalkable(bx, by) && !nav.wallBetween(ax, ay, bx, by);
}

/** Whether one step from (ax, ay) by (dx, dy) is open. A diagonal needs both of its two-step orthogonal routes open, so a path never cuts a wall or furniture corner. */
export function canMove(nav: NavGrid, ax: number, ay: number, dx: number, dy: number): boolean {
  if (dx === 0 || dy === 0) return orthogonalOpen(nav, ax, ay, ax + dx, ay + dy);
  return (
    orthogonalOpen(nav, ax, ay, ax + dx, ay) &&
    orthogonalOpen(nav, ax + dx, ay, ax + dx, ay + dy) &&
    orthogonalOpen(nav, ax, ay, ax, ay + dy) &&
    orthogonalOpen(nav, ax, ay + dy, ax + dx, ay + dy)
  );
}

/** The eight moves with the facing each one gives, named by where the step lands on screen. */
export const MOVES: readonly { dx: number; dy: number; facing: Facing8 }[] = [
  { dx: 0, dy: -1, facing: "ne" },
  { dx: 1, dy: 0, facing: "se" },
  { dx: 0, dy: 1, facing: "sw" },
  { dx: -1, dy: 0, facing: "nw" },
  { dx: -1, dy: -1, facing: "n" },
  { dx: 1, dy: -1, facing: "e" },
  { dx: 1, dy: 1, facing: "s" },
  { dx: -1, dy: 1, facing: "w" },
];

// Octants counter-clockwise from +gx, in the same compass as MOVES (gx grows down-right on screen, gy down-left).
const GRID_OCTANTS: readonly Facing8[] = ["se", "s", "sw", "w", "nw", "n", "ne", "e"];

/**
 * Quantize a walk vector in grid metres into one of 8 facings; null for a zero or broken vector.
 * The octants are equal 45° sectors in the grid plane, so each MOVES step maps to its own facing.
 */
export function headingFromGrid(dgx: number, dgy: number): Facing8 | null {
  if (!Number.isFinite(dgx) || !Number.isFinite(dgy) || (dgx === 0 && dgy === 0)) return null;
  const turns = Math.atan2(dgy, dgx) / (Math.PI / 4);
  return GRID_OCTANTS[((Math.round(turns) % 8) + 8) % 8];
}

interface Node {
  tx: number;
  ty: number;
  g: number;
  f: number;
  order: number;
}

const before = (a: Node, b: Node) => a.f < b.f || (a.f === b.f && (a.g > b.g || (a.g === b.g && a.order < b.order)));

/**
 * Cheapest 8-connected tile path from `from` to `to`, excluding the start tile.
 * Empty when already there; null when either end is not walkable or no route exists.
 * `toll` is what stepping onto a tile costs on top of the step, in tiles and never below zero: a path goes around a
 * tile with a toll when that is cheaper, and through it when there is no other way. `to` itself is free.
 */
export function findPath(nav: NavGrid, from: Tile, to: Tile, toll?: (tx: number, ty: number) => number): PathStep[] | null {
  if (!nav.isWalkable(from.tx, from.ty) || !nav.isWalkable(to.tx, to.ty)) return null;
  if (from.tx === to.tx && from.ty === to.ty) return [];

  const heuristic = (tx: number, ty: number) => {
    const dx = Math.abs(tx - to.tx);
    const dy = Math.abs(ty - to.ty);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };
  const startKey = tileKey(from.tx, from.ty);
  // Cheapest known cost to each tile, and the step that reached it.
  const best = new Map<number, number>([[startKey, 0]]);
  const arrived = new Map<number, PathStep & { prev: number }>();
  const open = new MinHeap<Node>(before);
  let order = 0;
  open.push({ tx: from.tx, ty: from.ty, g: 0, f: heuristic(from.tx, from.ty), order: order++ });

  while (open.size > 0) {
    const node = open.pop();
    const key = tileKey(node.tx, node.ty);
    if (node.g > (best.get(key) ?? Infinity)) continue;
    if (node.tx === to.tx && node.ty === to.ty) {
      const steps: PathStep[] = [];
      for (let at = key; at !== startKey; at = arrived.get(at)!.prev) {
        const { tx, ty, facing } = arrived.get(at)!;
        steps.push({ tx, ty, facing });
      }
      return steps.reverse();
    }
    for (const { dx, dy, facing } of MOVES) {
      if (!canMove(nav, node.tx, node.ty, dx, dy)) continue;
      const nx = node.tx + dx;
      const ny = node.ty + dy;
      const due = toll && (nx !== to.tx || ny !== to.ty) ? toll(nx, ny) : 0;
      const g = node.g + (dx !== 0 && dy !== 0 ? Math.SQRT2 : 1) + due;
      const nKey = tileKey(nx, ny);
      if (g >= (best.get(nKey) ?? Infinity)) continue;
      best.set(nKey, g);
      arrived.set(nKey, { tx: nx, ty: ny, facing, prev: key });
      open.push({ tx: nx, ty: ny, g, f: g + heuristic(nx, ny), order: order++ });
    }
  }
  return null;
}
