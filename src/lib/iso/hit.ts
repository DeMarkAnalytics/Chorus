// Click targeting: every agent under a screen point, topmost first.

import { halfExtent, sortDrawables, type Drawable } from "@/lib/iso/depth";
import { DEFAULT_CAMERA, gridToScreen, screenToGrid, type Camera } from "@/lib/iso/projection";

/** Sprite rectangle in screen px at DPR 1 and the default camera scale, relative to the base-centre point. */
export interface SpriteBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** An axis-aligned screen rectangle in CSS px, already placed for the camera being hit-tested. */
export interface ScreenRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HitDrawable extends Drawable {
  kind: "agent" | (string & {});
  sprite?: SpriteBounds;
  // Metres the sprite is drawn above its base point (below zero: sunk into a seat). Apart from `gz`, which also
  // decides the draw order.
  lift?: number;
  // Metres the top of the sprite is lowered while its base stays: a body lowered onto its seat.
  sit?: number;
  // The agent's name tag as drawn: a click on it selects the agent, as labels did in the flat scene.
  tag?: ScreenRect;
}

// Edges included.
const inRect = (sx: number, sy: number, r: ScreenRect | null | undefined): boolean => !!r && sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h;

const inTag = (sx: number, sy: number, d: HitDrawable): boolean => inRect(sx, sy, d.tag);

function inFootprint(sx: number, sy: number, d: HitDrawable, camera: Camera): boolean {
  const { hw, hd } = halfExtent(d);
  if (hw === 0 && hd === 0) return false;
  const g = screenToGrid(sx, sy, d.gz ?? 0, camera);
  return Math.abs(g.gx - d.gx) <= hw && Math.abs(g.gy - d.gy) <= hd;
}

/** The rectangle an agent's sprite bounds cover on screen at `camera`, or null for a drawable without them. */
export function spriteRect(d: HitDrawable, camera: Camera): ScreenRect | null {
  if (!d.sprite) return null;
  const z = (d.gz ?? 0) + (d.lift ?? 0);
  const base = gridToScreen(d.gx, d.gy, z, camera);
  const k = camera.pxPerM / DEFAULT_CAMERA.pxPerM;
  const drop = d.sit ? base.sy - gridToScreen(d.gx, d.gy, z + d.sit, camera).sy : 0;
  const x = base.sx + d.sprite.left * k;
  const y = base.sy + d.sprite.top * k + drop;
  return { x, y, w: base.sx + d.sprite.right * k - x, h: base.sy + d.sprite.bottom * k - y };
}

const inSprite = (sx: number, sy: number, d: HitDrawable, camera: Camera): boolean => inRect(sx, sy, spriteRect(d, camera));

/**
 * Every agent whose footprint, sprite bounds or name tag contains the screen point, topmost (drawn last) first.
 * Name tags draw above every body, so agents hit through their tag come first, each group in reverse depth order.
 * Other kinds in `drawables` take part in nothing here; they are accepted so one list serves draw and hit.
 */
export function hitTest<T extends HitDrawable>(
  sx: number,
  sy: number,
  drawables: readonly T[],
  camera: Camera = DEFAULT_CAMERA,
): T[] {
  const byTag: T[] = [];
  const byBody: T[] = [];
  for (const d of drawables) {
    if (d.kind !== "agent") continue;
    if (inTag(sx, sy, d)) byTag.push(d);
    else if (inSprite(sx, sy, d, camera) || inFootprint(sx, sy, d, camera)) byBody.push(d);
  }
  return [...sortDrawables(byTag).reverse(), ...sortDrawables(byBody).reverse()];
}
