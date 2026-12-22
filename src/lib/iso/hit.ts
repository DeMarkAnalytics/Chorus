// Click targeting: every agent under a screen point, topmost first.

import { sortDrawables, type Drawable } from "@/lib/iso/depth";
import { DEFAULT_CAMERA, gridToScreen, type Camera } from "@/lib/iso/projection";

/** Sprite rectangle in screen px at DPR 1 and the default camera scale, relative to the base-centre point. */
export interface SpriteBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface HitDrawable extends Drawable {
  kind: "agent" | (string & {});
  sprite?: SpriteBounds;
}

function inFootprint(sx: number, sy: number, d: HitDrawable, camera: Camera): boolean {
  const hw = (d.w ?? 0) / 2;
  const hd = (d.d ?? 0) / 2;
  if (hw === 0 && hd === 0) return false;
  const z = d.gz ?? 0;
  // The diamond is an axis-aligned box in grid space, so test the point's grid position instead.
  const a = gridToScreen(d.gx - hw, d.gy - hd, z, camera);
  const b = gridToScreen(d.gx + hw, d.gy - hd, z, camera);
  const c = gridToScreen(d.gx - hw, d.gy + hd, z, camera);
  const u = { x: b.sx - a.sx, y: b.sy - a.sy };
  const v = { x: c.sx - a.sx, y: c.sy - a.sy };
  const p = { x: sx - a.sx, y: sy - a.sy };
  const det = u.x * v.y - u.y * v.x;
  const s = (p.x * v.y - p.y * v.x) / det;
  const t = (u.x * p.y - u.y * p.x) / det;
  return s >= 0 && s <= 1 && t >= 0 && t <= 1;
}

function inSprite(sx: number, sy: number, d: HitDrawable, camera: Camera): boolean {
  if (!d.sprite) return false;
  const base = gridToScreen(d.gx, d.gy, d.gz ?? 0, camera);
  const k = camera.pxPerM / DEFAULT_CAMERA.pxPerM;
  return (
    sx >= base.sx + d.sprite.left * k &&
    sx <= base.sx + d.sprite.right * k &&
    sy >= base.sy + d.sprite.top * k &&
    sy <= base.sy + d.sprite.bottom * k
  );
}

/**
 * Every agent whose footprint or sprite bounds contains the screen point, topmost (drawn last) first.
 * Other kinds in `drawables` take part in nothing here; they are accepted so one list serves draw and hit.
 */
export function hitTest<T extends HitDrawable>(
  sx: number,
  sy: number,
  drawables: readonly T[],
  camera: Camera = DEFAULT_CAMERA,
): T[] {
  const agents = drawables.filter((d) => d.kind === "agent" && (inSprite(sx, sy, d, camera) || inFootprint(sx, sy, d, camera)));
  return sortDrawables(agents).reverse();
}
