// Back-to-front draw order for the iso scene. Larger gx + gy is nearer the camera.

import { MinHeap } from "@/lib/iso/heap";

export interface Drawable {
  id: string;
  // Base centre of the sprite, in grid metres.
  gx: number;
  gy: number;
  gz?: number;
  // Footprint extent along gx and gy, centred on the base centre. Absent means a point.
  w?: number;
  d?: number;
  // Sorted as a point at the base centre, whatever `w` and `d` say: a walking agent. It is no one's occupant, so
  // inside another footprint it takes its order from the centres, like two drawables that leave the order open.
  // The footprints it names in `over` are the exception.
  point?: true;
  // Id of a drawable that is drawn over this one whatever their footprints say. An agent names its seat when the seat
  // has its back to the viewer, or the desk its chair is pulled up to when the desk is the nearer of the two; a chair
  // names that desk too. Only this pair is affected; each still takes its order against everything else from its
  // footprint.
  under?: string;
  // A point only: ids of the drawables it is drawn over while inside their footprints. A walking agent names the seat
  // it is leaving or reaching, when the seat does not hide the agent that sits in it: there it is the occupant.
  over?: readonly string[];
}

interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  z: number;
  depth: number;
  area: number;
  id: string;
  point: boolean;
  under?: string;
  over?: readonly string[];
}

/** Half the footprint along gx and gy; a drawable without one is a point. */
export function halfExtent(d: Drawable): { hw: number; hd: number } {
  return { hw: (d.w ?? 0) / 2, hd: (d.d ?? 0) / 2 };
}

function toBox(d: Drawable): Box {
  const { hw, hd } = d.point ? { hw: 0, hd: 0 } : halfExtent(d);
  return {
    minX: d.gx - hw,
    maxX: d.gx + hw,
    minY: d.gy - hd,
    maxY: d.gy + hd,
    z: d.gz ?? 0,
    depth: d.gx + d.gy,
    area: 4 * hw * hd,
    id: d.id,
    point: d.point === true,
    under: d.under,
    over: d.over,
  };
}

// Fallback order: centre distance, then height, then id.
const byKey = (a: Box, b: Box) => a.depth - b.depth || a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** -1 when `a` must be drawn before `b`, 1 when after, 0 when footprints give no verdict (the key decides). */
function drawOrder(a: Box, b: Box): -1 | 0 | 1 {
  // An occupant and the seat that hides it: stated, because the footprint rule below would put the occupant in front.
  if (a.under !== undefined && a.under === b.id) return -1;
  if (b.under !== undefined && b.under === a.id) return 1;
  const xBefore = a.maxX <= b.minX;
  const xAfter = b.maxX <= a.minX;
  const yBefore = a.maxY <= b.minY;
  const yAfter = b.maxY <= a.minY;
  if (xBefore || xAfter || yBefore || yAfter) {
    const first = (xBefore && !yAfter) || (yBefore && !xAfter);
    const last = (xAfter && !yBefore) || (yAfter && !xBefore);
    return first === last ? 0 : first ? -1 : 1;
  }
  // Footprints overlap: the lower one is behind; at one height the smaller footprint (an occupant, so it must be
  // smaller than its seat) is in front. An occupant sunk into its seat keeps `gz` unset, or it would count as lower
  // and be drawn behind the seat in every direction.
  if (a.z !== b.z) return a.z < b.z ? -1 : 1;
  // A walker inside a footprint is passing through, not sitting there: the centres decide. Inside the seat it is
  // leaving or reaching it is the occupant, and in front like one that has settled.
  if (a.point && a.over?.includes(b.id)) return 1;
  if (b.point && b.over?.includes(a.id)) return -1;
  if (a.point || b.point) return 0;
  return a.area === b.area ? 0 : a.area > b.area ? -1 : 1;
}

/** -1 when footprints force `a` to be drawn before `b`, 1 when after, 0 when they leave the order open. */
export function drawVerdict(a: Drawable, b: Drawable): -1 | 0 | 1 {
  return drawOrder(toBox(a), toBox(b));
}

/**
 * Order drawables back to front. Footprints decide wherever two drawables are separated along an
 * axis, so a long desk cannot be mis-ordered against an agent beside its end; the key breaks ties.
 */
export function sortDrawables<T extends Drawable>(drawables: readonly T[]): T[] {
  const boxes = drawables.map(toBox);
  const behind = drawables.map(() => 0);
  const edges: number[][] = drawables.map(() => []);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const order = drawOrder(boxes[i], boxes[j]);
      if (order < 0) {
        edges[i].push(j);
        behind[j]++;
      } else if (order > 0) {
        edges[j].push(i);
        behind[i]++;
      }
    }
  }

  // Draw order among free nodes is the key order; `rank` is each node's place in it.
  const byRank = boxes.map((_, i) => i).sort((a, b) => byKey(boxes[a], boxes[b]));
  const rank = new Array<number>(boxes.length);
  byRank.forEach((node, r) => (rank[node] = r));
  const free = new MinHeap<number>((a, b) => rank[a] < rank[b]);
  behind.forEach((n, i) => n === 0 && free.push(i));

  const sorted: T[] = [];
  const done = new Array<boolean>(boxes.length).fill(false);
  let cursor = 0;
  while (sorted.length < drawables.length) {
    let next: number;
    if (free.size > 0) {
      next = free.pop();
    } else {
      // A cycle (overlapping footprints) has no free node; break it with the lowest key left.
      while (done[byRank[cursor]]) cursor++;
      next = byRank[cursor];
    }
    done[next] = true;
    sorted.push(drawables[next]);
    for (const j of edges[next]) if (--behind[j] === 0 && !done[j]) free.push(j);
  }
  return sorted;
}

// The sorted statics of a scene are one array for the life of a layout, so their boxes are built once.
const boxCache = new WeakMap<readonly Drawable[], Box[]>();

/**
 * Merge `movers` into `ordered` (already a valid back-to-front order, from `sortDrawables`) without re-sorting it.
 * A mover goes after every item that must be drawn before it and before every item that must be drawn after it;
 * within that span the key decides. Movers are ordered among themselves by `sortDrawables`.
 */
export function mergeDrawables<S extends Drawable, M extends Drawable>(ordered: readonly S[], movers: readonly M[]): (S | M)[] {
  if (movers.length === 0) return [...ordered];
  let boxes = boxCache.get(ordered);
  if (!boxes) boxCache.set(ordered, (boxes = ordered.map(toBox)));
  const slots: M[][] = Array.from({ length: ordered.length + 1 }, () => []);
  for (const mover of sortDrawables(movers)) {
    const box = toBox(mover);
    let lo = 0;
    let hi = ordered.length;
    for (let i = 0; i < boxes.length; i++) {
      const order = drawOrder(boxes[i], box);
      if (order < 0) lo = i + 1;
      else if (order > 0 && i < hi) hi = i;
    }
    // A cycle leaves no span; the items that must come first win.
    let at = lo;
    while (at < hi && byKey(boxes[at], box) < 0) at++;
    slots[at].push(mover);
  }
  const merged: (S | M)[] = [...slots[0]];
  ordered.forEach((item, i) => merged.push(item, ...slots[i + 1]));
  return merged;
}
