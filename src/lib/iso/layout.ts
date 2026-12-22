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

export interface IsoProp {
  id: string;
  kind: "desk" | "chair" | "wait" | "shelf" | "libseat" | "board" | "arcade" | "plant" | "rug" | "lamp" | "clock" | "cooler" | "coffee";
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
  // Placeholder rotation in degrees; omitted means 0.
  facing?: PropFacing;
}

// Kinds that lie flat on the floor: they never block, and the floor pass draws them, outside the depth sort.
export const FLAT_KINDS: ReadonlySet<IsoProp["kind"]> = new Set(["rug"]);

export interface IsoZone {
  id: ZoneId;
  floor: "carpet" | "wood";
  // Tile rectangle of the zone's floor block.
  tx: number;
  ty: number;
  w: number;
  d: number;
  slots: IsoSlot[];
  // Where the zone's name hangs, in grid metres: on the wall the zone backs onto, or over the corridor in front of it.
  label: { gx: number; gy: number; z: number };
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
  // Slot cells of a zone, relative to the zone's top-left tile below the corridor. A slot's cell depends only on its
  // index, so growing a zone only adds cells; `row` and `col` are the slot's row of SLOTS_PER_ROW and its place in it.
  place: (row: number, col: number) => Placed;
  // Room decor on the corridor's back row, relative to the zone's left edge: fixed, never moves with headcount.
  decor: PropSpec[];
}

// Seat rotation for the way its occupant faces: a seat at facing 0 faces +gy ("sw"), and each quarter turn swings it
// a quarter round.
const SEAT_FACING: Partial<Record<Facing8, PropFacing>> = { sw: 0, nw: 90, ne: 180, se: 270 };

const seat = (kind: IsoProp["kind"], dx: number, dy: number, occupant: Facing8): PropSpec => ({ kind, dx, dy, w: 1, d: 1, blocks: false, facing: SEAT_FACING[occupant] });
const block = (kind: IsoProp["kind"], dx: number, dy: number, w = 1, d = 1, facing?: PropFacing): PropSpec => ({ kind, dx, dy, w, d, blocks: true, facing });
const flat = (kind: IsoProp["kind"], dx: number, dy: number, w: number, d: number, facing?: PropFacing): PropSpec => ({ kind, dx, dy, w, d, blocks: false, facing });

// Workstations: pods of two desk rows facing each other across a shared desk line, with an aisle after each pod.
// Every other pod is shifted one tile so the desk lines do not form one long grid. The free column beside a pod is the
// only way between its two sides, so the pod's plant stands at that column's aisle end, never between the desk rows.
const POD_DEPTH = 5;
const DESK_W = 7;
// Library and whiteboard rows are three tiles deep.
const ROW_DEPTH = 3;

// Waiting seats by column, for even and odd rows: loose groups of three, staggered both ways and row to row. They are
// spread wider than the seats need, so the widest name tags of neighbours can still be placed apart.
const WAIT_X = [
  [0, 3, 5],
  [1, 4, 5],
] as const;

// Library armchairs around the row's rug: two face each other across it, one faces the books.
const LIB_W = 7;
const LIB_SEATS: readonly { dx: number; dy: number; facing: Facing8 }[] = [
  { dx: 1, dy: 1, facing: "se" },
  { dx: 5, dy: 1, facing: "nw" },
  { dx: 4, dy: 2, facing: "ne" },
];

// Whiteboard groups along the left wall: the board stands side-on against the wall, the group faces its middle.
// Groups are spread and spaced four rows apart, wider than they need, so neighbours' name tags can still be placed apart.
const BOARD_W = 6;
const BOARD_ROW = 2;
const BOARD_GROUP: readonly { dx: number; dy: number; facing: Facing8 }[] = [
  { dx: 1, dy: 1, facing: "nw" },
  { dx: 2, dy: 0, facing: "nw" },
  { dx: 4, dy: 1, facing: "nw" },
];

// Library nooks along the back wall fill two bands, back then front, before the next pair starts further along gx.
const LIB_BANDS = 3;

