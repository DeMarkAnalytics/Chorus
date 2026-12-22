// Dynamic iso layout: five activity zones whose slot count follows the online agent count.
// Slot positions depend only on (zone, index), so growing the layout never moves an existing slot.

import type { ZoneId } from "@/lib/pixel-scene-layout";
import type { GridBounds } from "@/lib/iso/projection";
import type { Drawable } from "@/lib/iso/depth";
import { createNavGrid, tileKey, type Facing8, type NavGrid, type WallEdge } from "@/lib/iso/path";

// Slots per zone = ceil(count * 1.1), never fewer than this, so an empty scene still shows its zones.
export const MIN_CAPACITY = 4;
// Counts above this are clamped, so a bad count cannot build an unbounded scene.
export const MAX_AGENTS = 1000;
// Slots across one row of a zone; a zone grows by adding rows, away from the corridor.
export const SLOTS_PER_ROW = 3;
export const ZONE_ORDER: readonly ZoneId[] = ["workstation", "waiting", "library", "whiteboard", "arcade"];

export interface IsoSlot {
  key: string; // `${zone}:${index}`
  zone: ZoneId;
  index: number;
  tx: number;
  ty: number;
  seated: boolean;
  // Pose while standing in the slot; it overrides the facing of the last step into it.
  facing: Facing8;
}

export interface IsoProp {
  id: string;
  kind: "desk" | "chair" | "wait" | "shelf" | "libseat" | "board" | "arcade";
  zone: ZoneId;
  index: number;
  tx: number;
  ty: number;
  // Footprint in tiles along gx and gy.
  w: number;
  d: number;
  // A blocking prop's tiles are not walkable; seats and mats sit under an agent.
  blocks: boolean;
}

export interface IsoZone {
  id: ZoneId;
  floor: "carpet" | "wood";
  // Tile rectangle of the zone's floor block.
  tx: number;
  ty: number;
  w: number;
  d: number;
  slots: IsoSlot[];
}

export type WallSegment = WallEdge & { height: "full" | "half" };

export interface IsoLayout {
  capacity: number;
  zones: Record<ZoneId, IsoZone>;
  props: IsoProp[];
  walkable: ReadonlySet<number>;
  walls: WallSegment[];
  // Floor area in grid metres, from the back corner.
  bounds: GridBounds;
}

interface Furniture {
  kind: IsoProp["kind"];
  w: number;
  d: number;
}

interface ZoneSpec {
  floor: IsoZone["floor"];
  cellW: number;
  cellD: number;
  furniture?: Furniture;
  // Furniture sits `furnitureDx` columns into the cell (default 0); the slot is at the cell origin, `dy` rows down.
  furnitureDx?: number;
  slot: { dy: number; seated: boolean; facing: Facing8; seat?: IsoProp["kind"] };
}

// Per-slot cell of each zone, in tiles. Furniture tiles block; the slot tile never overlaps them.
const SPECS: Record<ZoneId, ZoneSpec> = {
  workstation: {
    floor: "carpet",
    cellW: 3,
    cellD: 3,
    furniture: { kind: "desk", w: 2, d: 1 },
    slot: { dy: 1, seated: true, facing: "ne", seat: "chair" },
  },
  waiting: { floor: "carpet", cellW: 2, cellD: 2, slot: { dy: 0, seated: false, facing: "sw", seat: "wait" } },
  library: {
    floor: "wood",
    cellW: 2,
    cellD: 3,
    furniture: { kind: "shelf", w: 1, d: 1 },
    slot: { dy: 1, seated: true, facing: "ne", seat: "libseat" },
  },
  whiteboard: {
    floor: "wood",
    cellW: 3,
    cellD: 2,
    furniture: { kind: "board", w: 2, d: 1 },
    // The agent stands beside the board like a presenter, not in front of it: there the next row's wide panel stood one
    // metre ahead in the same screen column and hid all but the name tag. The board takes the cell's right-hand
    // columns, so the half-height zone divider beside a presenter is behind them, not in front.
    furnitureDx: 1,
    slot: { dy: 0, seated: false, facing: "sw" },
  },
  arcade: {
    floor: "wood",
    cellW: 2,
    cellD: 2,
    furniture: { kind: "arcade", w: 1, d: 1 },
    slot: { dy: 1, seated: false, facing: "ne" },
  },
};

// Row 0 is the corridor that joins the zones; zone blocks start below it.
const CORRIDOR_ROWS = 1;

