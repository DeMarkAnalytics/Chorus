// Canvas drawing for the iso scene. Everything draws in CSS px; the caller scales the context by the device pixel ratio.

import { drawContactShadow, floorAssetId, propArtId, footprintRadii, clipGraphemes, snapDpr, spriteDrawRect, type AssetProvider, type Sprite } from "@/lib/iso/assets";
import { FLAT_KINDS, propDrawable, zoneAt, type IsoLayout } from "@/lib/iso/layout";
import { AGENT_HEIGHT_M, PX_PER_M_HEIGHT, type AgentItem, type SceneView, type StaticItem } from "@/lib/iso/scene";
import type { ScreenRect } from "@/lib/iso/hit";
import { PX_PER_M, gridToScreen } from "@/lib/iso/projection";
import { getAgentColor } from "@/lib/agent-color";
import { CLIP_HEAD_M, clipFor, seatedHipRow } from "@/lib/iso/characters";
import { hashKey } from "@/lib/pixel-scene-layout";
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
// Zone labels hang where the layout puts them (zone.label); name tags that would cover one are lifted clear.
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
  // Characters (the Meshy atlases once loaded, else the 2D placeholder) and name tags, which are drawn in code.
  actors: AssetProvider;
}

const tagText = (name: string): string => {
  const clipped = clipGraphemes(name, LABEL_MAX_CHARS);
  return clipped === name ? name : `${clipGraphemes(name, LABEL_MAX_CHARS - 1)}…`;
};

/** Scene scale: CSS px per art px at DPR 1. */
const sceneScale = (view: SceneView): number => view.camera.pxPerM / PX_PER_M;

/** The sprite DPR every prop and character of a view is asked for: scene scale x device pixel ratio, snapped. */
export const sceneSpriteDpr = (view: SceneView, dpr: number): number => snapDpr(sceneScale(view) * dpr);

/** What a frame may leave out: with `cull`, everything that lies entirely outside the view's canvas. */
export interface DrawOptions {
  // The sprite DPR to draw props and characters from, when it is not the one the view asks for: a scene that is being
  // zoomed keeps the one it had until the zoom rests.
  spriteDpr?: number;
  cull?: boolean;
}

// Whether a rectangle in CSS px lies entirely outside the view's canvas.
const outside = (view: SceneView, x: number, y: number, w: number, h: number): boolean => x >= view.width || y >= view.height || x + w <= 0 || y + h <= 0;

// Room around an agent's feet that holds its sprite in every clip and facing, its shadow and its selection ring, in
// art px (scene scale 1): the atlas frame reaches 112 px to each side of the anchor, 310 px above it and 44 px below.
// The shadow and the ring are smaller. Kept tight: this is how much is drawn again when an agent's look changes.
const AGENT_REACH = { side: 114, up: 312, down: 46 };

function drawSprite(ctx: CanvasRenderingContext2D, sprite: Sprite, sx: number, sy: number, scale: number): void {
  if (!sprite.src && !sprite.flip) {
    const r = spriteDrawRect(sprite, sx, sy, scale);
    ctx.drawImage(sprite.image, r.x, r.y, r.w, r.h);
    return;
  }
  // An atlas cell, possibly mirrored about the anchor: draw it relative to the anchor point.
  ctx.save();
  ctx.translate(sx, sy);
  if (sprite.flip) ctx.scale(-1, 1);
  const r = spriteDrawRect(sprite, 0, 0, scale);
  const src = sprite.src ?? { x: 0, y: 0 };
  ctx.drawImage(sprite.image, src.x, src.y, sprite.w, sprite.h, r.x, r.y, r.w, r.h);
  ctx.restore();
}

/**
 * Draw a seated character lowered `sit` metres onto its seat, feet where they are: the frame above the hip line moves
 * down whole, the legs between the hip line and the floor are drawn shorter, and what lies below the anchor stays.
 */
