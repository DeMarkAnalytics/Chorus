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
  // Id of the furniture the agent settles at: its seat, its stool or its arcade cabinet. A place at a whiteboard has none.
  prop?: string;
}

/** A tile to settle on, and the way to face there. */
export interface IsoSpot {
  tx: number;
  ty: number;
  facing: Facing8;
}

export interface IsoBoard {
  // Id of the board's prop.
  prop: string;
  // Index of the first of its places in the whiteboard zone's slots; the rest follow, at most BOARD_PLACES in all.
  first: number;
  // The two places within reach of the board. They come from where the board hangs, not from the slot list, so the
  // last board has both even when it has fewer places than a full one.
  write: readonly IsoSpot[];
}

export interface IsoProp {
  id: string;
  kind: "desk" | "chair" | "wait" | "shelf" | "libseat" | "board" | "arcade" | "plant" | "rug" | "lamp" | "clock" | "cooler" | "coffee";
  zone: ZoneId;
  // Slot index the prop belongs to, or -1 for room decor that does not depend on headcount.
  index: number;
  tx: number;
  ty: number;
  // Footprint in tiles along gx and gy, after `facing`. Something mounted on a wall has a thin one, hard against the wall.
  w: number;
  d: number;
  // A blocking prop's tiles are not walkable; seats, rugs and mats sit under an agent.
  blocks: boolean;
  // Quarter turns about the base centre, in degrees; omitted means 0. See PropFacing for which way the front points.
  facing?: PropFacing;
  // Which of the kind's art variants to draw; omitted means the slot index picks one.
  variant?: number;
  // Hangs on a wall, so it casts no shadow on the floor.
  mounted?: true;
  // Base centre in grid metres, when the art does not lie in the middle of the footprint: a rug laid to one side of
  // the area it belongs to. The footprint still sizes the room.
  at?: { gx: number; gy: number };
  // Id of a prop that is drawn over this one whatever their footprints say: the desk a chair is pulled up to, when
  // the desk is the nearer of the two. An agent in that chair, and on its way into or out of it, is drawn under the
  // same desk (targets.ts).
  under?: string;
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

export interface TileRect {
  tx: number;
  ty: number;
  w: number;
  d: number;
}

export interface IsoLayout {
  capacity: number;
  zones: Record<ZoneId, IsoZone>;
  props: IsoProp[];
  // The whiteboards, in slot order.
  boards: IsoBoard[];
  walkable: ReadonlySet<number>;
  walls: WallSegment[];
  // The room's floor, as tile rectangles that do not overlap. Once the library is longer than the centre is wide the
  // room is an L, and the corner of `bounds` in front of the library, beside the centre, is not part of it.
  floors: readonly TileRect[];
  // The box round the floor in grid metres, from the back corner.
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
  variant?: number;
  mounted?: true;
  // Base centre relative to the zone's origin tile, when it is not the middle of the footprint.
  at?: { dx: number; dy: number };
  // Kind of the slot's own prop that is drawn over this one, whatever their footprints say.
  under?: IsoProp["kind"];
}

interface Placed {
  slot: { dx: number; dy: number; seated: boolean; facing: Facing8 };
  props: PropSpec[];
  // With a board: the tiles to write at, relative to the zone's origin tile.
  write?: readonly { dx: number; dy: number; facing: Facing8 }[];
}

// The furniture an agent settles at, where a slot brings some.
const SETTLE_KINDS: ReadonlySet<IsoProp["kind"]> = new Set(["chair", "libseat", "wait", "arcade"]);

interface ZoneSpec {
  floor: IsoZone["floor"];
  width: number;
  // The slot at `index` and the props it brings, relative to the zone's origin tile. A slot's cell depends only on
  // its index, so growing a zone only adds cells.
  place: (index: number) => Placed;
  // Room decor, relative to the tile one row behind the zone's origin: fixed, never moves with headcount.
  decor: PropSpec[];
}

// Seat rotation for the way its occupant faces: a seat at facing 0 faces +gy ("sw"), and each quarter turn swings its
// front towards +gx ("se"), then -gy ("ne"), then -gx ("nw").
const SEAT_FACING: Partial<Record<Facing8, PropFacing>> = { sw: 0, se: 90, ne: 180, nw: 270 };

const seat = (kind: IsoProp["kind"], dx: number, dy: number, occupant: Facing8): PropSpec => ({ kind, dx, dy, w: 1, d: 1, blocks: false, facing: SEAT_FACING[occupant] });
const block = (kind: IsoProp["kind"], dx: number, dy: number, w = 1, d = 1, facing?: PropFacing): PropSpec => ({ kind, dx, dy, w, d, blocks: true, facing });
const flat = (kind: IsoProp["kind"], dx: number, dy: number, w: number, d: number, facing?: PropFacing): PropSpec => ({ kind, dx, dy, w, d, blocks: false, facing });
const hung = (spec: PropSpec): PropSpec => ({ ...spec, mounted: true });

// Desks: benches of eight, four a side, facing each other across a shared desk line, with an aisle after each bench.
// Every other bench is shifted one tile so the desk lines do not form one long grid. That leaves a free column beside
// each bench, and the bench's plant stands in it.
const BENCH = 8;
const BENCH_SIDE = BENCH / 2;
const BENCH_DEPTH = 5;
const DESK_W = 9;
// A desk is two tiles wide with its screen and keyboard in the middle, and a little over half a metre deep in the
// middle of its tile row. Its chair's tile is the first of the two, a full tile row away. So the chair is drawn half a
// tile along, at the middle of the desk, and this far towards it: the hands then come down on the keyboard.
const CHAIR_ALONG = 0.5;
const CHAIR_IN = 0.55;
// A desk chair as it is drawn: `towards` is +1 when its desk is the next row (+gy), -1 when it is the row before.
const deskChair = (x: number, y: number, occupant: Facing8, towards: 1 | -1): PropSpec => ({
  ...seat("chair", x, y, occupant),
  at: { dx: x + 0.5 + CHAIR_ALONG, dy: y + 0.5 + towards * CHAIR_IN },
});

// Library: one band along the back-right wall. A bay is five wall tiles (four shelves, then a lamp) with a ring of six
// reading seats round a rug in front of it: two face each other across the rug, two face the books, two sit with
// their backs to them. Every place is a seat, because the reading clip is a seated one.
const LIB_BAY = 5;
const LIB_D = 4;
const LIB_SEATS: readonly { dx: number; dy: number; facing: Facing8 }[] = [
  { dx: 0, dy: 2, facing: "se" },
  { dx: 3, dy: 2, facing: "nw" },
  { dx: 1, dy: 1, facing: "sw" },
  { dx: 1, dy: 3, facing: "ne" },
  { dx: 2, dy: 3, facing: "ne" },
  { dx: 2, dy: 1, facing: "sw" },
];
// The book wall is part of the room, not of a bay: it runs the whole back-right wall whatever the headcount, in the
// bays' rhythm of four shelves (by variant) and a lamp.
const LIB_WALL: readonly (number | "lamp")[] = [0, 1, 0, 2, "lamp"];
const bookWall = (x: number): PropSpec => {
  const at = LIB_WALL[x % LIB_BAY];
  return at === "lamp" ? block("lamp", x, 0) : { ...block("shelf", x, 0), variant: at };
};

// Whiteboards: boards mounted on the back-left wall, one every BOARD_PITCH tiles, with six standing places in an arc
// on the rug in front of each. The wall-mounted variant is named, because the slot index would alternate it with the
// wheeled one.
const BOARD_W = 4;
const BOARD_PITCH = 4;
const WALL_BOARD = 1;
// Footprint depth of something mounted on a wall: thin, so the depth sort sees it against the wall, not out in the room.
const WALL_MOUNT = 0.2;
const BOARD_SLOTS: readonly { dx: number; dy: number; facing: Facing8 }[] = [
  { dx: 1, dy: 1, facing: "nw" },
  { dx: 3, dy: 2, facing: "nw" },
  { dx: 2, dy: 3, facing: "n" },
  { dx: 1, dy: 2, facing: "nw" },
  { dx: 2, dy: 0, facing: "w" },
  { dx: 3, dy: 1, facing: "nw" },
];
export const BOARD_PLACES = BOARD_SLOTS.length;
// The two tiles against a board, where the hand reaches it: the tiles of the first and fourth standing places.
const BOARD_WRITE = [BOARD_SLOTS[0], BOARD_SLOTS[3]];

// The L-shaped plan: whiteboards run down the back-left wall and the library along the back-right wall; desks, waiting
// and the arcade sit side by side in the centre, behind a one-tile corridor. Every zone has a fixed origin, so a slot
// depends only on (zone, index): the library grows along its wall, everything else grows away from it.
const CORRIDOR = 1;
const CENTRE: readonly ZoneId[] = ["workstation", "waiting", "arcade"];
const CENTRE_X0 = BOARD_W + CORRIDOR;
const CENTRE_Y0 = LIB_D + CORRIDOR;
// Zone names hang this high: wall labels near the top of the wall, centre labels over the corridor in front.
const WALL_LABEL_Z = 2.2;
const CENTRE_LABEL_Z = 1;

// The back corner, in room tiles: the coffee point against the back-right wall, with the clock hung on that wall above
// it. The clock blocks nothing.
const CORNER: readonly PropSpec[] = [block("coffee", 1, 0), block("cooler", 2, 0), block("plant", 0, 1), hung(flat("clock", 3, 0, 1, WALL_MOUNT))];

// Stools in a waiting row, and cabinets in an arcade bank.
const WAIT_ROW = 3;
const BANK = 3;
// Where a bank's two rugs lie: their centres along the bank from its first tile, and across the players' row from the
// cabinets' tile row.
const RUG_ENDS = [0.5, 2.5];
const RUG_ROW = 1.3;

const SPECS: Record<ZoneId, ZoneSpec> = {
  workstation: {
    floor: "carpet",
    width: DESK_W,
    place: (i) => {
      const bench = Math.floor(i / BENCH);
      const y0 = bench * BENCH_DEPTH;
      const x = (bench % 2) + (i % BENCH_SIDE) * 2;
      if (i % BENCH < BENCH_SIDE) {
        // Back side: sits facing the camera, desk turned towards them.
        // The desk is nearer the camera than the chair pulled up to it, and is drawn over it.
        const props = [{ ...deskChair(x, y0, "sw", 1), under: "desk" as const }, block("desk", x, y0 + 1, 2, 1, 180)];
        if (i % BENCH === 0) props.push(block("plant", bench % 2 ? 0 : DESK_W - 1, y0 + 3));
        return { slot: { dx: x, dy: y0, seated: true, facing: "sw" }, props };
      }
      return { slot: { dx: x, dy: y0 + 3, seated: true, facing: "ne" }, props: [block("desk", x, y0 + 2, 2, 1, 0), deskChair(x, y0 + 3, "ne", -1)] };
    },
    decor: [block("plant", 0, 0), block("lamp", DESK_W - 1, 0)],
  },
  waiting: {
    floor: "carpet",
    width: 5,
    // Two rows of three stools facing each other across a rug; a group every four tiles.
    place: (i) => {
      const y0 = Math.floor(i / (2 * WAIT_ROW)) * 4;
      const back = i % (2 * WAIT_ROW) < WAIT_ROW;
      const col = i % WAIT_ROW;
      const y = back ? y0 : y0 + 2;
      const props = [seat("wait", 1 + col, y, back ? "sw" : "ne")];
      if (back && col === 0) props.push(flat("rug", 1, y0 + 1, 3, 1, 90));
      return { slot: { dx: 1 + col, dy: y, seated: true, facing: back ? "sw" : "ne" }, props };
    },
    decor: [block("cooler", 0, 0), block("coffee", 2, 0), block("plant", 4, 0)],
  },
  library: {
    floor: "wood",
    width: LIB_BAY,
    // A bay's first seat brings its rug.
    place: (i) => {
      const x0 = Math.floor(i / LIB_SEATS.length) * LIB_BAY;
      const at = LIB_SEATS[i % LIB_SEATS.length];
      const props = [seat("libseat", x0 + at.dx, at.dy, at.facing)];
      if (i % LIB_SEATS.length === 0) props.push(flat("rug", x0 + 1, 2, 2, 1, 90));
      return { slot: { dx: x0 + at.dx, dy: at.dy, seated: true, facing: at.facing }, props };
    },
    decor: [],
  },
  whiteboard: {
    floor: "wood",
    width: BOARD_W,
    // The first board starts one tile down the wall, clear of the coffee point in the corner. A group's first place
    // brings its board, turned to face the room, and its rug.
    place: (i) => {
      const y0 = 1 + Math.floor(i / BOARD_SLOTS.length) * BOARD_PITCH;
      const at = BOARD_SLOTS[i % BOARD_SLOTS.length];
      const first = i % BOARD_SLOTS.length === 0;
      const slot = { dx: at.dx, dy: y0 + at.dy, seated: false, facing: at.facing };
      if (!first) return { slot, props: [] };
      const props = [hung({ ...block("board", 0, y0 + 1, WALL_MOUNT, 2, 90), variant: WALL_BOARD }), flat("rug", 1, y0 + 1, 2, 2)];
      return { slot, props, write: BOARD_WRITE.map((w) => ({ ...w, dy: y0 + w.dy })) };
    },
    decor: [],
  },
  arcade: {
    floor: "wood",
    width: 9,
    // Banks of three cabinets shoulder to shoulder, a player in front of each on the bank's rug. Two banks to a line
    // with a one-tile aisle between, and lines three tiles apart (cabinet, player, walkway).
    place: (i) => {
      // Slots fill a bank, then the bank in front of it, before the pair across the aisle.
      const bank = Math.floor(i / BANK);
      const col = i % BANK;
      const x0 = 1 + (Math.floor(bank / 2) % 2) * 4;
      const y = ((bank % 2) + 2 * Math.floor(bank / 4)) * 3;
      const props = [block("arcade", x0 + col, y)];
      // The rug art is 2 m long and a bank is 3 m wide, so a bank has two, end to end. They lie towards the cabinets,
      // where the players stand, and the pair shares the footprint of the players' row.
      if (col === 0) for (const end of RUG_ENDS) props.push({ ...flat("rug", x0, y + 1, 3, 1, 90), at: { dx: x0 + end, dy: y + RUG_ROW } });
      return { slot: { dx: x0 + col, dy: y + 1, seated: false, facing: "ne" }, props };
    },
    // At the far end of the row, clear of the cabinets: one tile further back along a cabinet's diagonal it would be
    // hidden behind it.
    decor: [block("plant", 8, 0)],
  },
};

/** Slots per zone for `onlineCount` agents: 10% headroom in integer maths (20 * 1.1 is not exactly 22 in floats). */
export function layoutCapacity(onlineCount: number): number {
  const count = Number.isNaN(onlineCount) ? 0 : Math.min(MAX_AGENTS, Math.max(0, Math.floor(onlineCount)));
  return Math.max(MIN_CAPACITY, Math.ceil((count * 11) / 10));
}

/** One past the highest home index in use: the layout must have at least this many slots. */
export function slotsInUse(agents: readonly { home: number }[]): number {
  return agents.reduce((n, a) => Math.max(n, a.home + 1), 0);
}

/** The zone a tile is in; undefined in a corridor and outside the room. */
export function zoneAt(zones: readonly IsoZone[], tx: number, ty: number): IsoZone | undefined {
  return zones.find((z) => tx >= z.tx && tx < z.tx + z.w && ty >= z.ty && ty < z.ty + z.d);
}

/** Slots per zone of the layout for `onlineCount` agents that also keeps `minCapacity` slots (clamped like the count). */
export function roomCapacity(onlineCount: number, minCapacity = 0): number {
  return Math.max(layoutCapacity(onlineCount), Math.min(minCapacity, layoutCapacity(MAX_AGENTS)));
}

/** `minCapacity` keeps slots a caller has already handed out; it never shrinks the layout below that many (clamped like the count). */
export function buildLayout(onlineAgentCount: number, minCapacity = 0): IsoLayout {
  const capacity = roomCapacity(onlineAgentCount, minCapacity);
  const zones = {} as Record<ZoneId, IsoZone>;
  const props: IsoProp[] = [];
  const boards: IsoBoard[] = [];
  const blocked = new Set<number>();
  const idCount = new Map<string, number>();
  const addProp = (zone: ZoneId, index: number, spec: PropSpec, tx: number, ty: number): IsoProp => {
    const { kind, w, d, blocks, facing, variant, mounted, at, under } = spec;
    // Room decor can repeat a kind (the book wall's shelves), so later ones get a numbered id, in the order they are added.
    const base = `${zone}:${index}:${kind}`;
    const n = (idCount.get(base) ?? 0) + 1;
    idCount.set(base, n);
    const id = n === 1 ? base : `${base}:${n}`;
    const prop: IsoProp = { id, kind, zone, index, tx, ty, w, d, blocks };
    if (facing !== undefined) prop.facing = facing;
    if (variant !== undefined) prop.variant = variant;
    if (mounted) prop.mounted = true;
    if (at) prop.at = { gx: tx - spec.dx + at.dx, gy: ty - spec.dy + at.dy };
    if (under) prop.under = `${zone}:${index}:${under}`;
    props.push(prop);
    if (blocks) for (let x = tx; x < tx + w; x++) for (let y = ty; y < ty + d; y++) blocked.add(tileKey(x, y));
    return prop;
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
      const placed = spec.place(index);
      const tx = o.x + placed.slot.dx;
      const ty = o.y + placed.slot.dy;
      const slot: IsoSlot = { key: `${id}:${index}`, zone: id, index, tx, ty, seated: placed.slot.seated, facing: placed.slot.facing };
      zone.slots.push(slot);
      // Keep a walkable tile beyond the furthest slot or prop on both axes.
      width = Math.max(width, tx + 2);
      height = Math.max(height, ty + 2);
      for (const p of placed.props) {
        const prop = addProp(id, index, p, o.x + p.dx, o.y + p.dy);
        if (SETTLE_KINDS.has(prop.kind)) slot.prop = prop.id;
        if (prop.kind === "board" && placed.write) {
          const write = placed.write.map((w) => ({ tx: o.x + w.dx, ty: o.y + w.dy, facing: w.facing }));
          // Both tiles are on the board's rug, so the floor already reaches them.
          boards.push({ prop: prop.id, first: index, write });
        }
        width = Math.max(width, o.x + p.dx + p.w + 1);
        height = Math.max(height, o.y + p.dy + p.d + 1);
      }
    }
    zones[id] = zone;
  }

