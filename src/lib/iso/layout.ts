// Dynamic iso layout: five activity zones whose slot count follows the online agent count.
// Slot positions depend only on (zone, index), so growing the layout never moves an existing slot.

import type { ZoneId } from "@/lib/pixel-scene-layout";
import type { GridBounds } from "@/lib/iso/projection";
import type { Drawable } from "@/lib/iso/depth";
import type { PropFacing } from "@/lib/iso/assets/types";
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

export type DecorKind = "plant" | "rug" | "lamp" | "clock" | "cooler" | "coffee";

export interface IsoProp {
  id: string;
  kind: "desk" | "chair" | "wait" | "shelf" | "libseat" | "board" | "arcade" | DecorKind;
  zone: ZoneId;
  // Slot index the prop belongs to, or -1 for room decor that does not depend on headcount.
  index: number;
  tx: number;
  ty: number;
  // Footprint in tiles along gx and gy, after `facing`.
  w: number;
  d: number;
  // A blocking prop's tiles are not walkable; seats, rugs and mats sit under an agent.
  blocks: boolean;
  // Placeholder rotation; omitted means the kind's default.
  facing?: PropFacing;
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

// Slot cells of a zone, relative to the zone's top-left tile. A slot's cell depends only on its index, so growing a
// zone only adds cells; `row` and `col` are the slot's row of SLOTS_PER_ROW and its place in that row.
interface PropSpec {
  kind: IsoProp["kind"];
  dx: number;
  dy: number;
  w: number;
  d: number;
  blocks: boolean;
  facing?: PropFacing;
}

interface Placed {
  slot: { dx: number; dy: number; seated: boolean; facing: Facing8 };
  props: PropSpec[];
}

interface ZoneSpec {
  floor: IsoZone["floor"];
  width: number;
  place: (row: number, col: number) => Placed;
  // Room decor on the corridor's back row, relative to the zone's left edge: fixed, never moves with headcount.
  decor: PropSpec[];
}

const seat = (kind: IsoProp["kind"], dx: number, dy: number, facing?: PropFacing): PropSpec => ({ kind, dx, dy, w: 1, d: 1, blocks: false, facing });
const block = (kind: IsoProp["kind"], dx: number, dy: number, w: number, d: number, facing?: PropFacing): PropSpec => ({ kind, dx, dy, w, d, blocks: true, facing });
const flat = (kind: IsoProp["kind"], dx: number, dy: number, w: number, d: number, facing?: PropFacing): PropSpec => ({ kind, dx, dy, w, d, blocks: false, facing });

// Workstations: pods of two desk rows facing each other across a shared desk line, with an aisle after each pod.
// Every other pod is shifted one tile so the desk lines do not form one long grid. The free column beside a pod is the
// only way between its two sides, so the pod's plant stands in the aisle, never in that column.
const POD_DEPTH = 5;
// Library and whiteboard rows are three tiles deep.
const ROW3 = 3;

const SPECS: Record<ZoneId, ZoneSpec> = {
  workstation: {
    floor: "carpet",
    width: 7,
    place: (row, col) => {
      const pod = Math.floor(row / 2);
      const y0 = pod * POD_DEPTH;
      const x = (pod % 2) + col * 2;
      const props: Placed["props"] = [];
      if (row % 2 === 0) {
        // Back row: sits facing the camera, desk turned towards them.
        props.push(seat("chair", x, y0, 0), block("desk", x, y0 + 1, 2, 1, 180));
        if (col === 0) props.push(block("plant", pod % 2 ? 0 : 6, y0 + 4, 1, 1));
        return { slot: { dx: x, dy: y0, seated: true, facing: "sw" }, props };
      }
      props.push(block("desk", x, y0 + 2, 2, 1, 0), seat("chair", x, y0 + 3, 180));
      return { slot: { dx: x, dy: y0 + 3, seated: true, facing: "ne" }, props };
    },
    decor: [block("plant", 0, 0, 1, 1), block("lamp", 6, 0, 1, 1)],
  },
  waiting: {
    floor: "carpet",
    width: 6,
    // Loose groups of three seats, staggered in both directions and row to row, with a rug every other row.
    place: (row, col) => {
      // Spread wider than the seats need, so the widest name tags of neighbours can still be placed apart.
      const x = (row % 2 ? [1, 4, 5] : [0, 3, 5])[col];
      const y = row * 2 + (col === 1 ? 1 : 0);
      const props: Placed["props"] = [seat("wait", x, y)];
      if (col === 0 && row % 2 === 0) props.push(flat("rug", 1, row * 2, 2, 2, 90));
      return { slot: { dx: x, dy: y, seated: false, facing: "sw" }, props };
    },
    decor: [block("cooler", 0, 0, 1, 1), block("coffee", 3, 0, 1, 1), block("plant", 5, 0, 1, 1)],
  },
  library: {
    floor: "wood",
    width: 7,
    // A book wall at the back of each row, and three armchairs around a rug: two face each other, one faces the books.
    place: (row, col) => {
      const y0 = row * ROW3;
      const props: Placed["props"] = [];
      const at = [
        { dx: 1, dy: y0 + 1, facing: "se" as const, seatFacing: 270 as const },
        { dx: 5, dy: y0 + 1, facing: "nw" as const, seatFacing: 90 as const },
        { dx: 4, dy: y0 + 2, facing: "ne" as const, seatFacing: 180 as const },
      ][col];
      if (col === 0) props.push(flat("rug", 2, y0 + 1, 3, 1, 90), block("shelf", 1, y0, 1, 1), block("shelf", 2, y0, 1, 1));
      if (col === 1) props.push(block("shelf", 3, y0, 1, 1), block("shelf", 4, y0, 1, 1), block("lamp", 6, y0 + 1, 1, 1));
      props.push(seat("libseat", at.dx, at.dy, at.seatFacing));
      return { slot: { dx: at.dx, dy: at.dy, seated: true, facing: at.facing }, props };
    },
    decor: [block("lamp", 0, 0, 1, 1), block("plant", 6, 0, 1, 1)],
  },
  whiteboard: {
    floor: "wood",
    width: 8,
    // A board turned side-on with a small standing group in front of it. Alternate rows turn the board to face the
    // other way from the far side of the zone, so boards and groups are not lined up behind each other.
    place: (row, col) => {
      const y0 = row * ROW3;
      const flip = row % 2 === 1;
      const x = (dx: number) => (flip ? 7 - dx : dx);
      const stand = [
        // Each faces the board's middle; mirroring the row mirrors the heading across gx.
        { dx: 2, dy: y0, facing: flip ? ("s" as const) : ("w" as const) },
        { dx: 2, dy: y0 + 1, facing: flip ? ("se" as const) : ("nw" as const) },
        { dx: 1, dy: y0 + 2, facing: flip ? ("e" as const) : ("n" as const) },
      ][col];
      const props: Placed["props"] = col === 0 ? [block("board", x(0), y0, 1, 2, flip ? 90 : 270), flat("rug", flip ? 5 : 1, y0, 2, 2)] : [];
      return { slot: { dx: x(stand.dx), dy: stand.dy, seated: false, facing: stand.facing }, props };
    },
    decor: [block("clock", 1, 0, 1, 1)],
  },
  arcade: {
    floor: "wood",
    width: 7,
    // Cabinets with each player standing in front of their own; odd rows are shifted two tiles along.
    place: (row, col) => {
      const x = col * 2 + (row % 2) * 2;
      return { slot: { dx: x, dy: row * 2 + 1, seated: false, facing: "ne" }, props: [block("arcade", x, row * 2, 1, 1)] };
    },
    decor: [block("plant", 6, 0, 1, 1)],
  },
};

// Rows 0-1 are the corridor that joins the zones; zone blocks start below it. Decor stands only on row 0.
const CORRIDOR_ROWS = 2;

/** Slots per zone for `onlineCount` agents: 10% headroom in integer maths (20 * 1.1 is not exactly 22 in floats). */
export function layoutCapacity(onlineCount: number): number {
  const count = Number.isNaN(onlineCount) ? 0 : Math.min(MAX_AGENTS, Math.max(0, Math.floor(onlineCount)));
  return Math.max(MIN_CAPACITY, Math.ceil((count * 11) / 10));
}

/** `minCapacity` keeps slots a caller has already handed out; it never shrinks the layout below that many (clamped like the count). */
export function buildLayout(onlineAgentCount: number, minCapacity = 0): IsoLayout {
  const capacity = Math.max(layoutCapacity(onlineAgentCount), Math.min(minCapacity, layoutCapacity(MAX_AGENTS)));
  const zones = {} as Record<ZoneId, IsoZone>;
  const props: IsoProp[] = [];
  const blocked = new Set<number>();
  const ids = new Set<string>();
  const addProp = (zone: ZoneId, index: number, kind: IsoProp["kind"], tx: number, ty: number, w: number, d: number, blocks: boolean, facing?: PropFacing) => {
    // A slot can own two props of one kind (the library's shelves), so later ones get a numbered id.
    let id = `${zone}:${index}:${kind}`;
    for (let n = 2; ids.has(id); n++) id = `${zone}:${index}:${kind}:${n}`;
    ids.add(id);
    props.push({ id, kind, zone, index, tx, ty, w, d, blocks, ...(facing === undefined ? {} : { facing }) });
    if (blocks) for (let x = tx; x < tx + w; x++) for (let y = ty; y < ty + d; y++) blocked.add(tileKey(x, y));
  };

  let x0 = 0;
  let depth = 0;
  for (const id of ZONE_ORDER) {
    const spec = SPECS[id];
    const zone: IsoZone = { id, floor: spec.floor, tx: x0, ty: CORRIDOR_ROWS, w: spec.width, d: 0, slots: [] };
    for (const dec of spec.decor) addProp(id, -1, dec.kind, x0 + dec.dx, dec.dy, dec.w, dec.d, dec.blocks, dec.facing);
    for (let index = 0; index < capacity; index++) {
      const placed = spec.place(Math.floor(index / SLOTS_PER_ROW), index % SLOTS_PER_ROW);
      const tx = x0 + placed.slot.dx;
      const ty = CORRIDOR_ROWS + placed.slot.dy;
      zone.slots.push({ key: `${id}:${index}`, zone: id, index, tx, ty, seated: placed.slot.seated, facing: placed.slot.facing });
      zone.d = Math.max(zone.d, placed.slot.dy + 2);
      for (const p of placed.props) {
        addProp(id, index, p.kind, x0 + p.dx, CORRIDOR_ROWS + p.dy, p.w, p.d, p.blocks, p.facing);
        zone.d = Math.max(zone.d, p.dy + p.d + 1);
      }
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