function drawSeated(ctx: CanvasRenderingContext2D, sprite: Sprite, sx: number, sy: number, scale: number, sit: number): void {
  ctx.save();
  ctx.translate(sx, sy);
  if (sprite.flip) ctx.scale(-1, 1);
  const r = spriteDrawRect(sprite, 0, 0, scale);
  const src = sprite.src ?? { x: 0, y: 0 };
  // CSS px per bitmap px, and bitmap px per metre of height.
  const k = r.h / sprite.h;
  const perM = PX_PER_M_HEIGHT * sprite.dpr;
  const hip = seatedHipRow(sprite.anchor.y, perM);
  const drop = sit * perM * k;
  const legs = sprite.anchor.y - hip;
  // Feet first, then the legs, then the body: each part starts a bitmap row early and the next one covers it, so no
  // seam shows where two parts meet on a fraction of a pixel.
  ctx.drawImage(sprite.image, src.x, src.y + sprite.anchor.y - 1, sprite.w, sprite.h - sprite.anchor.y + 1, r.x, -k, r.w, (sprite.h - sprite.anchor.y + 1) * k);
  ctx.drawImage(sprite.image, src.x, src.y + hip - 1, sprite.w, legs + 1, r.x, r.y + (hip - 1) * k + drop, r.w, (legs + 1) * k - drop);
  ctx.drawImage(sprite.image, src.x, src.y, sprite.w, hip, r.x, r.y + drop, r.w, hip * k);
  ctx.restore();
}