/** Slots per zone for `onlineCount` agents: 10% headroom in integer maths (20 * 1.1 is not exactly 22 in floats). */
export function layoutCapacity(onlineCount: number): number {
  const count = Number.isNaN(onlineCount) ? 0 : Math.min(MAX_AGENTS, Math.max(0, Math.floor(onlineCount)));
  return Math.max(MIN_CAPACITY, Math.ceil((count * 11) / 10));
}

/** `minCapacity` keeps slots a caller has already handed out; it never shrinks the layout below that many (clamped like the count). */
export function buildLayout(onlineAgentCount: number, minCapacity = 0): IsoLayout {
  const capacity = Math.max(layoutCapacity(onlineAgentCount), Math.min(minCapacity, layoutCapacity(MAX_AGENTS)));
  const rows = Math.ceil(capacity / SLOTS_PER_ROW);
  const zones = {} as Record<ZoneId, IsoZone>;
  const props: IsoProp[] = [];
  const blocked = new Set<number>();
  const addProp = (zone: ZoneId, index: number, kind: IsoProp["kind"], tx: number, ty: number, w: number, d: number, blocks: boolean) => {
    props.push({ id: `${zone}:${index}:${kind}`, kind, zone, index, tx, ty, w, d, blocks });
    if (blocks) for (let x = tx; x < tx + w; x++) for (let y = ty; y < ty + d; y++) blocked.add(tileKey(x, y));
  };

  let x0 = 0;
  let depth = 0;
  for (const id of ZONE_ORDER) {
    const spec = SPECS[id];
    const zone: IsoZone = {
      id,
      floor: spec.floor,
      tx: x0,
      ty: CORRIDOR_ROWS,
      w: SLOTS_PER_ROW * spec.cellW,
      d: rows * spec.cellD,
      slots: [],
    };
    for (let index = 0; index < capacity; index++) {
      const cx = x0 + (index % SLOTS_PER_ROW) * spec.cellW;
      const cy = CORRIDOR_ROWS + Math.floor(index / SLOTS_PER_ROW) * spec.cellD;
      const slot = { tx: cx, ty: cy + spec.slot.dy };
      zone.slots.push({ key: `${id}:${index}`, zone: id, index, ...slot, seated: spec.slot.seated, facing: spec.slot.facing });
      if (spec.furniture) addProp(id, index, spec.furniture.kind, cx + (spec.furnitureDx ?? 0), cy, spec.furniture.w, spec.furniture.d, true);
      if (spec.slot.seat) addProp(id, index, spec.slot.seat, slot.tx, slot.ty, 1, 1, false);
    }
    zones[id] = zone;
    x0 += zone.w;
    depth = Math.max(depth, zone.d);
  }

  // Every zone's block spans the full depth, so zone floors tile the whole walkable area.
  for (const id of ZONE_ORDER) zones[id].d = depth;
  const width = x0;
  const height = CORRIDOR_ROWS + depth;
  const walkable = new Set<number>();
  for (let tx = 0; tx < width; tx++) {
    for (let ty = 0; ty < height; ty++) {
      if (!blocked.has(tileKey(tx, ty))) walkable.add(tileKey(tx, ty));
    }
  }

  // Outer walls stand at the back corner; half-height dividers separate zones below the open corridor.
  const walls: WallSegment[] = [];
  for (let tx = 0; tx < width; tx++) walls.push({ tx, ty: 0, edge: "gy", height: "full" });
  for (let ty = 0; ty < height; ty++) walls.push({ tx: 0, ty, edge: "gx", height: "full" });
  for (const id of ZONE_ORDER.slice(1)) {
    for (let ty = CORRIDOR_ROWS; ty < height; ty++) walls.push({ tx: zones[id].tx, ty, edge: "gx", height: "half" });
  }

  return { capacity, zones, props, walkable, walls, bounds: { minGx: 0, minGy: 0, maxGx: width, maxGy: height } };
}

/** Pathfinding grid for a layout, so callers never touch the tile key encoding. */
export function navGridFromLayout(layout: IsoLayout): NavGrid {
  return createNavGrid(layout.walkable, layout.walls);
}

/** Centre of a tile in grid metres (tile (tx, ty) covers [tx, tx+1) x [ty, ty+1)). */
export function tileCentre(tx: number, ty: number): { gx: number; gy: number } {
  return { gx: tx + 0.5, gy: ty + 0.5 };
}

/** A prop as a depth-sortable drawable: base centre and footprint in grid metres. */
export function propDrawable(p: IsoProp): Drawable {
  return { id: p.id, gx: p.tx + p.w / 2, gy: p.ty + p.d / 2, w: p.w, d: p.d };
}
