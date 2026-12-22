// Canvas drawing for the iso scene. Everything draws in CSS px; the caller scales the context by the device pixel ratio.

import { drawContactShadow, floorAssetId, footprintRadii, clipGraphemes, snapDpr, spriteDrawRect, type AssetProvider, type Sprite } from "@/lib/iso/assets";
import type { IsoLayout } from "@/lib/iso/layout";
import { AGENT_HEIGHT_M, type AgentItem, type SceneView, type StaticItem } from "@/lib/iso/scene";
import type { ScreenRect } from "@/lib/iso/hit";
import { PX_PER_M, gridToScreen } from "@/lib/iso/projection";
import { getAgentColor } from "@/lib/agent-color";
import type { ZoneId } from "@/lib/pixel-scene-layout";

export interface ZoneLabels {
  desks: string;
  waiting: string;
  library: string;
  whiteboards: string;
  arcade: string;
}

const ZONE_LABEL: Partial<Record<ZoneId, keyof ZoneLabels>> = {
  workstation: "desks",
  waiting: "waiting",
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
// Zone labels hang on the back wall, where few seats put a name tag over them; the tags that still would are lifted clear.
const ZONE_LABEL_GY = 0.1;
const ZONE_LABEL_HEIGHT_M = 2.2;
const ZONE_LABEL_PX = 11;
const ZONE_LABEL_PAD_X = 6;
const ZONE_LABEL_PAD_Y = 3;
// Gap left between a lifted name tag and the zone label it clears.
const TAG_CLEARANCE_PX = 2;

export interface Assets {
  // Furniture, floor and walls: placeholder art, with baked sprites over it once loaded.
  props: AssetProvider;
  // Characters and name tags are always drawn in code.
  actors: AssetProvider;
}

const tagText = (name: string): string => {
  const clipped = clipGraphemes(name, LABEL_MAX_CHARS);
  return clipped === name ? name : `${clipGraphemes(name, LABEL_MAX_CHARS - 1)}…`;
};

/** Scene scale: CSS px per art px at DPR 1. */
const sceneScale = (view: SceneView): number => view.camera.pxPerM / PX_PER_M;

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

export interface ZoneLabelBox {
  text: string;
  // Centre of the text.
  sx: number;
  sy: number;
  // The pill behind it.
  rect: ScreenRect;
}

export const ZONE_LABEL_FONT = `700 ${ZONE_LABEL_PX}px sans-serif`;

/** Where each zone's name sits: centred on the zone along the back wall. `measure` returns the text width in ZONE_LABEL_FONT. */
export function zoneLabelBoxes(layout: IsoLayout, view: SceneView, labels: ZoneLabels, measure: (text: string) => number): ZoneLabelBox[] {
  const boxes: ZoneLabelBox[] = [];
  for (const zone of Object.values(layout.zones)) {
    const key = ZONE_LABEL[zone.id];
    if (!key) continue;
    const text = labels[key];
    const at = gridToScreen(zone.tx + zone.w / 2, ZONE_LABEL_GY, ZONE_LABEL_HEIGHT_M, view.camera);
    const w = measure(text) + 2 * ZONE_LABEL_PAD_X;
    const h = ZONE_LABEL_PX + 2 * ZONE_LABEL_PAD_Y;
    boxes.push({ text, sx: at.sx, sy: at.sy, rect: { x: at.sx - w / 2, y: at.sy - h / 2, w, h } });
  }
  return boxes;
}

/** Text width in the zone label font, measured on `ctx` without leaving its font changed. */
export function zoneLabelMeasure(ctx: CanvasRenderingContext2D): (text: string) => number {
  return (text) => {
    const font = ctx.font;
    ctx.font = ZONE_LABEL_FONT;
    const width = ctx.measureText(text).width;
    ctx.font = font;
    return width;
  };
}

/** Zone names on pills, drawn last so neither furniture nor a name tag can hide them. */
function drawZoneLabels(ctx: CanvasRenderingContext2D, boxes: readonly ZoneLabelBox[]): void {
  ctx.save();
  ctx.font = ZONE_LABEL_FONT;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const { text, sx, sy, rect } of boxes) {
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.fillStyle = "#3a3a3c";
    ctx.fillText(text, sx, sy);
  }
  ctx.restore();
}

/** Screen rectangle of a name tag sprite placed above the head of an agent standing at (gx, gy). */
export function nameTagRect(tag: Sprite, gx: number, gy: number, view: SceneView): ScreenRect {
  const head = gridToScreen(gx, gy, AGENT_HEIGHT_M, view.camera);
  const r = spriteDrawRect(tag, head.sx, head.sy - TAG_GAP_PX, TAG_SCALE);
  return { x: r.x, y: r.y, w: r.w, h: r.h };
}

