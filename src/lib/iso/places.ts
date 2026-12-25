// Places: where a settled agent is drawn against the furniture it uses. A slot's tile centre is also the base centre
// of its seat, and every character clip is anchored on the rig's rest pose, so a seated agent's hips are not over the
// anchor: each place moves the agent a little from the tile centre. Slot tiles, paths and walls are not affected.

import type { Facing8 } from "@/lib/iso/path";

export interface PlaceSpec {
  // Metres from the tile centre along the way the agent faces; below zero is back, into a seat.
  forward: number;
  // Metres the body is raised; below zero sinks it into a seat. The shadow and the ring stay on the floor.
  up: number;
  // Metres a seated body is lowered onto the seat while its feet stay on the floor: the legs are drawn shorter. The
  // seated clips sit higher than a task chair, which leaves the hands well above the desk.
  sit?: number;
  // The furniture stands between the viewer and an agent that faces away ("ne" or "nw"): the back of a chair, or a
  // stool the agent stands beyond. It is then drawn over the agent.
  hides: boolean;
}

// Keyed by the furniture's art where the designs differ, else by its kind. Tuned in the real view against the baked
// sprites; `pnpm iso:places` draws every seat design with its agent in each direction the layout uses.
export const PLACES = {
  // Task chairs, teal and mesh: lowered onto the seat, which brings the typing hands down to the keyboard.
  "chair-a": { forward: 0, up: 0, sit: 0.28, hides: true },
  "chair-b": { forward: 0, up: 0, sit: 0.28, hides: true },
  // Armchair: the reading pose holds the knees wider apart than the armchair is between its arms, so an agent sat
  // back in it has a leg through the near arm. It sits on the front of the cushion, with its legs clear of the arms.
  "libseat-a": { forward: 0, up: -0.04, hides: true },
  // Beanbag: lower than a chair, and its dip is well behind its centre.
  "libseat-b": { forward: -0.18, up: -0.12, hides: true },
  // Waiting: standing in front of the stool, facing the rug.
  wait: { forward: 0.45, up: 0, hides: true },
  // Arcade: close enough for the hands to reach the controls.
  arcade: { forward: 0.35, up: 0, hides: false },
  // Whiteboard, writing: within reach of the board and clear of its marker tray. This is over the edge of the tile,
  // in the board's own blocked tile.
  board: { forward: 0.85, up: 0, hides: false },
} as const satisfies Record<string, PlaceSpec>;

export type PlaceId = keyof typeof PLACES;

/** The place a piece of furniture makes: by its art id, else by its kind; undefined for furniture nobody settles at. */
export function placeFor(kind: string, artId: string): PlaceSpec | undefined {
  const table: Record<string, PlaceSpec> = PLACES;
  return Object.hasOwn(table, artId) ? table[artId] : Object.hasOwn(table, kind) ? table[kind] : undefined;
}

const DIAGONAL = Math.SQRT1_2;
// Unit vector of each facing in grid metres (gx grows down-right on screen, gy down-left), as path.ts MOVES steps.
export const FACING_VECTOR: Record<Facing8, { gx: number; gy: number }> = {
  ne: { gx: 0, gy: -1 },
  se: { gx: 1, gy: 0 },
  sw: { gx: 0, gy: 1 },
  nw: { gx: -1, gy: 0 },
  n: { gx: -DIAGONAL, gy: -DIAGONAL },
  e: { gx: DIAGONAL, gy: -DIAGONAL },
  s: { gx: DIAGONAL, gy: DIAGONAL },
  w: { gx: -DIAGONAL, gy: DIAGONAL },
};

/** True when an agent facing this way has its back to the viewer. */
export const facesAway = (facing: Facing8): boolean => facing === "ne" || facing === "nw" || facing === "n";

export interface SettledOffset {
  // Metres from the tile centre along gx and gy, and metres the body is raised.
  dx: number;
  dy: number;
  dz: number;
  // Metres the seated body is lowered with its feet kept on the floor.
  sit: number;
  // The place's furniture is drawn over the agent.
  hidden: boolean;
}

/** Where an agent facing `facing` settles in a place, from the centre of its tile. */
export function settledOffset(place: PlaceSpec, facing: Facing8): SettledOffset {
  const v = FACING_VECTOR[facing];
  // `+ 0` turns a -0 from a zero offset into 0, so positions compare equal to plain tile centres.
  return { dx: place.forward * v.gx + 0, dy: place.forward * v.gy + 0, dz: place.up, sit: place.sit ?? 0, hidden: place.hides && facesAway(facing) };
}
