// Scene model for the iso canvas: the sorted static drawables of a layout, the camera that fits it, and agent drawables.

import { sortDrawables, type Drawable } from "@/lib/iso/depth";
import { propArtId, wallAssetId, type PropFacing } from "@/lib/iso/assets";
import type { HitDrawable, SpriteBounds } from "@/lib/iso/hit";
import { FLAT_KINDS, propDrawable, type IsoLayout, type TileRect, type WallSegment } from "@/lib/iso/layout";
import type { AgentPose } from "@/lib/iso/motion";
import { CHARACTER_HEAD_M } from "@/lib/iso/characters";
import type { AgentActivity } from "@/lib/agent-activity";
import { PX_PER_M, gridToScreen, type Camera, type GridBounds } from "@/lib/iso/projection";

/** A prop or wall that never moves while a layout stands. */
export interface StaticItem extends Drawable {
  kind: "prop" | "wall";
  assetId: string;
  facing: PropFacing;
  // A prop hung on a wall: it casts no shadow on the floor.
  mounted?: true;
}

export interface AgentItem extends HitDrawable {
  kind: "agent";
  pose: AgentPose;
  name: string;
  // Picks the character's clip; absent plays the waiting clip.
  activity?: AgentActivity;
}

const WALL_THICKNESS = 0.15;
// Agent footprint in metres: smaller than any seat or mat under it, so the occupant draws in front.
const AGENT_FOOTPRINT = 0.4;
// Height of the 2D placeholder character, used when the character atlases are not loaded.
export const AGENT_HEIGHT_M = 1.2;
// Screen px per metre of height at DPR 1 and scene scale 1.
export const PX_PER_M_HEIGHT = -gridToScreen(0, 0, 1).sy;
// Where the character stands in its sprite frame, relative to the base centre, at DPR 1 and scene scale 1.
// Where the drawn character stands in its frame: the 2D placeholder block, or the taller atlas character once loaded.
// Click bounds follow what is drawn, so a fallback agent does not take clicks meant for what stands behind it.
const PLACEHOLDER_HALF_WIDTH = 26;
const ATLAS_HALF_WIDTH = 40;
const spriteTop = (atlas: boolean) => (atlas ? CHARACTER_HEAD_M : AGENT_HEIGHT_M) * PX_PER_M_HEIGHT + 8;
// A click target never shrinks below this many screen px, however far the scene is scaled down.
const MIN_HIT_HALF_WIDTH_PX = 12;
const MIN_HIT_HEIGHT_PX = 36;

/** Height in CSS px of the atlas character drawn at scene scale `scale`. */
export const characterHeightPx = (scale: number): number => CHARACTER_HEAD_M * PX_PER_M_HEIGHT * scale;

/**
 * Click bounds of an agent at scene scale `scale`: the drawn sprite's (`atlas` for the character atlases, else the 2D
 * placeholder), widened to the minimum target size.
 */
export function agentHitBounds(scale: number, atlas = false): SpriteBounds {
  const k = scale > 0 ? scale : 1;
  const half = Math.max(atlas ? ATLAS_HALF_WIDTH : PLACEHOLDER_HALF_WIDTH, MIN_HIT_HALF_WIDTH_PX / k);
  return { left: -half, right: half, top: -Math.max(spriteTop(atlas), MIN_HIT_HEIGHT_PX / k), bottom: 8 };
}

function wallItem(w: WallSegment, index: number): StaticItem {
  // A "gy" edge lies along gx on the line gy = ty; a "gx" edge lies along gy on the line gx = tx.
  const alongX = w.edge === "gy";
  // A wall's footprint lies on the far side of its line. Centred on the line it would overlap the tile on the camera's
  // side, and the depth sort would then draw the wall over what stands or hangs there: a whiteboard or the clock on a
  // back wall, the cooler beside a divider.
  const out = WALL_THICKNESS / 2;
  return {
    id: `wall:${w.edge}:${w.tx}:${w.ty}:${index}`,
    kind: "wall",
    assetId: wallAssetId(w.height),
    facing: alongX ? 0 : 90,
    gx: alongX ? w.tx + 0.5 : w.tx - out,
    gy: alongX ? w.ty - out : w.ty + 0.5,
    w: alongX ? 1 : WALL_THICKNESS,
    d: alongX ? WALL_THICKNESS : 1,
  };
}

/** Props and walls of a layout in back-to-front order. Sorted once per layout; agents are merged in per frame. */
export function buildStatics(layout: IsoLayout): StaticItem[] {
  // Rugs lie flat under everything, so the floor pass draws them; they never join the depth sort.
  const props: StaticItem[] = layout.props.filter((p) => !FLAT_KINDS.has(p.kind)).map((p) => ({
    ...propDrawable(p),
    kind: "prop",
    assetId: propArtId(p),
    facing: p.facing ?? 0,
    ...(p.mounted ? { mounted: true as const } : {}),
  }));
  return sortDrawables([...props, ...layout.walls.map(wallItem)]);
}

