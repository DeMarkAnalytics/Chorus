// Walking for the iso scene: an agent whose place changes follows a tile path to the new one, then settles into it.

import type { ClipId } from "@/lib/iso/characters";
import { tileCentre } from "@/lib/iso/layout";
import { MOVES, canMove, findPath, headingFromGrid, tileKey, type Facing8, type NavGrid, type Tile } from "@/lib/iso/path";

export interface MotionTarget {
  key: string;
  // The slot tile the agent belongs on, and the pose it takes there.
  tx: number;
  ty: number;
  facing: Facing8;
  // Where it settles, from the tile centre: metres along gx and gy, and metres the body is raised (below zero sinks it
  // into a seat). Absent means the tile centre, on the floor. Paths still run between tile centres.
  dx?: number;
  dy?: number;
  dz?: number;
  // Metres the settled body is lowered onto its seat with the feet kept on the floor.
  sit?: number;
  // The clip while settled, when the place decides it and not the agent's activity (a watcher at a whiteboard stands).
  clip?: ClipId;
  // The prop drawn over the settled agent: a seat with its back to the viewer, or the desk in front of a chair that
  // faces the viewer.
  under?: string;
  // The prop that also stays in front of the agent on the walk leg into and out of the place: a desk between its
  // chair and the viewer. A seat with its back to the viewer is not one: the walker steps out in front of it.
  walkUnder?: string;
  // The seat of the place, when it does not hide the settled agent: one that faces the viewer, or one with no back.
  // On a walk into or out of the place the agent is drawn in front of it while inside its footprint, as it is once
  // settled. Without it the seat is drawn over a walker that is behind the seat's centre.
  walkOver?: string;
}

export interface AgentPose {
  key: string;
  gx: number;
  gy: number;
  // Height of the body above the floor; below zero it is sunk into a seat. Shadow and ring stay on the floor.
  gz: number;
  facing: Facing8;
  walking: boolean;
  // Alternates 0/1 while walking, for the step bob.
  step: 0 | 1;
  // Settled only: the target's clip, and how far it is lowered onto its seat.
  clip?: ClipId;
  sit?: number;
  // The prop drawn over the agent: its place's `under` while settled, and the `walkUnder` of the place it leaves or
  // enters on that leg of a walk. On a move from settled between two places in one seat that hides both, that seat.
  under?: string;
  // Walking only: the `walkOver` of the place the walk goes to, and of the places whose tile it was on when the walk
  // was planned: the place it leaves, and a seat it was reaching when it was sent on.
  over?: readonly string[];
}

export const TILES_PER_SECOND = 3;
export const STEP_MS = 140;
/**
 * The most the body rises or sinks per tile walked. A leg too short for its change of height takes the time the
 * height needs: an agent sent elsewhere on its last steps into a seat gets up where it is before it walks on. The
 * legs into and out of every seat are long enough as they are.
 */
export const RISE_PER_TILE = 0.24;

interface Point {
  gx: number;
  gy: number;
  gz: number;
  // Facing of the move that arrives here.
  facing: Facing8;
  // The tile this point is on. The first point of a walk is where the agent was, anywhere on its tile.
  tile: Tile;
  // The first and last points only: the prop that stays in front of the agent on the leg from or to its place.
  under?: string;
}

// A seat a walker is drawn in front of while it is on it, and the tile of the place the seat belongs to.
interface Seat {
  id: string;
  tile: Tile;
}

const seatOf = (target: MotionTarget): Seat | undefined => (target.walkOver === undefined ? undefined : { id: target.walkOver, tile: { tx: target.tx, ty: target.ty } });
const sameTile = (a: Tile, b: Tile | undefined): boolean => b !== undefined && a.tx === b.tx && a.ty === b.ty;

interface Walk {
  start: number;
  points: Point[];
  // Distance from the first point to each point, in tiles. A leg counts for at least the tiles its change of height
  // takes (`RISE_PER_TILE`).
  along: number[];
}

interface State {
  target: MotionTarget;
  gx: number;
  gy: number;
  gz: number;
  heading: Facing8;
  // The tile the agent is settled on. A settled position can lie over the edge of its tile (writing at a whiteboard
  // reaches into the board's blocked tile), so a walk starts from this and never from the position.
  tile: Tile;
  walk?: Walk;
  // Index in walk.points of the point the agent is heading to.
  leg: number;
  // While walking: the prop drawn over the agent on the leg it is on, and the seats it stays in front of on this walk
  // (`over` holds their ids, as the pose carries them).
  cover?: string;
  seats?: readonly Seat[];
  over?: readonly string[];
}

