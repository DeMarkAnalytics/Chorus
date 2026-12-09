import { AISLE_X, CHAR_H, type PlacedAgent, type SlotPoint } from "@/lib/pixel-scene-layout";

type Point = Pick<SlotPoint, "x" | "y">;
export type SceneSprite = PlacedAgent & { step?: number };

interface Walk {
  start: number;
  path: Point[];
}

const PIXELS_PER_MS = 0.22;
const STEP_MS = 95;

function walkPath(from: Point, laneY: number, to: Point): Point[] {
  const targetLaneY = to.y + CHAR_H;
  const approach = { x: to.x, y: targetLaneY };

  // Travel behind the occupied row, then approach the destination from below.
  if (from.x === AISLE_X) return [from, { x: AISLE_X, y: targetLaneY }, approach, to];
  const exit = { x: from.x, y: laneY };
  if (laneY === targetLaneY) return [from, exit, approach, to];
  return [from, exit, { x: AISLE_X, y: laneY }, { x: AISLE_X, y: targetLaneY }, approach, to];
}

function positionAt(path: Point[], distance: number): { point: Point; laneY: number } | undefined {
  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1];
    const to = path[i];
    const length = Math.abs(to.x - from.x) + Math.abs(to.y - from.y);
    if (distance < length) {
      const fraction = distance / length;
      return {
        point: {
          x: Math.round(from.x + (to.x - from.x) * fraction),
          y: Math.round(from.y + (to.y - from.y) * fraction),
        },
        laneY: i === path.length - 1 ? from.y : to.y,
      };
    }
    distance -= length;
  }
}

/** Retain in-flight walks on refresh, and redirect from the last painted position. */
export class SceneMotion {
  private targets = new Map<string, PlacedAgent>();
  private walks = new Map<string, Walk>();
  private painted = new Map<string, { slot: Point; laneY?: number }>();

  update(agents: PlacedAgent[], now: number, reducedMotion: boolean) {
    const targets = new Map(agents.map((agent) => [agent.key, agent]));
    for (const key of this.walks.keys()) {
      if (reducedMotion || !targets.has(key)) this.walks.delete(key);
    }
    if (!reducedMotion) {
      for (const agent of agents) {
        const previous = this.targets.get(agent.key);
        const painted = this.painted.get(agent.key);
        if (!painted || (previous?.slot.x === agent.slot.x && previous.slot.y === agent.slot.y)) continue;
        const from = painted.slot;
        this.walks.set(agent.key, { start: now, path: walkPath(from, painted.laneY ?? from.y + CHAR_H, agent.slot) });
      }
    }
    this.targets = targets;
  }

  get walking() {
    return this.walks.size > 0;
  }

  frame(now: number): SceneSprite[] {
    this.painted.clear();
    const sprites = Array.from(this.targets.values(), (agent) => {
      const walk = this.walks.get(agent.key);
      const elapsed = walk ? Math.max(0, now - walk.start) : 0;
      const position = walk && positionAt(walk.path, elapsed * PIXELS_PER_MS);
      if (position) {
        const slot = { ...position.point, seated: false };
        this.painted.set(agent.key, { slot, laneY: position.laneY });
        return { ...agent, slot, step: Math.floor(elapsed / STEP_MS) % 2 };
      }
      this.walks.delete(agent.key);
      this.painted.set(agent.key, { slot: agent.slot });
      return agent;
    });
    return sprites.sort((a, b) => a.slot.y - b.slot.y || a.slot.x - b.slot.x);
  }
}
