// Scene model for the iso canvas: the sorted static drawables of a layout, the camera that fits it, and agent drawables.

import { mergeDrawables, sortDrawables, type Drawable } from "@/lib/iso/depth";
import { propAssetId, wallAssetId, type PropFacing } from "@/lib/iso/assets";
import type { HitDrawable, SpriteBounds } from "@/lib/iso/hit";
import { propDrawable, type IsoLayout, type IsoProp, type WallSegment } from "@/lib/iso/layout";
import type { AgentPose } from "@/lib/iso/motion";
import { PX_PER_M, gridToScreen, type Camera, type GridBounds } from "@/lib/iso/projection";

/** A prop or wall that never moves while a layout stands. */
export interface StaticItem extends Drawable {
  kind: "prop" | "wall";
  assetId: string;
  facing: PropFacing;
}

export interface AgentItem extends HitDrawable {
  kind: "agent";
  pose: AgentPose;
}

export const WALL_THICKNESS = 0.15;
export const WALL_HEIGHT_M = 2.4;
// Agent footprint in metres: smaller than any seat or mat under it, so the occupant draws in front.
export const AGENT_FOOTPRINT = 0.4;
export const AGENT_HEIGHT_M = 1.2;
// Where the character stands in its sprite frame at DPR 1 and scene scale 1, relative to the base centre.
export const AGENT_SPRITE: SpriteBounds = { left: -26, right: 26, top: -(AGENT_HEIGHT_M * 156 + 8), bottom: 8 };

// Seats are modelled with their back toward +gy at facing 0; the layout seats agents facing -gy, so turn them half way round.
const PROP_FACING: Partial<Record<IsoProp["kind"], PropFacing>> = { chair: 180, libseat: 180 };

function wallItem(w: WallSegment, index: number): StaticItem {
  // A "gy" edge lies along gx on the line gy = ty; a "gx" edge lies along gy on the line gx = tx.
  const alongX = w.edge === "gy";
  return {
    id: `wall:${w.edge}:${w.tx}:${w.ty}:${index}`,
    kind: "wall",
    assetId: wallAssetId(w.height),
    facing: alongX ? 0 : 90,
    gx: alongX ? w.tx + 0.5 : w.tx,
    gy: alongX ? w.ty : w.ty + 0.5,
    w: alongX ? 1 : WALL_THICKNESS,
    d: alongX ? WALL_THICKNESS : 1,
  };
}

/** Props and walls of a layout in back-to-front order. Sorted once per layout; agents are merged in per frame. */
export function buildStatics(layout: IsoLayout): StaticItem[] {
  const props: StaticItem[] = layout.props.map((p) => ({
    ...propDrawable(p),
    kind: "prop",
    assetId: propAssetId(p.kind, p.index),
    facing: PROP_FACING[p.kind] ?? 0,
  }));
  return sortDrawables([...props, ...layout.walls.map(wallItem)]);
}

export function agentItem(pose: AgentPose): AgentItem {
  return { id: pose.key, kind: "agent", pose, gx: pose.gx, gy: pose.gy, w: AGENT_FOOTPRINT, d: AGENT_FOOTPRINT, sprite: AGENT_SPRITE };
}

/** Everything but the floor, back to front. */
export function drawOrder(statics: readonly StaticItem[], agents: readonly AgentItem[]): (StaticItem | AgentItem)[] {
  return mergeDrawables(statics, agents);
}

// Space the scene needs around the floor diamond: walls and tall props rise above its back edges.
const HEAD_ROOM_M = 2.5;
const MARGIN_PX = 12;
// A scene never draws larger than the art's native scale.
const MAX_SCALE = 1;

export interface SceneView {
  camera: Camera;
  // CSS px the canvas needs to show the whole scene at `camera`.
  width: number;
  height: number;
}

/** Camera that fits the layout's floor and the walls above it into `width` CSS px, and the height that leaves. */
export function fitScene(bounds: GridBounds, width: number): SceneView {
  const at = (gx: number, gy: number, gz = 0) => gridToScreen(gx, gy, gz);
  const left = at(bounds.minGx, bounds.maxGy).sx;
  const right = at(bounds.maxGx, bounds.minGy).sx;
  const top = at(bounds.minGx, bounds.minGy, HEAD_ROOM_M).sy;
  const bottom = at(bounds.maxGx, bounds.maxGy).sy;
  const contentW = right - left;
  const contentH = bottom - top;
  const inner = Math.max(1, width - 2 * MARGIN_PX);
  const scale = Math.min(MAX_SCALE, inner / contentW);
  return {
    camera: {
      pxPerM: PX_PER_M * scale,
      originX: MARGIN_PX + (inner - contentW * scale) / 2 - left * scale,
      originY: MARGIN_PX - top * scale,
    },
    width,
    height: Math.ceil(contentH * scale + 2 * MARGIN_PX),
  };
}