/** Where a target settles: its tile centre plus the place's offset. */
export function settledPosition(target: MotionTarget): { gx: number; gy: number; gz: number } {
  const c = tileCentre(target.tx, target.ty);
  return { gx: c.gx + (target.dx ?? 0), gy: c.gy + (target.dy ?? 0), gz: target.dz ?? 0 };
}

/** The pose of an agent settled at `target`: where it settles, and the place's clip, cover and seat depth. */
export function settledPose(target: MotionTarget, { gx, gy, gz }: { gx: number; gy: number; gz: number } = settledPosition(target)): AgentPose {
  const pose: AgentPose = { key: target.key, gx, gy, gz, facing: target.facing, walking: false, step: 0 };
  if (target.clip) pose.clip = target.clip;
  if (target.under) pose.under = target.under;
  if (target.sit) pose.sit = target.sit;
  return pose;
}

function toWalk(points: Point[], start: number): Walk {
  const along = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    along.push(along[i - 1] + Math.max(Math.hypot(b.gx - a.gx, b.gy - a.gy), Math.abs(b.gz - a.gz) / RISE_PER_TILE));
  }
  return { start, points, along };
}

// The way to the tile a walk is planned from: the first of `tiles` that can be stood on. A room that grows can put
// furniture on all of them (a new desk or arcade cabinet where the floor was bare). Then it is one step a walk may
// take, so never through a wall, from the tile the agent is in to the nearest tile that can be stood on; or else such
// a step from another of `tiles`, by way of that tile's centre. `tiles` are the two ends of the step the agent is on,
// so the way to that centre is open.
function footing(nav: NavGrid, at: { gx: number; gy: number }, tiles: readonly Tile[]): Tile[] | undefined {
  for (const tile of tiles) if (nav.isWalkable(tile.tx, tile.ty)) return [tile];
  const within = (tile: Tile) => tile.tx === Math.floor(at.gx) && tile.ty === Math.floor(at.gy);
  for (const tile of [...tiles.filter(within), ...tiles.filter((t) => !within(t))]) {
    let best: { step: Tile; apart: number } | undefined;
    for (const { dx, dy } of MOVES) {
      if (!canMove(nav, tile.tx, tile.ty, dx, dy)) continue;
      const centre = tileCentre(tile.tx + dx, tile.ty + dy);
      const apart = Math.hypot(centre.gx - at.gx, centre.gy - at.gy);
      if (!best || apart < best.apart) best = { step: { tx: tile.tx + dx, ty: tile.ty + dy }, apart };
    }
    if (best) return within(tile) ? [best.step] : [tile, best.step];
  }
  return undefined;
}

// Whether a walk has yet to cross one of `tiles`: after the tile step it is on, and before its last tile.
function crosses(walk: Walk, leg: number, tiles: ReadonlyMap<number, number>): boolean {
  for (let i = leg + 1; i < walk.points.length - 1; i++) if (tiles.has(tileKey(walk.points[i].tile.tx, walk.points[i].tile.ty))) return true;
  return false;
}

// What the tiles after `from` cost a walk, as `findPath` counts it: the steps, and the toll of every tile but the last.
function wayCost(from: Tile, tiles: readonly Tile[], held: ReadonlyMap<number, number>): number {
  let cost = 0;
  let at = from;
  tiles.forEach((tile, i) => {
    cost += (tile.tx !== at.tx && tile.ty !== at.ty ? Math.SQRT2 : 1) + (i < tiles.length - 1 ? (held.get(tileKey(tile.tx, tile.ty)) ?? 0) : 0);
    at = tile;
  });
  return cost;
}

/**
 * What a walk pays, in tiles, to cross a tile that is another agent's place (FR-12): more than any way around in a
 * room, so a walk only crosses such a tile when the room has no way around it. A place whose agent is still on its
 * way there costs less than one whose agent has settled: where every way has a toll, the walk crosses the place
 * nobody is in yet.
 */
export const HELD_TILE_COST = 1000;
export const CLAIMED_TILE_COST = 100;

/** Keeps each agent's position between frames: settled in its place, or partway along a walk. */
export class IsoMotion {
  private states = new Map<string, State>();
  private nav?: NavGrid;

