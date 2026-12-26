// Where each agent of a scene settles: the place its slot's furniture makes, and at a whiteboard, who writes.

import { propArtId } from "@/lib/iso/assets";
import { BOARD_PLACES, tileCentre, type IsoBoard, type IsoLayout, type IsoProp, type IsoSlot, type IsoSpot } from "@/lib/iso/layout";
import type { MotionTarget } from "@/lib/iso/motion";
import { PLACES, placeFor, settledOffset, type PlaceSpec } from "@/lib/iso/places";
import type { PlacedAgent } from "@/lib/pixel-scene-layout";

/** Which spot each agent at a whiteboard holds, by agent key. Kept between updates so nobody is moved without need. */
export type BoardCrew = ReadonlyMap<string, string>;

type Member = Pick<PlacedAgent, "key" | "home">;

interface Spot extends IsoSpot {
  id: string;
  writing: boolean;
}

// `prop` is the furniture the place belongs to. The agent settles where that is drawn, which for a desk chair is not
// the middle of its tile. `under` names what is drawn over the settled agent: the seat itself when it has its back
// to the viewer, else whatever is drawn over the seat (the desk in front of a chair that faces the viewer).
// `walkUnder` keeps that desk in front on the walk leg into and out of the chair as well. `walkOver` names the
// furniture itself when the agent settles on it and it does not hide the agent: a seat that faces the viewer, or a
// stool. The agent stays in front of it on those legs too. A cabinet blocks its tile, and nobody is ever on it.
function target(key: string, spot: IsoSpot, place?: PlaceSpec, prop?: IsoProp): MotionTarget {
  const t: MotionTarget = { key, tx: spot.tx, ty: spot.ty, facing: spot.facing };
  if (!place) return t;
  const offset = settledOffset(place, spot.facing);
  const centre = tileCentre(spot.tx, spot.ty);
  const dx = offset.dx + (prop?.at ? prop.at.gx - centre.gx : 0);
  const dy = offset.dy + (prop?.at ? prop.at.gy - centre.gy : 0);
  if (dx) t.dx = dx;
  if (dy) t.dy = dy;
  if (offset.dz) t.dz = offset.dz;
  if (offset.sit) t.sit = offset.sit;
  const under = offset.hidden ? prop?.id : prop?.under;
  if (under) t.under = under;
  if (!offset.hidden && prop?.under) t.walkUnder = prop.under;
  if (!offset.hidden && prop && !prop.blocks) t.walkOver = prop.id;
  return t;
}

/**
 * The target of an agent in the seat of `slot`. With `waiting` it waits there: it takes the place of a waiting agent
 * in that furniture and plays the seated waiting clip, whatever the seat is for.
 */
export function seatTarget(key: string, slot: IsoSlot, prop: IsoProp | undefined, waiting = false): MotionTarget {
  const t = target(key, slot, prop && placeFor(prop.kind, propArtId(prop), waiting), prop);
  if (waiting) t.clip = "sit-wait";
  return t;
}

/** The target of an agent standing on a tile, with no furniture. */
export const spotTarget = (key: string, spot: IsoSpot): MotionTarget => target(key, spot);

/** The standing places of a board's group that are not on one of its two writing tiles, of the whiteboard zone's `slots`. */
export function watchSlots(board: IsoBoard, slots: readonly IsoSlot[]): IsoSlot[] {
  return slots.slice(board.first, board.first + BOARD_PLACES).filter((slot) => !board.write.some((w) => w.tx === slot.tx && w.ty === slot.ty));
}

// A board's spots: the two against it, then the places to watch from.
function boardSpots(board: IsoBoard, slots: readonly IsoSlot[]): Spot[] {
  return [
    ...board.write.map((w, i) => ({ ...w, id: `${board.prop}:write:${i}`, writing: true })),
    ...watchSlots(board, slots).map((slot) => ({ tx: slot.tx, ty: slot.ty, facing: slot.facing, id: slot.key, writing: false })),
  ];
}

/**
 * Give the agents of one board its spots. Whoever holds a spot keeps it. A free writing spot goes to someone already
 * watching before a newcomer, so a watcher steps up when a writer leaves and a writer never moves when someone joins;
 * a lone agent always writes. Everyone else watches, from their own slot when it is free. `members` are in home order.
 */
