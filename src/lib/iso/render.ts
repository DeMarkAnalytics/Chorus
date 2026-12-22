// Canvas drawing for the iso scene. Everything draws in CSS px; the caller scales the context by the device pixel ratio.

import { drawContactShadow, floorAssetId, snapDpr, spriteDrawRect, type AssetProvider, type Sprite } from "@/lib/iso/assets";
import type { IsoLayout } from "@/lib/iso/layout";
import type { AgentPose } from "@/lib/iso/motion";
import { AGENT_HEIGHT_M, type AgentItem, type SceneView, type StaticItem } from "@/lib/iso/scene";
import { PX_PER_M, gridToScreen } from "@/lib/iso/projection";
import type { ZoneId } from "@/lib/pixel-scene-layout";

export interface ZoneLabels {
  desks: string;
  library: string;
  whiteboards: string;
  arcade: string;
}

const ZONE_LABEL: Partial<Record<ZoneId, keyof ZoneLabels>> = {
  workstation: "desks",
  library: "library",
  whiteboard: "whiteboards",
  arcade: "arcade",
};

// Hair-thin gaps show between neighbouring floor tiles when each is drawn at its exact size, so tiles overlap a little.
const FLOOR_OVERLAP = 1.04;
const LABEL_MAX_CHARS = 14;
const TAG_GAP_PX = 3;
// Name tags draw at this fraction of their 12 px design size, so a row of agents does not hide behind its own labels.
const TAG_SCALE = 0.75;
const PALETTE = ["#3f8f8a", "#d0705a", "#d9a441", "#5f9a5a", "#6f7fc9", "#b46fc0", "#c9778f", "#4e9bc2"];

export interface DrawAgent {
  pose: AgentPose;
  name: string;
  tint: string;
}

export interface Assets {
  // Furniture, floor and walls: placeholder art, with baked sprites over it once loaded.
  props: AssetProvider;
  // Characters and name tags are always drawn in code.
  actors: AssetProvider;
}

export function agentTint(key: string, hash: (key: string) => number): string {
  return PALETTE[hash(key) % PALETTE.length];
}

export const tagText = (name: string): string => (name.length > LABEL_MAX_CHARS ? `${name.slice(0, LABEL_MAX_CHARS - 1)}…` : name);

/** Scene scale: CSS px per art px at DPR 1. */
export const sceneScale = (view: SceneView): number => view.camera.pxPerM / PX_PER_M;

function drawSprite(ctx: CanvasRenderingContext2D, sprite: Sprite, sx: number, sy: number, scale: number): void {
  const r = spriteDrawRect(sprite, sx, sy, scale);
  ctx.drawImage(sprite.image, r.x, r.y, r.w, r.h);
}

/** The floor tiles: static for a layout and view, so the caller can keep the result as a bitmap. */
export function drawFloor(ctx: CanvasRenderingContext2D, layout: IsoLayout, view: SceneView, dpr: number, assets: Assets): void {
  const scale = sceneScale(view);
  const spriteDpr = snapDpr(scale * dpr);
  const { minGx, minGy, maxGx, maxGy } = layout.bounds;
  const zoneAt = (tx: number) => Object.values(layout.zones).find((z) => tx >= z.tx && tx < z.tx + z.w);
  const tiles = new Map<string, Sprite>();
  for (let ty = minGy; ty < maxGy; ty++) {
    for (let tx = minGx; tx < maxGx; tx++) {
      const zone = ty >= layout.zones.workstation.ty ? zoneAt(tx) : undefined;
      const id = floorAssetId(zone?.floor ?? "wood");
      let sprite = tiles.get(id);
      if (!sprite) tiles.set(id, (sprite = assets.props.get(id, 0, spriteDpr)));
      const at = gridToScreen(tx + 0.5, ty + 0.5, 0, view.camera);
      drawSprite(ctx, sprite, at.sx, at.sy, scale * FLOOR_OVERLAP);
    }
  }
}

