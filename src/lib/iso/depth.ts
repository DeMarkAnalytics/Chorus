// Back-to-front draw order for the iso scene. Larger gx + gy is nearer the camera.

export interface Drawable {
  id: string;
  // Base centre of the sprite, in grid metres.
  gx: number;
  gy: number;
  gz?: number;
  // Footprint extent along gx and gy, centred on the base centre. Absent means a point.
  w?: number;
  d?: number;
}

interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  z: number;
  depth: number;
  id: string;
}

function toBox(d: Drawable): Box {
  const hw = (d.w ?? 0) / 2;
  const hd = (d.d ?? 0) / 2;
  return { minX: d.gx - hw, maxX: d.gx + hw, minY: d.gy - hd, maxY: d.gy + hd, z: d.gz ?? 0, depth: d.gx + d.gy, id: d.id };
}

// Fallback order: centre distance, then height, then id.
const byKey = (a: Box, b: Box) => a.depth - b.depth || a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** True when `a` must be drawn before `b`; false when footprints give no verdict (the key decides). */
function drawsBefore(a: Box, b: Box): boolean {
  const xBefore = a.maxX <= b.minX;
  const xAfter = b.maxX <= a.minX;
  const yBefore = a.maxY <= b.minY;
  const yAfter = b.maxY <= a.minY;
  if (xBefore || xAfter || yBefore || yAfter) return (xBefore && !yAfter) || (yBefore && !xAfter);
  // Footprints overlap: the lower one is behind.
  return a.z < b.z;
}

/**
 * Order drawables back to front. Footprints decide wherever two drawables are separated along an
 * axis, so a long desk cannot be mis-ordered against an agent beside its end; the key breaks ties.
 */
export function sortDrawables<T extends Drawable>(drawables: readonly T[]): T[] {
  const boxes = drawables.map(toBox);
  const remaining = new Set(drawables.map((_, i) => i));
  const behind = drawables.map(() => 0);
  const edges: number[][] = drawables.map(() => []);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const ij = drawsBefore(boxes[i], boxes[j]);
      const ji = drawsBefore(boxes[j], boxes[i]);
      if (ij && !ji) {
        edges[i].push(j);
        behind[j]++;
      } else if (ji && !ij) {
        edges[j].push(i);
        behind[i]++;
      }
    }
  }

  const sorted: T[] = [];
  while (remaining.size > 0) {
    let pick = -1;
    let fallback = -1;
    for (const i of remaining) {
      if (fallback < 0 || byKey(boxes[i], boxes[fallback]) < 0) fallback = i;
      if (behind[i] === 0 && (pick < 0 || byKey(boxes[i], boxes[pick]) < 0)) pick = i;
    }
    // A cycle (overlapping footprints) has no free node; break it by key.
    const next = pick >= 0 ? pick : fallback;
    remaining.delete(next);
    sorted.push(drawables[next]);
    for (const j of edges[next]) behind[j]--;
  }
  return sorted;
}
