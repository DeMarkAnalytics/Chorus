// Canvas drawing for the iso scene. Everything draws in CSS px; the caller scales the context by the device pixel ratio.

import { drawContactShadow, floorAssetId, propAssetId, footprintRadii, clipGraphemes, snapDpr, spriteDrawRect, type AssetProvider, type Sprite } from "@/lib/iso/assets";
import { FLAT_KINDS, propDrawable, type IsoLayout } from "@/lib/iso/layout";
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
// Gap left between a lifted name tag and the zone label or tag it clears.
const TAG_CLEARANCE_PX = 2;
// Tags also step around each other up to this many agents; past it the scene is too dense for any placement to help,
// and the per-frame cost stays linear in the roster.
const DECLUTTER_MAX_AGENTS = 60;
// To clear other tags, a tag rises at most this many steps (its height plus the clearance gap) above its head, and slides
// sideways at most this fraction of its width; past that it keeps its place.
const MAX_TAG_LIFT_STEPS = 4;
const TAG_SLIDES = [0, -0.25, 0.25, -0.5, 0.5];
// A tag moved further than this from its head gets a leader line back to it.
const LEADER_MIN_PX = 4;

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
  // Flat props (rugs) lie on the tiles, under everything the depth sort draws.
  for (const p of layout.props) {
    if (!FLAT_KINDS.has(p.kind)) continue;
    const id = propAssetId(p.kind, p.index);
    const facing = p.facing ?? 0;
    const key = `${id}@${facing}`;
    let sprite = tiles.get(key);
    if (!sprite) tiles.set(key, (sprite = assets.props.get(id, facing, spriteDpr)));
    const { gx, gy } = propDrawable(p);
    const at = gridToScreen(gx, gy, 0, view.camera);
    drawSprite(ctx, sprite, at.sx, at.sy, scale);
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

/** The name tag sprite of an agent at this DPR. */
function nameTagSprite(actors: AssetProvider, name: string, dpr: number): Sprite {
  return actors.get("nametag", 0, snapDpr(dpr * TAG_SCALE), { label: tagText(name) });
}

/** A tag rectangle moved straight up until it covers none of `obstacles`; a tag already clear stays where it is. */
export function liftClearOf(tag: ScreenRect, obstacles: readonly ScreenRect[]): ScreenRect {
  let y = tag.y;
  // Each pass lifts the tag above the highest obstacle it still touches; one can be cleared at most once, as the tag only rises.
  for (let pass = 0; pass <= obstacles.length; pass++) {
    let top = Infinity;
    for (const l of obstacles) {
      if (tag.x < l.x + l.w && l.x < tag.x + tag.w && y < l.y + l.h && l.y < y + tag.h) top = Math.min(top, l.y);
    }
    if (top === Infinity) break;
    y = top - TAG_CLEARANCE_PX - tag.h;
  }
  return y === tag.y ? tag : { ...tag, y };
}

export interface PlacedTag {
  sprite: Sprite;
  rect: ScreenRect;
  // Where the tag would sit with nothing in the way: centred just above the agent's head.
  home: ScreenRect;
}

/**
 * Where every agent's name tag goes: above its head, lifted clear of every zone label and, in scenes of up to
 * DECLUTTER_MAX_AGENTS agents, lifted or slid a little clear of nearer agents' tags. `agents` is in draw order (back to
 * front), and so is the result.
 * drawItems draws these and returns them for hit tests.
 */
export function placeNameTags(
  agents: readonly AgentItem[],
  view: SceneView,
  actors: AssetProvider,
  dpr: number,
  labelBoxes: readonly ZoneLabelBox[],
): Map<string, PlacedTag> {
  const labels = labelBoxes.map((b) => b.rect);
  const declutter = agents.length <= DECLUTTER_MAX_AGENTS;
  const tags: PlacedTag[] = new Array(agents.length);
  const obstacles: ScreenRect[] = [...labels];
  // Front to back: the nearest agents keep their tags above their heads, and tags further back step up around them.
  for (let i = agents.length - 1; i >= 0; i--) {
    const agent = agents[i];
    const sprite = nameTagSprite(actors, agent.name, dpr);
    const home = nameTagRect(sprite, agent.pose.gx, agent.pose.gy, view);
    // Zone labels are always cleared; other tags only within the lift limit, so a tag never strays far from its agent.
    let rect = liftClearOf(home, labels);
    if (declutter) {
      const maxLift = MAX_TAG_LIFT_STEPS * (home.h + TAG_CLEARANCE_PX) + 1e-6;
      let best: ScreenRect | undefined;
      let bestCost = Infinity;
      // The nearest clear spot: straight up first, then slid a little to either side; a slide counts as much as a lift.
      for (const slide of TAG_SLIDES) {
        const dx = slide * home.w;
        if (Math.abs(dx) >= bestCost) break;
        const clear = liftClearOf({ ...rect, x: rect.x + dx }, obstacles);
        const lift = home.y - clear.y;
        const cost = lift + Math.abs(dx);
        if (lift <= maxLift && cost < bestCost) {
          best = clear;
          bestCost = cost;
        }
      }
      if (best) rect = best;
      obstacles.push(rect);
    }
    tags[i] = { sprite, rect, home };
  }
  // Insertion order is draw order: back to front, so a nearer agent's tag draws over a further one where they still meet.
  const placed = new Map<string, PlacedTag>();
  agents.forEach((agent, i) => placed.set(agent.id, tags[i]));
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

/** A thin line from each moved tag straight down to the head it names (a tag slides at most half its width, so it stays above). */
function drawLeaders(ctx: CanvasRenderingContext2D, tags: Iterable<PlacedTag>): void {
  ctx.save();
  ctx.strokeStyle = "rgba(58,58,60,0.7)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const { rect, home } of tags) {
    if (Math.hypot(rect.x - home.x, rect.y - home.y) < LEADER_MIN_PX) continue;
    const x = home.x + home.w / 2;
    ctx.moveTo(x, rect.y + rect.h);
    ctx.lineTo(x, home.y + home.h);
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Walls, props, agents, name tags, then zone labels above everything. The floor is drawn by the caller.
 * Returns each agent's name tag rectangle as drawn, so hit tests target exactly what is on screen.
 */
export function drawItems({ ctx, layout, labels, view, dpr, assets, order, selected }: FrameInput): Map<string, PlacedTag> {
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
  const placed = placeNameTags(agents, view, assets.actors, dpr, boxes);
  drawLeaders(ctx, placed.values());
  for (const { sprite, rect } of placed.values()) ctx.drawImage(sprite.image, rect.x, rect.y, rect.w, rect.h);
  drawZoneLabels(ctx, boxes);
  return placed;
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