  /**
   * Set the agents' places. New agents appear settled; a moved place starts a walk from where the agent is now. A walk
   * under way is planned again while the rest of its path crosses another agent's place, and takes the new way when
   * that is cheaper: around a place taken since it set off, or along a way that has opened.
   */
  update(targets: readonly MotionTarget[], nav: NavGrid, now: number, reducedMotion: boolean): void {
    const navChanged = nav !== this.nav;
    this.nav = nav;
    const next = new Map<string, State>();
    // What the tile of each agent's place costs a walk to cross, by whether the agent is there yet. An agent's own
    // place is in it too: a walk's last tile is free in `findPath`, and it has left its old one.
    const held = new Map<number, number>();
    for (const target of targets) {
      const state = this.states.get(target.key);
      const there = !state || (!state.walk && state.tile.tx === target.tx && state.tile.ty === target.ty);
      held.set(tileKey(target.tx, target.ty), there ? HELD_TILE_COST : CLAIMED_TILE_COST);
    }
    for (const target of targets) {
      const state = this.states.get(target.key);
      if (!state) {
        next.set(target.key, { target, ...settledPosition(target), heading: target.facing, tile: { tx: target.tx, ty: target.ty }, leg: 0 });
        continue;
      }
      const was = settledPosition(state.target);
      const to = settledPosition(target);
      const moved = was.gx !== to.gx || was.gy !== to.gy || was.gz !== to.gz || state.target.tx !== target.tx || state.target.ty !== target.ty;
      const left = state.target;
      state.target = target;
      if (reducedMotion) this.snap(state);
      else if (moved || (state.walk && navChanged)) this.replan(state, left, nav, now, held);
      else if (state.walk && crosses(state.walk, state.leg, held)) this.replan(state, left, nav, now, held, true);
      next.set(target.key, state);
    }
    this.states = next;
  }

  get walking(): boolean {
    for (const s of this.states.values()) if (s.walk) return true;
    return false;
  }

  /**
   * The tiles an agent has yet to leave, as of the last `poses`: the one it is settled on, or the one it is walking
   * off and the rest of its walk. Undefined for an agent that is not in the scene. Where a room has grown under a walk,
   * the first of them can be tiles that new furniture stands on: the agent is on its way off them.
   */
  route(key: string): { settled: boolean; tiles: readonly Tile[] } | undefined {
    const state = this.states.get(key);
    if (!state) return undefined;
    if (!state.walk) return { settled: true, tiles: [state.tile] };
    return { settled: false, tiles: state.walk.points.slice(state.leg - 1).map((p) => p.tile) };
  }

  /** True when every agent stands on, and has yet to cross, only tiles of `walkable`. */
  within(walkable: ReadonlySet<number>): boolean {
    const has = ({ tx, ty }: Tile) => walkable.has(tileKey(tx, ty));
    for (const { tile, walk, leg } of this.states.values()) {
      if (!walk) {
        if (!has(tile)) return false;
      } else {
        for (let i = leg - 1; i < walk.points.length; i++) if (!has(walk.points[i].tile)) return false;
      }
    }
    return true;
  }

  /** Every agent's pose at `now`; finished walks end here. */
  poses(now: number): AgentPose[] {
    const poses: AgentPose[] = [];
    for (const state of this.states.values()) {
      const walk = state.walk;
      if (walk) {
        const distance = (Math.max(0, now - walk.start) * TILES_PER_SECOND) / 1000;
        if (distance >= walk.along[walk.along.length - 1]) {
          this.snap(state);
        } else {
          let leg = 1;
          while (walk.along[leg] <= distance) leg++;
          const a = walk.points[leg - 1];
          const b = walk.points[leg];
          const f = (distance - walk.along[leg - 1]) / (walk.along[leg] - walk.along[leg - 1]);
          state.gx = a.gx + (b.gx - a.gx) * f;
          state.gy = a.gy + (b.gy - a.gy) * f;
          // Only the first and last points are off the floor: the place's height blends out and in over those legs.
          state.gz = a.gz + (b.gz - a.gz) * f;
          // Face along the leg actually walked: a replanned first leg starts mid-tile, off the tile step's own facing.
          const facing = headingFromGrid(b.gx - a.gx, b.gy - a.gy) ?? b.facing;
          state.heading = facing;
          state.leg = leg;
          // Only the leg out of a place and the leg into one: a desk in front of the chair stays in front until the
          // walker is on the floor, or the two would swap for the length of that leg.
          state.cover = a.under ?? b.under;
          const pose: AgentPose = {
            key: state.target.key,
            gx: state.gx,
            gy: state.gy,
            gz: state.gz,
            facing,
            walking: true,
            step: Math.floor(Math.max(0, now - walk.start) / STEP_MS) % 2 === 0 ? 0 : 1,
          };
          if (state.cover) pose.under = state.cover;
          if (state.over) pose.over = state.over;
          poses.push(pose);
          continue;
        }
      }
      poses.push(settledPose(state.target, state));
    }
    return poses;
  }

