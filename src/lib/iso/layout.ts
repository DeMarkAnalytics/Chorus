// Dynamic iso layout: five activity zones whose slot count follows the online agent count.
// Slot positions depend only on (zone, index), so growing the layout never moves an existing slot.

import { assignHomeSlots, type ZoneId } from "@/lib/pixel-scene-layout";
import type { GridBounds } from "@/lib/iso/projection";
import { tileKey, type Facing8, type WallEdge } from "@/lib/iso/path";

export { assignHomeSlots };
export type { ZoneId };

// Slots per zone = ceil(count * 1.1), never fewer than this, so an empty scene still shows its zones.
export const MIN_CAPACITY = 4;
// Slots across one row of a zone; a zone grows by adding rows, away from the corridor.
export const SLOTS_PER_ROW = 3;
export const ZONE_ORDER: readonly ZoneId[] = ["workstation", "waiting", "library", "whiteboard", "arcade"];

/** Prop facing in 90° steps from the baked default, which looks toward +gy (the camera side). */
export type Facing4 = 0 | 1 | 2 | 3;

export interface IsoSlot {
  key: string; // `${zone}:${index}`
  zone: ZoneId;
  index: number;
  tx: number;
  ty: number;
  seated: boolean;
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
  facing: Facing4;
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

export interface IsoLayout {
  capacity: number;
  zones: Record<ZoneId, IsoZone>;
  props: IsoProp[];
  walkable: ReadonlySet<string>;
  walls: (WallEdge & { height: "full" | "half" })[];
  // Floor area in grid metres, from the back corner.
  bounds: GridBounds;
}

interface Furniture {
  kind: IsoProp["kind"];
  dx: number;
  dy: number;
  w: number;
  d: number;
}

interface ZoneSpec {
  floor: IsoZone["floor"];
  cellW: number;
  cellD: number;
  furniture?: Furniture;
  slot: { dx: number; dy: number; seated: boolean; facing: Facing8; seat?: IsoProp["kind"] };
}

// Per-slot cell of each zone, in tiles. Furniture tiles block; the slot tile never overlaps them.
const SPECS: Record<ZoneId, ZoneSpec> = {
  workstation: {
    floor: "carpet",
    cellW: 3,
    cellD: 3,
    furniture: { kind: "desk", dx: 0, dy: 0, w: 2, d: 1 },
    slot: { dx: 0, dy: 1, seated: true, facing: "ne", seat: "chair" },
  },
  waiting: { floor: "carpet", cellW: 2, cellD: 2, slot: { dx: 0, dy: 0, seated: false, facing: "sw", seat: "wait" } },
  library: {
    floor: "wood",
    cellW: 2,
    cellD: 3,
    furniture: { kind: "shelf", dx: 0, dy: 0, w: 1, d: 1 },
    slot: { dx: 0, dy: 1, seated: true, facing: "ne", seat: "libseat" },
  },
  whiteboard: {
    floor: "wood",
    cellW: 3,
    cellD: 2,
    furniture: { kind: "board", dx: 0, dy: 0, w: 2, d: 1 },
    slot: { dx: 0, dy: 1, seated: false, facing: "ne" },
  },
  arcade: {
    floor: "wood",
    cellW: 2,
    cellD: 2,
    furniture: { kind: "arcade", dx: 0, dy: 0, w: 1, d: 1 },
    slot: { dx: 0, dy: 1, seated: false, facing: "ne" },
  },
};

// Row 0 is the corridor that joins the zones; zone blocks start below it.
const CORRIDOR_ROWS = 1;

/** Slots per zone for `onlineCount` agents: 10% headroom in integer maths (20 * 1.1 is not exactly 22 in floats). */
export function layoutCapacity(onlineCount: number): number {
  const count = Number.isFinite(onlineCount) ? Math.max(0, Math.floor(onlineCount)) : 0;
  return Math.max(MIN_CAPACITY, Math.ceil((count * 11) / 10));
}

export function buildLayout(onlineAgentCount: number): IsoLayout {
  const capacity = layoutCapacity(onlineAgentCount);
  const rows = Math.ceil(capacity / SLOTS_PER_ROW);
  const zones = {} as Record<ZoneId, IsoZone>;
  const props: IsoProp[] = [];
  const blocked = new Set<string>();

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
      const slot = { tx: cx + spec.slot.dx, ty: cy + spec.slot.dy };
      zone.slots.push({ key: `${id}:${index}`, zone: id, index, ...slot, seated: spec.slot.seated, facing: spec.slot.facing });
      const add = (kind: IsoProp["kind"], tx: number, ty: number, w: number, d: number, blocks: boolean) => {
        props.push({ id: `${id}:${index}:${kind}`, kind, zone: id, index, tx, ty, w, d, facing: 0, blocks });
        if (blocks) for (let x = tx; x < tx + w; x++) for (let y = ty; y < ty + d; y++) blocked.add(tileKey(x, y));
      };
      if (spec.furniture) {
        const f = spec.furniture;
        add(f.kind, cx + f.dx, cy + f.dy, f.w, f.d, true);
      }
      if (spec.slot.seat) add(spec.slot.seat, slot.tx, slot.ty, 1, 1, false);
    }
    zones[id] = zone;
    x0 += zone.w;
    depth = Math.max(depth, zone.d);
  }

  const width = x0;
  const height = CORRIDOR_ROWS + depth;
  const walkable = new Set<string>();
  for (let tx = 0; tx < width; tx++) {
    for (let ty = 0; ty < height; ty++) {
      if (!blocked.has(tileKey(tx, ty))) walkable.add(tileKey(tx, ty));
    }
  }

  // Outer walls stand at the back corner; half-height dividers separate zones below the open corridor.
  const walls: IsoLayout["walls"] = [];
  for (let tx = 0; tx < width; tx++) walls.push({ tx, ty: 0, edge: "gy", height: "full" });
  for (let ty = 0; ty < height; ty++) walls.push({ tx: 0, ty, edge: "gx", height: "full" });
  for (const id of ZONE_ORDER.slice(1)) {
    for (let ty = CORRIDOR_ROWS; ty < height; ty++) walls.push({ tx: zones[id].tx, ty, edge: "gx", height: "half" });
  }

  return { capacity, zones, props, walkable, walls, bounds: { minGx: 0, minGy: 0, maxGx: width, maxGy: height } };
}