/** The floor tiles: static for a layout and view, so the caller can keep the result as a bitmap. */
export function drawFloor(ctx: CanvasRenderingContext2D, layout: IsoLayout, view: SceneView, dpr: number, assets: Assets, options: DrawOptions = {}): void {
  const scale = sceneScale(view);
  const spriteDpr = options.spriteDpr ?? sceneSpriteDpr(view, dpr);
  const draw = (sprite: Sprite, sx: number, sy: number, k: number) => {
    if (options.cull) {
      const r = spriteDrawRect(sprite, sx, sy, k);
      if (outside(view, r.x, r.y, r.w, r.h)) return;
    }
    drawSprite(ctx, sprite, sx, sy, k);
  };
  const zones = Object.values(layout.zones);
  const tiles = new Map<string, Sprite>();
  // Only the room's own floor: an L-shaped room leaves a corner of its bounds bare.
  for (const floor of layout.floors) {
    for (let ty = floor.ty; ty < floor.ty + floor.d; ty++) {
      for (let tx = floor.tx; tx < floor.tx + floor.w; tx++) {
        // Corridors are wood.
        const zone = zoneAt(zones, tx, ty);
        const id = floorAssetId(zone?.floor ?? "wood");
        let sprite = tiles.get(id);
        if (!sprite) tiles.set(id, (sprite = assets.props.get(id, 0, spriteDpr)));
        const at = gridToScreen(tx + 0.5, ty + 0.5, 0, view.camera);
        draw(sprite, at.sx, at.sy, scale * FLOOR_OVERLAP);
      }
    }
  }
  // Flat props (rugs) lie on the tiles, under everything the depth sort draws.
  for (const p of layout.props) {
    if (!FLAT_KINDS.has(p.kind)) continue;
    const id = propArtId(p);
    const facing = p.facing ?? 0;
    const key = `${id}@${facing}`;
    let sprite = tiles.get(key);
    if (!sprite) tiles.set(key, (sprite = assets.props.get(id, facing, spriteDpr)));
    const { gx, gy } = propDrawable(p);
    const at = gridToScreen(gx, gy, 0, view.camera);
    draw(sprite, at.sx, at.sy, scale);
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

/** Where each zone's name sits: at the zone's label anchor. `measure` returns the text width in ZONE_LABEL_FONT. */
export function zoneLabelBoxes(layout: IsoLayout, view: SceneView, labels: ZoneLabels, measure: (text: string) => number): ZoneLabelBox[] {
  const boxes: ZoneLabelBox[] = [];
  for (const zone of Object.values(layout.zones)) {
    const key = ZONE_LABEL[zone.id];
    if (!key) continue;
    const text = labels[key];
    const at = gridToScreen(zone.label.gx, zone.label.gy, zone.label.z, view.camera);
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

/**
 * Screen rectangle of a name tag sprite placed above the head of an agent standing at (gx, gy). `headM` is the head's
 * height in metres: the drawn character's clip height, or the 2D placeholder's when the atlases are not loaded.
 */
export function nameTagRect(tag: Sprite, gx: number, gy: number, view: SceneView, headM = AGENT_HEIGHT_M): ScreenRect {
  const head = gridToScreen(gx, gy, headM, view.camera);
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
  // Head height in metres per agent id, as drawn this frame; an agent missing here uses the 2D placeholder's.
  heads?: ReadonlyMap<string, number>,
): Map<string, PlacedTag> {
  const labels = labelBoxes.map((b) => b.rect);
  const declutter = agents.length <= DECLUTTER_MAX_AGENTS;
  const tags: PlacedTag[] = new Array(agents.length);
  const obstacles: ScreenRect[] = [...labels];
  // Front to back: the nearest agents keep their tags above their heads, and tags further back step up around them.
  for (let i = agents.length - 1; i >= 0; i--) {
    const agent = agents[i];
    const sprite = nameTagSprite(actors, agent.name, dpr);
    const home = nameTagRect(sprite, agent.pose.gx, agent.pose.gy, view, heads?.get(agent.id));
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

interface FrameInput extends DrawOptions {
  ctx: CanvasRenderingContext2D;
  layout: IsoLayout;
  labels: ZoneLabels;
  view: SceneView;
  dpr: number;
  assets: Assets;
  // Walls, props and agents in back-to-front order.
  order: readonly (StaticItem | AgentItem)[];
  selected: ReadonlySet<string>;
  // Clock for character clips (ms); a still scene (reduced motion) passes undefined and holds each clip's first frame.
  now?: number;
  // Name tag placement from an earlier frame with the same agents, poses and labels, to reuse instead of re-placing.
  tags?: Map<string, PlacedTag>;
  // Whether the characters draw from the atlases. Only read for an agent that `cull` leaves out: its name tag is
  // still placed, at the head height it would be drawn with, so tags do not jump at the edge of the view.
  atlas?: boolean;
  // The canvas already holds a picture of the room without its agents that is being stretched (see `drawPicture`).
  // The agents are drawn onto it inside these rectangles, and only furniture that stands in front of an agent is drawn
  // again, over it: nothing else sharp is drawn next to the soft picture. Everything still goes in the one draw order,
  // so an agent stays behind the desk it sits at.
  over?: readonly ScreenRect[];
  // The canvas already holds the walls, props and agents of this very frame: only name tags and labels are drawn.
  drawn?: boolean;
}

// Agents do not animate in lockstep: each clip starts at an offset from the agent's key.
const CLIP_PHASE_MS = 10_000;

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
export function drawItems({ ctx, layout, labels, view, dpr, assets, order, selected, now, tags, spriteDpr = sceneSpriteDpr(view, dpr), cull = false, atlas = false, over, drawn = false }: FrameInput): Map<string, PlacedTag> {
  let heads: Map<string, number>;
  if (drawn) {
    heads = new Map();
    for (const item of order) if (item.kind === "agent") heads.set(item.id, agentHeadM(item, atlas));
  } else {
    if (over) {
      ctx.save();
      ctx.beginPath();
      for (const r of over) ctx.rect(r.x, r.y, r.w, r.h);
      ctx.clip();
    }
    heads = drawOrder({ ctx, view, assets, order, selected, now, spriteDpr, cull, atlas, front: over !== undefined });
    if (over) ctx.restore();
  }
  const boxes = zoneLabelBoxes(layout, view, labels, zoneLabelMeasure(ctx));
  const placed = tags ?? placeNameTags(order.filter((item): item is AgentItem => item.kind === "agent"), view, assets.actors, dpr, boxes, heads);
  drawLeaders(ctx, placed.values());
  for (const { sprite, rect } of placed.values()) {
    if (cull && outside(view, rect.x, rect.y, rect.w, rect.h)) continue;
    ctx.drawImage(sprite.image, rect.x, rect.y, rect.w, rect.h);
  }
  drawZoneLabels(ctx, boxes);
  return placed;
}

interface PictureInput extends DrawOptions {
  ctx: CanvasRenderingContext2D;
  layout: IsoLayout;
  view: SceneView;
  dpr: number;
  assets: Assets;
  // Walls and props in back-to-front order, with or without agents among them.
  order: readonly (StaticItem | AgentItem)[];
  selected?: ReadonlySet<string>;
  now?: number;
  atlas?: boolean;
  // Stop before this item of `order`: the picture holds the floor and what is drawn before it.
  to?: number;
  // Go on from this item of `order`, on a canvas that holds a picture drawn `to` the same item.
  from?: number;
}

/**
 * The scene in `view` without name tags and labels: the floor, then the walls, props and agents of `order`. What
 * `drawFloor` and `drawItems` put on a canvas together, for a picture that is kept (see room-picture.ts): of the room
 * without its agents, which changes only with the layout, the camera and the sprites, or of a part of the scene with
 * the agents in it. A picture can be drawn in two steps, `to` an item and `from` it: the first step is the same for
 * every frame in which the items before that one do not change.
 */
export function drawPicture({ ctx, layout, view, dpr, assets, order, selected = NOBODY, now, spriteDpr = sceneSpriteDpr(view, dpr), cull = false, atlas = false, to, from }: PictureInput): void {
  if (from === undefined) drawFloor(ctx, layout, view, dpr, assets, { spriteDpr, cull });
  drawOrder({ ctx, view, assets, order, selected, now, spriteDpr, cull, atlas, front: false, from, to });
}

const NOBODY: ReadonlySet<string> = new Set();

/** Where an agent can change the picture of the room, whether any of that shows in the view, and its place in the order. */
export interface AgentArea {
  id: string;
  rect: ScreenRect;
  inView: boolean;
  index: number;
}

/**
 * The rectangle of each agent in `order` outside which the frame is the same as the room without that agent: around
 * the agent, widened by the shadow of the furniture drawn over it, which is cast before the agent is drawn and so lies
 * differently in a room without it. On whole device pixels, so a part drawn again meets the picture without a seam.
 */
export function agentAreas(view: SceneView, order: readonly (StaticItem | AgentItem)[], dpr: number): AgentArea[] {
  const scale = sceneScale(view);
  const props = new Map<string, StaticItem>();
  for (const item of order) if (item.kind !== "agent") props.set(item.id, item);
  const areas: AgentArea[] = [];
  for (const [index, item] of order.entries()) {
    if (item.kind !== "agent") continue;
    const reach = agentReach(view, item, scale);
    let left = reach.x;
    let top = reach.y;
    let right = reach.x + reach.w;
    let bottom = reach.y + reach.h;
    const cover = item.under === undefined ? undefined : props.get(item.under);
    if (cover && castsShadow(cover)) {
      const at = gridToScreen(cover.gx, cover.gy, 0, view.camera);
      const { rx, ry } = footprintRadii(cover.w, cover.d, view.camera);
      left = Math.min(left, at.sx - rx);
      top = Math.min(top, at.sy - ry);
      right = Math.max(right, at.sx + rx);
      bottom = Math.max(bottom, at.sy + ry);
    }
    left = Math.floor(left * dpr) / dpr;
    top = Math.floor(top * dpr) / dpr;
    const rect = { x: left, y: top, w: Math.ceil(right * dpr) / dpr - left, h: Math.ceil(bottom * dpr) / dpr - top };
    areas.push({ id: item.id, rect, inView: !outside(view, rect.x, rect.y, rect.w, rect.h), index });
  }
  return areas;
}

/** Whether two rectangles share any area. */
export const rectsTouch = (a: ScreenRect, b: ScreenRect): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/**
 * Everything that decides how an agent is drawn at one scale, and where among the furniture: two frames in which an
 * agent has the same look draw it alike. Its clip advances a few times a second, so the look lasts many frames.
 */
export function agentLook(agent: AgentItem, selected: boolean, actors: AssetProvider, spriteDpr: number, now: number | undefined): string {
  const { pose } = agent;
  const sprite = agentSprite(agent, actors, spriteDpr, now);
  return [
    agent.id,
    agent.name,
    pose.gx,
    pose.gy,
    pose.gz,
    pose.facing,
    pose.walking ? pose.step : "",
    pose.sit ?? 0,
    pose.under ?? "",
    (pose.over ?? []).join("+"),
    sprite.source,
    agentClip(agent),
    sprite.src?.x ?? 0,
    sprite.w,
    sprite.h,
    sprite.dpr,
    selected ? 1 : 0,
  ].join(",");
}

// Walls and furniture standing on the floor cast a contact shadow; flat rugs, floors and what hangs on a wall do not.
const castsShadow = (item: StaticItem): item is StaticItem & { w: number; d: number } => item.kind === "prop" && !item.mounted && !!item.w && !!item.d;

interface OrderInput {
  ctx: CanvasRenderingContext2D;
  view: SceneView;
  assets: Assets;
  order: readonly (StaticItem | AgentItem)[];
  selected: ReadonlySet<string>;
  now: number | undefined;
  spriteDpr: number;
  cull: boolean;
  atlas: boolean;
  // Onto a picture of the room: furniture is drawn again only over an agent.
  front: boolean;
  // Draw the items from `from` up to `to` only. The ones before `from` are on the canvas already, and are gone
  // through for the shadows they cast early.
  from?: number;
  to?: number;
}

/** Walls, props and agents in their order. Returns the head height of each agent, where its name tag goes. */
function drawOrder({ ctx, view, assets, order, selected, now, spriteDpr, cull, atlas, front, from = 0, to = order.length }: OrderInput): Map<string, number> {
  const scale = sceneScale(view);
  const heads = new Map<string, number>();
  // Onto a picture of the room, a piece of furniture is drawn again only over an agent that was drawn before it: these
  // are the places of the agents drawn so far.
  const behind: ScreenRect[] = [];
  // Furniture drawn over something else: a seat over its occupant, a desk over the chair and the agent pulled up to it.
  // It casts its shadow before what it covers is drawn, or the shadow would lie across the occupant's legs.
  const props = new Map<string, StaticItem>();
  for (const item of order) if (item.kind !== "agent") props.set(item.id, item);
  const shadowed = new Set<string>();
  const shadow = (item: StaticItem, drawn: boolean) => {
    // The picture of the room has every shadow already, and an agent is drawn over them as it is here.
    if (front || !castsShadow(item) || shadowed.has(item.id)) return;
    const at = gridToScreen(item.gx, item.gy, 0, view.camera);
    // Once only: not again when its own turn comes, over what it covers.
    shadowed.add(item.id);
    if (!drawn) return;
    if (cull) {
      const { rx, ry } = footprintRadii(item.w, item.d, view.camera);
      if (outside(view, at.sx - rx, at.sy - ry, 2 * rx, 2 * ry)) return;
    }
    drawContactShadow(ctx, item.w, item.d, view.camera, at.sx, at.sy);
  };
  for (let i = 0; i < to; i++) {
    const item = order[i];
    const drawn = i >= from;
    const cover = item.under === undefined ? undefined : props.get(item.under);
    if (cover) shadow(cover, drawn);
    if (item.kind === "agent") {
      if (!drawn) continue;
      // Before the sprite is asked for: a character that is not drawn must not build its tinted frames either.
      if (cull && agentOutside(view, item, scale)) heads.set(item.id, agentHeadM(item, atlas));
      else {
        heads.set(item.id, drawAgent(ctx, view, item, selected.has(item.id), assets.actors, spriteDpr, scale, now));
        if (front) behind.push(agentReach(view, item, scale));
      }
      continue;
    }
    shadow(item, drawn);
    if (!drawn) continue;
    const at = gridToScreen(item.gx, item.gy, 0, view.camera);
    const sprite = assets.props.get(item.assetId, item.facing, spriteDpr);
    if (cull || front) {
      const r = spriteDrawRect(sprite, at.sx, at.sy, scale);
      if (cull && outside(view, r.x, r.y, r.w, r.h)) continue;
      if (front && !behind.some((b) => rectsTouch(b, r))) continue;
    }
    drawSprite(ctx, sprite, at.sx, at.sy, scale);
  }
  return heads;
}

// The rectangle that holds everything of an agent: its sprite, shadow and ring all lie within AGENT_REACH of its feet.
function agentReach(view: SceneView, agent: AgentItem, scale: number): ScreenRect {
  const { pose } = agent;
  const foot = gridToScreen(pose.gx, pose.gy, 0, view.camera);
  // A body lifted onto a seat reaches higher than one on the floor, and one sunk into a seat reaches lower.
  const lift = foot.sy - gridToScreen(pose.gx, pose.gy, Math.max(0, pose.gz), view.camera).sy;
  const sink = gridToScreen(pose.gx, pose.gy, Math.min(0, pose.gz), view.camera).sy - foot.sy;
  const side = AGENT_REACH.side * scale;
  const up = AGENT_REACH.up * scale + lift;
  return { x: foot.sx - side, y: foot.sy - up, w: 2 * side, h: up + AGENT_REACH.down * scale + sink };
}

// Whether nothing of an agent can show in the view.
function agentOutside(view: SceneView, agent: AgentItem, scale: number): boolean {
  const r = agentReach(view, agent, scale);
  return outside(view, r.x, r.y, r.w, r.h);
}

/** The clip an agent plays: a place can name its own (a watcher at a whiteboard stands); otherwise the activity picks it. */
const agentClip = ({ pose, activity }: AgentItem) => (!pose.walking && pose.clip) || clipFor(activity, pose.walking);

/**
 * Height of an agent's head in metres, where its name tag goes: `atlas` for a character from the atlases, else the
 * 2D placeholder. What `drawAgent` returns for the agent it draws.
 */
export function agentHeadM(agent: AgentItem, atlas: boolean): number {
  const { pose } = agent;
  // Lowered onto its seat: only the atlas has a seated body; the placeholder block is drawn as it is.
  const sit = atlas && !pose.walking ? (pose.sit ?? 0) : 0;
  return (atlas ? CLIP_HEAD_M[agentClip(agent)] : AGENT_HEIGHT_M) + pose.gz - sit;
}

// The frame of an agent's clip that shows at `now`.
function agentSprite(agent: AgentItem, actors: AssetProvider, spriteDpr: number, now: number | undefined): Sprite {
  const timeMs = now === undefined ? 0 : now + (hashKey(agent.id) % CLIP_PHASE_MS);
  return actors.get("character", agent.pose.facing, spriteDpr, { tint: getAgentColor(agent.name), clip: agentClip(agent), timeMs });
}

/** Draw one agent and return the height of its head in metres, where its name tag goes. */
function drawAgent(
  ctx: CanvasRenderingContext2D,
  view: SceneView,
  agent: AgentItem,
  selected: boolean,
  actors: AssetProvider,
  spriteDpr: number,
  scale: number,
  now: number | undefined,
): number {
  const { pose } = agent;
  const sprite = agentSprite(agent, actors, spriteDpr, now);
  const atlas = sprite.source === "character";
  // The atlas walk cycle carries its own bob; the placeholder block hops instead.
  const bob = !atlas && pose.walking && pose.step === 1 ? 0.04 : 0;
  // The shadow and the ring lie on the floor under the agent, also when the body is sunk into a seat.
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
  const at = gridToScreen(pose.gx, pose.gy, pose.gz + bob, view.camera);
  // Lowered onto its seat: only the atlas has a seated body; the placeholder block is drawn as it is.
  const sit = atlas && !pose.walking ? (pose.sit ?? 0) : 0;
  if (sit) drawSeated(ctx, sprite, at.sx, at.sy, scale, sit);
  else drawSprite(ctx, sprite, at.sx, at.sy, scale);
  return agentHeadM(agent, atlas);
}