// The L-shaped plan: whiteboards run down the left wall and the library along the back wall; desks, waiting and the
// arcade sit side by side in the centre. A two-tile corridor separates the centre from both wall zones. Every zone has a
// fixed origin, so a slot depends only on (zone, index): the library grows along the back wall, everything else grows
// away from it.
const CORRIDOR = 1;
const CENTRE: readonly ZoneId[] = ["workstation", "waiting", "arcade"];
const CENTRE_X0 = BOARD_W + CORRIDOR;
const CENTRE_Y0 = LIB_BANDS * ROW_DEPTH + CORRIDOR;
// Zone names hang this high: wall labels near the top of the wall, centre labels over the corridor in front.
const WALL_LABEL_Z = 2.2;
const CENTRE_LABEL_Z = 1;

const SPECS: Record<ZoneId, ZoneSpec> = {
  workstation: {
    floor: "carpet",
    width: DESK_W,
    place: (row, col) => {
      const pod = Math.floor(row / 2);
      const y0 = pod * POD_DEPTH;
      const x = (pod % 2) + col * 2;
      if (row % 2 === 0) {
        // Back row: sits facing the camera, desk turned towards them.
        const props = [seat("chair", x, y0, "sw"), block("desk", x, y0 + 1, 2, 1, 180)];
        if (col === 0) props.push(block("plant", pod % 2 ? 0 : DESK_W - 1, y0 + 4));
        return { slot: { dx: x, dy: y0, seated: true, facing: "sw" }, props };
      }
      return { slot: { dx: x, dy: y0 + 3, seated: true, facing: "ne" }, props: [block("desk", x, y0 + 2, 2, 1, 0), seat("chair", x, y0 + 3, "ne")] };
    },
    decor: [block("plant", 0, 0), block("lamp", DESK_W - 1, 0)],
  },
  waiting: {
    floor: "carpet",
    width: 6,
    // Mats are the same from every side, so they keep facing 0.
    place: (row, col) => {
      const x = WAIT_X[row % 2][col];
      const y = row * 2 + (col === 1 ? 1 : 0);
      const props = [flat("wait", x, y, 1, 1)];
      if (col === 0 && row % 2 === 0) props.push(flat("rug", 1, row * 2, 2, 2, 90));
      return { slot: { dx: x, dy: y, seated: false, facing: "sw" }, props };
    },
    decor: [block("cooler", 0, 0), block("coffee", 3, 0), block("plant", 5, 0)],
  },
  library: {
    floor: "wood",
    width: LIB_W,
    // A nook of three armchairs around a rug in front of a book wall; the first two seats bring its shelves, rug and lamp.
    place: (row, col) => {
      const x0 = Math.floor(row / LIB_BANDS) * LIB_W;
      const y0 = (row % LIB_BANDS) * ROW_DEPTH;
      const at = LIB_SEATS[col];
      const props: PropSpec[] = [];
      if (col === 0) props.push(flat("rug", x0 + 2, y0 + 1, 3, 1, 90), block("shelf", x0 + 1, y0), block("shelf", x0 + 2, y0));
      if (col === 1) props.push(block("shelf", x0 + 3, y0), block("shelf", x0 + 4, y0), block("lamp", x0 + LIB_W - 1, y0 + 1));
      props.push(seat("libseat", x0 + at.dx, y0 + at.dy, at.facing));
      return { slot: { dx: x0 + at.dx, dy: y0 + at.dy, seated: true, facing: at.facing }, props };
    },
    decor: [],
  },
  whiteboard: {
    floor: "wood",
    width: BOARD_W,
    place: (row, col) => {
      const y0 = row * BOARD_ROW;
      const at = BOARD_GROUP[col];
      const props = col === 0 ? [block("board", 0, y0, 1, 2, 270), flat("rug", 1, y0, 2, 2)] : [];
      return { slot: { dx: at.dx + (row % 2), dy: y0 + at.dy, seated: false, facing: at.facing }, props };
    },
    // The coffee corner in the back corner, above the first board (decor sits one row above the origin, so dy counts up).
    decor: [block("coffee", 0, -CENTRE_Y0 + 1), block("cooler", 2, -CENTRE_Y0 + 1), block("plant", 0, -CENTRE_Y0 + 3), block("clock", 1, -CENTRE_Y0 + 1)],
  },
  arcade: {
    floor: "wood",
    width: 9,
    // Cabinets with each player standing in front of their own; odd rows are shifted a tile along.
    place: (row, col) => {
      const x = 1 + col * 3 + (row % 2);
      const y = row * 2 + (col % 2);
      return { slot: { dx: x, dy: y + 1, seated: false, facing: "ne" }, props: [block("arcade", x, y)] };
    },
    decor: [block("plant", 0, 0)],
  },
};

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
  const addProp = (zone: ZoneId, index: number, spec: PropSpec, tx: number, ty: number) => {
    const { kind, w, d, blocks, facing } = spec;
    // A slot can own two props of one kind (the library's shelves), so later ones get a numbered id.
    let id = `${zone}:${index}:${kind}`;
    for (let n = 2; ids.has(id); n++) id = `${zone}:${index}:${kind}:${n}`;
    ids.add(id);
    const prop: IsoProp = { id, kind, zone, index, tx, ty, w, d, blocks };
    if (facing !== undefined) prop.facing = facing;
    props.push(prop);
    if (blocks) for (let x = tx; x < tx + w; x++) for (let y = ty; y < ty + d; y++) blocked.add(tileKey(x, y));
  };

  // Each zone's slot and prop origin; centre zones keep their first row for decor, so their slots start one row lower.
  const origin = {} as Record<ZoneId, { x: number; y: number }>;
  // Whiteboards start below the library band, leaving the back corner to the coffee corner.
  origin.whiteboard = { x: 0, y: CENTRE_Y0 };
  origin.library = { x: BOARD_W, y: 0 };
  let cx = CENTRE_X0;
  for (const id of CENTRE) {
    origin[id] = { x: cx, y: CENTRE_Y0 + 1 };
    cx += SPECS[id].width;
  }

  let width = cx;
  let height = CENTRE_Y0 + 1;
  for (const id of ZONE_ORDER) {
    const spec = SPECS[id];
    const o = origin[id];
    const zone: IsoZone = { id, floor: spec.floor, tx: o.x, ty: o.y, w: spec.width, d: 0, slots: [], label: { gx: 0, gy: 0, z: 0 } };
    for (const dec of spec.decor) addProp(id, -1, dec, o.x + dec.dx, o.y - 1 + dec.dy);
    for (let index = 0; index < capacity; index++) {
      const placed = spec.place(Math.floor(index / SLOTS_PER_ROW), index % SLOTS_PER_ROW);
      const tx = o.x + placed.slot.dx;
      const ty = o.y + placed.slot.dy;
      zone.slots.push({ key: `${id}:${index}`, zone: id, index, tx, ty, seated: placed.slot.seated, facing: placed.slot.facing });
      // Keep a walkable tile beyond the furthest slot or prop on both axes.
      width = Math.max(width, tx + 2);
      height = Math.max(height, ty + 2);
      for (const p of placed.props) {
        addProp(id, index, p, o.x + p.dx, o.y + p.dy);
        width = Math.max(width, o.x + p.dx + p.w + 1);
        height = Math.max(height, o.y + p.dy + p.d + 1);
      }
    }
    zones[id] = zone;
  }

  // Floor blocks: the wall zones run the length of their wall; centre zones fill down to the far edge, decor row included.
  Object.assign(zones.whiteboard, { tx: 0, ty: 0, w: BOARD_W, d: height, label: { gx: 0.1, gy: CENTRE_Y0 + 9, z: WALL_LABEL_Z } });
  Object.assign(zones.library, { tx: BOARD_W, ty: 0, w: width - BOARD_W, d: LIB_BANDS * ROW_DEPTH });
  zones.library.label = { gx: BOARD_W + zones.library.w / 2, gy: 0.1, z: WALL_LABEL_Z };
  for (const id of CENTRE) {
    const z = zones[id];
    Object.assign(z, { ty: CENTRE_Y0, d: height - CENTRE_Y0, label: { gx: z.tx + z.w / 2, gy: CENTRE_Y0 - 0.5, z: CENTRE_LABEL_Z } });
  }
  const walkable = new Set<number>();
  for (let tx = 0; tx < width; tx++) {
    for (let ty = 0; ty < height; ty++) {
      if (!blocked.has(tileKey(tx, ty))) walkable.add(tileKey(tx, ty));
    }
  }

  // Full walls on the two back edges; half-height dividers between the centre zones.
  const walls: WallSegment[] = [];
  for (let tx = 0; tx < width; tx++) walls.push({ tx, ty: 0, edge: "gy", height: "full" });
  for (let ty = 0; ty < height; ty++) walls.push({ tx: 0, ty, edge: "gx", height: "full" });
  for (const id of CENTRE.slice(1)) {
    for (let ty = CENTRE_Y0; ty < height; ty++) walls.push({ tx: zones[id].tx, ty, edge: "gx", height: "half" });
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