  // Room decor that belongs to no slot: the back corner, then the book wall from there to the far end of the back wall.
  // A wider room only adds to the wall's end, so the shelves already standing keep their ids and tiles.
  for (const dec of CORNER) addProp("whiteboard", -1, dec, dec.dx, dec.dy);
  for (let x = 0; BOARD_W + x < width; x++) addProp("library", -1, bookWall(x), BOARD_W + x, 0);

  // Floor blocks: the wall zones run the length of their wall; centre zones fill down to the far edge, decor row included.
  // The whiteboards' name hangs on the bare wall between the corner and the first board, so it never covers a board.
  Object.assign(zones.whiteboard, { tx: 0, ty: 0, w: BOARD_W, d: height, label: { gx: 0.1, gy: CENTRE_Y0 - 1, z: WALL_LABEL_Z } });
  Object.assign(zones.library, { tx: BOARD_W, ty: 0, w: width - BOARD_W, d: LIB_D });
  zones.library.label = { gx: BOARD_W + zones.library.w / 2, gy: 0.1, z: WALL_LABEL_Z };
  for (const id of CENTRE) {
    const z = zones[id];
    Object.assign(z, { ty: CENTRE_Y0, d: height - CENTRE_Y0, label: { gx: z.tx + z.w / 2, gy: CENTRE_Y0 - 0.5, z: CENTRE_LABEL_Z } });
  }
  // The floor: the centre block at full depth, and the arm of the library and its corridor where they run on past
  // it. Nothing ever stands in the corner between the two, so it is not floor; the room then grows with headcount
  // along each wall, not by their product.
  const floors: TileRect[] = [{ tx: 0, ty: 0, w: cx, d: height }];
  if (width > cx) floors.push({ tx: cx, ty: 0, w: width - cx, d: CENTRE_Y0 });
  const walkable = new Set<number>();
  for (const f of floors) {
    for (let tx = f.tx; tx < f.tx + f.w; tx++) {
      for (let ty = f.ty; ty < f.ty + f.d; ty++) {
        if (!blocked.has(tileKey(tx, ty))) walkable.add(tileKey(tx, ty));
      }
    }
  }

  // Full walls on the two back edges; half-height dividers between the centre zones.
  const walls: WallSegment[] = [];
  for (let tx = 0; tx < width; tx++) walls.push({ tx, ty: 0, edge: "gy", height: "full" });
  for (let ty = 0; ty < height; ty++) walls.push({ tx: 0, ty, edge: "gx", height: "full" });
  for (const id of CENTRE.slice(1)) {
    for (let ty = CENTRE_Y0; ty < height; ty++) walls.push({ tx: zones[id].tx, ty, edge: "gx", height: "half" });
  }

  return { capacity, zones, props, boards, walkable, walls, floors, bounds: { minGx: 0, minGy: 0, maxGx: width, maxGy: height } };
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
  const drawable: Drawable = { id: p.id, gx: p.at?.gx ?? p.tx + p.w / 2, gy: p.at?.gy ?? p.ty + p.d / 2, w: p.w, d: p.d };
  if (p.under) drawable.under = p.under;
  return drawable;
}