/** Zone names on pills over the corridor, drawn after the props so furniture cannot hide them. */
function drawZoneLabels(ctx: CanvasRenderingContext2D, layout: IsoLayout, view: SceneView, labels: ZoneLabels): void {
  const px = 11;
  ctx.save();
  ctx.font = `700 ${px}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const zone of Object.values(layout.zones)) {
    const key = ZONE_LABEL[zone.id];
    if (!key) continue;
    const at = gridToScreen(zone.tx + zone.w / 2, 0.5, 0, view.camera);
    const w = ctx.measureText(labels[key]).width + 12;
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillRect(at.sx - w / 2, at.sy - px / 2 - 3, w, px + 6);
    ctx.fillStyle = "#3a3a3c";
    ctx.fillText(labels[key], at.sx, at.sy);
  }
  ctx.restore();
}

export interface FrameInput {
  ctx: CanvasRenderingContext2D;
  layout: IsoLayout;
  labels: ZoneLabels;
  view: SceneView;
  dpr: number;
  assets: Assets;
  // Walls, props and agents in back-to-front order.
  order: readonly (StaticItem | AgentItem)[];
  agents: ReadonlyMap<string, DrawAgent>;
  selected: ReadonlySet<string>;
}

/** Walls, props, agents, then name tags above everything. The floor is drawn by the caller. */
export function drawItems({ ctx, layout, labels, view, dpr, assets, order, agents, selected }: FrameInput): void {
  const scale = sceneScale(view);
  const spriteDpr = snapDpr(scale * dpr);
  for (const item of order) {
    if (item.kind === "agent") {
      const agent = agents.get(item.id);
      if (agent) drawAgent(ctx, view, agent, selected.has(item.id), assets.actors, spriteDpr, scale);
      continue;
    }
    const at = gridToScreen(item.gx, item.gy, 0, view.camera);
    // Walls and furniture standing on the floor cast a contact shadow; flat rugs and floors do not.
    if (item.kind === "prop" && item.w && item.d) drawContactShadow(ctx, item.w, item.d, view.camera, at.sx, at.sy);
    drawSprite(ctx, assets.props.get(item.assetId, item.facing, spriteDpr), at.sx, at.sy, scale);
  }
  drawZoneLabels(ctx, layout, view, labels);
  const tagDpr = snapDpr(dpr * TAG_SCALE);
  for (const item of order) {
    const agent = item.kind === "agent" ? agents.get(item.id) : undefined;
    if (!agent) continue;
    const head = gridToScreen(agent.pose.gx, agent.pose.gy, AGENT_HEIGHT_M, view.camera);
    const tag = assets.actors.get("nametag", 0, tagDpr, { label: tagText(agent.name) });
    drawSprite(ctx, tag, head.sx, head.sy - TAG_GAP_PX, TAG_SCALE);
  }
}

function drawAgent(ctx: CanvasRenderingContext2D, view: SceneView, agent: DrawAgent, selected: boolean, actors: AssetProvider, spriteDpr: number, scale: number): void {
  const { pose } = agent;
  const bob = pose.walking && pose.step === 1 ? 0.04 : 0;
  const foot = gridToScreen(pose.gx, pose.gy, 0, view.camera);
  drawContactShadow(ctx, 0.5, 0.5, view.camera, foot.sx, foot.sy);
  if (selected) {
    ctx.save();
    ctx.strokeStyle = "#ffd54a";
    ctx.lineWidth = 2;
    ctx.beginPath();
    const half = gridToScreen(0.5, 0, 0, view.camera);
    const origin = gridToScreen(0, 0, 0, view.camera);
    ctx.ellipse(foot.sx, foot.sy, Math.abs(half.sx - origin.sx), Math.abs(half.sy - origin.sy), 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  const at = gridToScreen(pose.gx, pose.gy, bob, view.camera);
  drawSprite(ctx, actors.get("character", pose.facing, spriteDpr, { tint: agent.tint }), at.sx, at.sy, scale);
}
