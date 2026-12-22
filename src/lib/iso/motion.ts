// Walking for the iso scene: an agent whose slot changes follows a tile path to the new slot, then takes the slot's pose.

import { tileCentre } from "@/lib/iso/layout";
import { findPath, type Facing8, type NavGrid, type Tile } from "@/lib/iso/path";
import { headingFromGrid } from "@/lib/iso/characters";

export interface MotionTarget {
  key: string;
  // The slot tile the agent belongs on, and the pose it takes there.
  tx: number;
  ty: number;
  facing: Facing8;
}

export interface AgentPose {
  key: string;
  gx: number;
  gy: number;
  facing: Facing8;
  walking: boolean;
  // Alternates 0/1 while walking, for the step bob.
  step: 0 | 1;
}

export const TILES_PER_SECOND = 3;
export const STEP_MS = 140;

interface Point {
  gx: number;
  gy: number;
  // Facing of the move that arrives here.
  facing: Facing8;
  tile?: Tile;
}

interface Walk {
  start: number;
  points: Point[];
  // Distance from the first point to each point, in tiles.
  along: number[];
}

interface State {
  target: MotionTarget;
  gx: number;
  gy: number;
  heading: Facing8;
  walk?: Walk;
  // Index in walk.points of the point the agent is heading to.
  leg: number;
}

function toWalk(points: Point[], start: number): Walk {
  const along = [0];
  for (let i = 1; i < points.length; i++) {
    along.push(along[i - 1] + Math.hypot(points[i].gx - points[i - 1].gx, points[i].gy - points[i - 1].gy));
  }
  return { start, points, along };
}

/** Keeps each agent's position between frames: standing in its slot, or partway along a walk. */
export class IsoMotion {
  private states = new Map<string, State>();
  private nav?: NavGrid;

  /** Set the agents' slots. New agents appear in their slot; a moved slot starts a walk from where the agent is now. */
  update(targets: readonly MotionTarget[], nav: NavGrid, now: number, reducedMotion: boolean): void {
    const navChanged = nav !== this.nav;
    this.nav = nav;
    const next = new Map<string, State>();
    for (const target of targets) {
      const state = this.states.get(target.key);
      if (!state) {
        const c = tileCentre(target.tx, target.ty);
        next.set(target.key, { target, gx: c.gx, gy: c.gy, heading: target.facing, leg: 0 });
        continue;
      }
      const moved = state.target.tx !== target.tx || state.target.ty !== target.ty;
      state.target = target;
      if (reducedMotion) this.snap(state);
      else if (moved || (navChanged && state.walk)) this.replan(state, nav, now);
      next.set(target.key, state);
    }
    this.states = next;
  }

  get walking(): boolean {
    for (const s of this.states.values()) if (s.walk) return true;
    return false;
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
          // Face along the leg actually walked: a replanned first leg starts mid-tile, off the tile step's own facing.
          const facing = headingFromGrid(b.gx - a.gx, b.gy - a.gy) ?? b.facing;
          state.heading = facing;
          state.leg = leg;
          poses.push({
            key: state.target.key,
            gx: state.gx,
            gy: state.gy,
            facing,
            walking: true,
            step: Math.floor(Math.max(0, now - walk.start) / STEP_MS) % 2 === 0 ? 0 : 1,
          });
          continue;
        }
      }
      poses.push({ key: state.target.key, gx: state.gx, gy: state.gy, facing: state.target.facing, walking: false, step: 0 });
    }
    return poses;
  }

  private snap(state: State): void {
    const c = tileCentre(state.target.tx, state.target.ty);
    state.gx = c.gx;
    state.gy = c.gy;
    state.heading = state.target.facing;
    state.walk = undefined;
    state.leg = 0;
  }

  // Walk to the target from the agent's current position, finishing the tile step it is on first.
  private replan(state: State, nav: NavGrid, now: number): void {
    const { target } = state;
    const walk = state.walk;
    const here: Point = { gx: state.gx, gy: state.gy, facing: state.heading };
    const points: Point[] = [here];
    let from: Tile;
    const ahead = walk?.points[state.leg];
    if (ahead?.tile) {
      points.push({ ...ahead });
      from = ahead.tile;
    } else {
      from = { tx: Math.floor(state.gx), ty: Math.floor(state.gy) };
    }
    const path = findPath(nav, from, { tx: target.tx, ty: target.ty });
    if (!path) return this.snap(state);
    for (const step of path) {
      const c = tileCentre(step.tx, step.ty);
      points.push({ gx: c.gx, gy: c.gy, facing: step.facing, tile: { tx: step.tx, ty: step.ty } });
    }
    if (points.length < 2 || (points.length === 2 && points[1].gx === here.gx && points[1].gy === here.gy)) return this.snap(state);
    state.walk = toWalk(points, now);
    state.leg = 1;
  }
}