/** The name tag sprite of an agent at this DPR: the one `drawItems` draws, so hit tests can use its exact size. */
export function nameTagSprite(actors: AssetProvider, name: string, dpr: number): Sprite {
  return actors.get("nametag", 0, snapDpr(dpr * TAG_SCALE), { label: tagText(name) });
}

const overlaps = (a: ScreenRect, b: ScreenRect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A tag rectangle moved straight up until it covers none of `labels`; a tag already clear stays above its head. */
export function clearOfLabels(tag: ScreenRect, labels: readonly ScreenRect[]): ScreenRect {
  let y = tag.y;
  // Each pass lifts the tag above the lowest label it still touches; a label can be cleared at most once, as the tag only rises.
  for (let pass = 0; pass <= labels.length; pass++) {
    const hit = labels.filter((l) => overlaps({ ...tag, y }, l));
    if (hit.length === 0) break;
    y = Math.min(...hit.map((l) => l.y)) - TAG_CLEARANCE_PX - tag.h;
  }
  return { ...tag, y };
}

/** Where every agent's name tag goes: above its head, lifted clear of any zone label. Drawing and hit testing both use this. */
export function placeNameTags(
  agents: readonly AgentItem[],
  view: SceneView,
  actors: AssetProvider,
  dpr: number,
  labelBoxes: readonly ZoneLabelBox[],
): Map<string, { sprite: Sprite; rect: ScreenRect }> {
  const labels = labelBoxes.map((b) => b.rect);
  const placed = new Map<string, { sprite: Sprite; rect: ScreenRect }>();
  for (const agent of agents) {
    const sprite = nameTagSprite(actors, agent.name, dpr);
    placed.set(agent.id, { sprite, rect: clearOfLabels(nameTagRect(sprite, agent.pose.gx, agent.pose.gy, view), labels) });
  }
  return placed;
}

interface FrameInput {
  ctx: CanvasRenderingContext2D;
  layout: IsoLayout;
  labels: ZoneLabels;
  view: SceneView;
  dpr: number;
  assets: Assets;
  // Walls, props and agents in back-to-front order.
  order: readonly (StaticItem | AgentItem)[];
  selected: ReadonlySet<string>;
}

/**
 * Walls, props, agents, name tags, then zone labels above everything. The floor is drawn by the caller.
 * Returns each agent's name tag rectangle as drawn, so hit tests target exactly what is on screen.
 */
export function drawItems({ ctx, layout, labels, view, dpr, assets, order, selected }: FrameInput): Map<string, ScreenRect> {
  const scale = sceneScale(view);
  const spriteDpr = snapDpr(scale * dpr);
  for (const item of order) {
    if (item.kind === "agent") {
      drawAgent(ctx, view, item, selected.has(item.id), assets.actors, spriteDpr, scale);
      continue;
    }
    const at = gridToScreen(item.gx, item.gy, 0, view.camera);
    // Walls and furniture standing on the floor cast a contact shadow; flat rugs and floors do not.
    if (item.kind === "prop" && item.w && item.d) drawContactShadow(ctx, item.w, item.d, view.camera, at.sx, at.sy);
    drawSprite(ctx, assets.props.get(item.assetId, item.facing, spriteDpr), at.sx, at.sy, scale);
  }
  const boxes = zoneLabelBoxes(layout, view, labels, zoneLabelMeasure(ctx));
  const agents = order.filter((item): item is AgentItem => item.kind === "agent");
  const drawn = new Map<string, ScreenRect>();
  for (const [id, { sprite, rect }] of placeNameTags(agents, view, assets.actors, dpr, boxes)) {
    ctx.drawImage(sprite.image, rect.x, rect.y, rect.w, rect.h);
    drawn.set(id, rect);
  }
  drawZoneLabels(ctx, boxes);
  return drawn;
}

function drawAgent(ctx: CanvasRenderingContext2D, view: SceneView, agent: AgentItem, selected: boolean, actors: AssetProvider, spriteDpr: number, scale: number): void {
  const { pose } = agent;
  const bob = pose.walking && pose.step === 1 ? 0.04 : 0;
  const foot = gridToScreen(pose.gx, pose.gy, 0, view.camera);
  drawContactShadow(ctx, 0.5, 0.5, view.camera, foot.sx, foot.sy);
  if (selected) {
    ctx.save();
    ctx.strokeStyle = "#ffd54a";
    ctx.lineWidth = 2;
    ctx.beginPath();
    const { rx, ry } = footprintRadii(0.5, 0.5, view.camera);
    ctx.ellipse(foot.sx, foot.sy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  const at = gridToScreen(pose.gx, pose.gy, bob, view.camera);
  drawSprite(ctx, actors.get("character", pose.facing, spriteDpr, { tint: getAgentColor(agent.name) }), at.sx, at.sy, scale);
}