function crewBoard(spots: readonly Spot[], members: readonly Member[], homeTile: (m: Member) => IsoSlot, previous: BoardCrew): Map<string, Spot> {
  const held = new Map<string, Spot>();
  const taken = new Set<string>();
  const give = (m: Member, spot: Spot) => {
    held.set(m.key, spot);
    taken.add(spot.id);
  };
  for (const m of members) {
    const spot = spots.find((s) => s.id === previous.get(m.key));
    if (spot && !taken.has(spot.id)) give(m, spot);
  }
  const onTile = (m: Member, s: Spot) => homeTile(m).tx === s.tx && homeTile(m).ty === s.ty;
  for (;;) {
    const free = spots.filter((s) => s.writing && !taken.has(s.id));
    const waiting = members.filter((m) => !held.get(m.key)?.writing);
    // Watchers first, then newcomers; among each, whoever belongs on a free writing tile takes that one; then the lowest home.
    let best: { m: Member; spot: Spot; rank: number } | undefined;
    for (const m of waiting) {
      for (const spot of free) {
        const rank = (held.has(m.key) ? 0 : 2) + (onTile(m, spot) ? 0 : 1);
        if (!best || rank < best.rank) best = { m, spot, rank };
      }
    }
    if (!best) break;
    const left = held.get(best.m.key);
    if (left) taken.delete(left.id);
    give(best.m, best.spot);
  }
  for (const m of members) {
    if (held.has(m.key)) continue;
    const free = spots.filter((s) => !s.writing && !taken.has(s.id));
    const spot = free.find((s) => onTile(m, s)) ?? free[0];
    // A board has a spot for each of its places, so this only guards a roster the layout was not built for.
    if (spot) give(m, spot);
  }
  return held;
}

export interface SceneTargets {
  targets: MotionTarget[];
  crew: BoardCrew;
}

/**
 * Every placed agent's target in `layout`: its slot's tile and facing, and the offset, clip and covering prop of the
 * place it settles in. An agent whose slot the layout does not have is left out. `crew` is the result's `crew` from
 * the last call for this scene. A waiting agent sits on its own stool, unless `waiting` has another target for it
 * (see waiting.ts).
 */
export function sceneTargets(
  agents: readonly PlacedAgent[],
  layout: IsoLayout,
  crew: BoardCrew = new Map(),
  waiting: ReadonlyMap<string, MotionTarget> = new Map(),
): SceneTargets {
  const props = new Map(layout.props.map((p) => [p.id, p]));
  const targets: MotionTarget[] = [];
  const atBoard = new Map<IsoBoard, Member[]>();
  const boardSlots = layout.zones.whiteboard.slots;
  for (const agent of agents) {
    const slot = layout.zones[agent.zone].slots[agent.home];
    if (!slot) continue;
    if (agent.zone === "whiteboard") {
      const board = layout.boards[Math.floor(agent.home / BOARD_PLACES)];
      atBoard.set(board, [...(atBoard.get(board) ?? []), agent]);
      continue;
    }
    const prop = slot.prop === undefined ? undefined : props.get(slot.prop);
    targets.push(waiting.get(agent.key) ?? seatTarget(agent.key, slot, prop, agent.zone === "waiting"));
  }
  const next = new Map<string, string>();
  for (const [board, members] of atBoard) {
    const held = crewBoard(boardSpots(board, boardSlots), [...members].sort((a, b) => a.home - b.home), (m) => boardSlots[m.home], crew);
    for (const [key, spot] of held) {
      next.set(key, spot.id);
      // A writer keeps the agent's own clip (planning writes); a watcher stands.
      targets.push(spot.writing ? target(key, spot, PLACES.board) : { ...target(key, spot), clip: "idle-wait" });
    }
  }
  // In roster order, whatever zone an agent is in.
  const order = new Map(agents.map((a, i) => [a.key, i]));
  targets.sort((a, b) => order.get(a.key)! - order.get(b.key)!);
  return { targets, crew: next };
}