/**
 * An agent as it is drawn at `pose`. The pose's height moves the sprite and its click bounds but not the draw order:
 * a body sunk into a seat would otherwise sort as lower than the seat, and be drawn behind it in every direction.
 */
export function agentItem(pose: AgentPose, name = "", scale = 1, activity?: AgentActivity, atlas = false): AgentItem {
  const item: AgentItem = { id: pose.key, kind: "agent", pose, name, activity, gx: pose.gx, gy: pose.gy, w: AGENT_FOOTPRINT, d: AGENT_FOOTPRINT, sprite: agentHitBounds(scale, atlas) };
  if (pose.gz) item.lift = pose.gz;
  // A walker's footprint would reach over the edge of the tile it walks on, into a chair drawn off its own tile, and
  // the walker would then be drawn over a chair it passes behind.
  if (pose.walking) item.point = true;
  if (pose.under) item.under = pose.under;
  // As a point it would be behind the centre of its own seat for the first and last steps of a walk, and the seat
  // would be drawn over it for those frames.
  if (pose.over) item.over = pose.over;
  // Only the atlas has a seated body: the placeholder block is drawn at its full height, and is clicked there.
  if (pose.sit && atlas) item.sit = pose.sit;
  return item;
}

// Space the scene needs around the floor diamond: walls and tall props rise above its back edges.
const HEAD_ROOM_M = 2.5;
/** CSS px kept free around the scene, at every scale. */
export const SCENE_MARGIN_PX = 12;
/** A scene never draws larger than the art's native scale. */
export const MAX_SCALE = 1;

/**
 * The screen rectangle of a layout at scene scale 1 and the default camera, without the margin: the floor diamond and
 * the walls above it. `floors` only raises the bottom: an L-shaped room ends above the front corner of its bounds.
 */
export function sceneExtent(bounds: GridBounds, floors?: readonly TileRect[]): { left: number; right: number; top: number; bottom: number } {
  const at = (gx: number, gy: number, gz = 0) => gridToScreen(gx, gy, gz);
  return {
    left: at(bounds.minGx, bounds.maxGy).sx,
    right: at(bounds.maxGx, bounds.minGy).sx,
    top: at(bounds.minGx, bounds.minGy, HEAD_ROOM_M).sy,
    bottom: floors?.length ? Math.max(...floors.map((f) => at(f.tx + f.w, f.ty + f.d).sy)) : at(bounds.maxGx, bounds.maxGy).sy,
  };
}

export interface SceneView {
  camera: Camera;
  // CSS px the canvas needs to show the whole scene at `camera`.
  width: number;
  height: number;
}

/**
 * Camera that fits the layout's floor and the walls above it into `width` CSS px, and the height that leaves.
 * `floors` only shortens the height: an L-shaped room ends above the front corner of its bounds. Without `maxHeight`
 * the camera is the same with or without it.
 * `maxHeight` also limits the scene to that many CSS px of height: the scale is then the smaller of the width fit and
 * the height fit, and the scene stays centred across the full `width`. The height fit uses the shortened height, so
 * pass the same `floors` to every call that shares a camera. The height is never above `maxHeight`, which counts as
 * at least 1 px. Without `maxHeight` the scale depends on the width alone.
 */
export function fitScene(bounds: GridBounds, width: number, floors?: readonly TileRect[], maxHeight?: number): SceneView {
  const { left, right, top, bottom } = sceneExtent(bounds, floors);
  const contentW = right - left;
  const contentH = bottom - top;
  const inner = Math.max(1, width - 2 * SCENE_MARGIN_PX);
  const innerH = maxHeight === undefined ? Infinity : Math.max(1, maxHeight - 2 * SCENE_MARGIN_PX);
  const scale = Math.min(MAX_SCALE, inner / contentW, innerH / contentH);
  return {
    camera: {
      pxPerM: PX_PER_M * scale,
      originX: SCENE_MARGIN_PX + (inner - contentW * scale) / 2 - left * scale,
      originY: SCENE_MARGIN_PX - top * scale,
    },
    width,
    height: sceneHeight(contentH, scale, maxHeight),
  };
}

/**
 * CSS px of height the canvas takes for a scene of `contentH` (at scale 1, without its margin) drawn at `scale`.
 * With `maxHeight` it is never above it, and `maxHeight` counts as at least 1 px.
 */
export function sceneHeight(contentH: number, scale: number, maxHeight?: number): number {
  const innerH = maxHeight === undefined ? Infinity : Math.max(1, maxHeight - 2 * SCENE_MARGIN_PX);
  // Capped at the room given, so rounding in the height fit cannot add a pixel to it.
  const height = Math.ceil(Math.min(contentH * scale, innerH) + 2 * SCENE_MARGIN_PX);
  // A limit with no room for the margins still holds: the view is that short and shows nothing useful.
  return maxHeight === undefined ? height : Math.min(height, Math.max(1, Math.floor(maxHeight)));
}