  private snap(state: State): void {
    Object.assign(state, settledPosition(state.target));
    state.tile = { tx: state.target.tx, ty: state.target.ty };
    state.heading = state.target.facing;
    state.walk = undefined;
    state.cover = undefined;
    state.seats = undefined;
    state.over = undefined;
    state.leg = 0;
  }

  // Walk to the target from the agent's current position. Mid-step it finishes the tile step it is on first, or turns
  // off it where the tile ahead can no longer be stood on. The walk runs between tile centres on the floor; its first
  // leg leaves the old place and its last leg ends in the new one. `left` is the place the agent had until now. With
  // `better`, a walk under way goes on as it is unless the new way costs less than the rest of the old one.
  private replan(state: State, left: MotionTarget, nav: NavGrid, now: number, held: ReadonlyMap<number, number>, better = false): void {
    const { target } = state;
    // Mid-walk it is between the last point it passed and the next: it has not left the tile behind it yet.
    const on = state.walk ? state.walk.points[state.leg - 1].tile : state.tile;
    const ahead = state.walk?.points[state.leg];
    // What the agent is drawn under where it is now: decided by the leg it is on, or by the place it is settled in.
    // The agent has not moved: a second change of place before the next frame starts from the same cover.
    // A seat with its back to the viewer covers only the agent that sits in it: it goes on covering one that moves
    // from there to another place in that same seat, and no longer when that agent is sent out of the seat on the way.
    const sameSeat = left.under !== undefined && left.under === target.under && left.tx === target.tx && left.ty === target.ty;
    if (!state.walk) state.cover = left.walkUnder ?? (sameSeat ? left.under : undefined);
    else if (!sameSeat && state.cover === left.under && left.walkUnder === undefined) state.cover = undefined;
    // The seats it is drawn in front of while it is on them. Of those it had, the ones on the tile step it is on: it
    // can still be on the place it is leaving, or on a seat it was reaching when it was sent on. And the seat it is
    // sent to, from here on: it may be crossing that one already.
    const had = state.walk ? (state.seats ?? []) : [seatOf(left)];
    const seats = had.filter((seat): seat is Seat => seat !== undefined && (sameTile(seat.tile, on) || sameTile(seat.tile, ahead?.tile)));
    const to = seatOf(target);
    if (to && !seats.some((seat) => seat.id === to.id)) seats.push(to);
    state.seats = seats;
    state.over = seats.length ? seats.map((seat) => seat.id) : undefined;
    const here: Point = { gx: state.gx, gy: state.gy, gz: state.gz, facing: state.heading, tile: on, under: state.cover };
    const points: Point[] = [here];
    // Furniture a grown room has put on the tile it is stepping onto: it turns back to the tile it is walking off, or
    // steps off the furniture onto the nearest tile it can stand on. It never jumps to its place for that.
    const way = footing(nav, here, ahead ? [ahead.tile, on] : [on]);
    if (!way) return this.snap(state);
    const from = way[way.length - 1];
    // The tile's centre, not the point itself: the last point of a walk is the old place, off the centre.
    if (ahead || from !== on) for (const tile of way) points.push({ ...tileCentre(tile.tx, tile.ty), gz: 0, facing: tile === ahead?.tile ? ahead.facing : state.heading, tile });
    const path = findPath(nav, from, { tx: target.tx, ty: target.ty }, (tx, ty) => held.get(tileKey(tx, ty)) ?? 0);
    if (!path) return this.snap(state);
    if (better && state.walk && from === ahead?.tile) {
      const rest = state.walk.points.slice(state.leg + 1).map((p) => p.tile);
      if (wayCost(from, path, held) > wayCost(from, rest, held) - 1e-9) return;
    }
    for (const step of path) {
      const tile = { tx: step.tx, ty: step.ty };
      points.push({ ...tileCentre(step.tx, step.ty), gz: 0, facing: step.facing, tile });
    }
    // The walk ends in the place: in place of the target tile's centre, or straight from here when already on that tile.
    const end: Point = { ...settledPosition(target), facing: points[points.length - 1].facing, tile: { tx: target.tx, ty: target.ty }, under: target.walkUnder };
    if (points.length > 1) points[points.length - 1] = end;
    else points.push(end);
    // No distance to cover: nothing to walk. A place that only changes its height is taken where the agent stands.
    if (points.every((p) => p.gx === here.gx && p.gy === here.gy)) return this.snap(state);
    state.walk = toWalk(points, now);
    state.leg = 1;
  }
}
