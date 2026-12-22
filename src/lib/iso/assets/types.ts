// Asset provider contract for the iso scene (tech design 0f8e47cd). Sprites are bitmaps whose base centre sits at `anchor`.

import type { Facing8 } from "@/lib/iso/path";

/**
 * The 4 view facings props are baked at (degrees). A layout prop with no facing of its own is drawn at 0.
 * A prop's front points along +gy at 0 and turns towards +gx at 90, -gy at 180 and -gx at 270. The baked sprites and
 * the placeholder drawings both follow this.
 */
export type PropFacing = 0 | 90 | 180 | 270;
export type Facing = PropFacing | Facing8;

export interface Sprite {
  image: CanvasImageSource;
  // Bitmap size and base-centre anchor in device pixels at `dpr`.
  w: number;
  h: number;
  anchor: { x: number; y: number };
  // The DPR the bitmap was made for; it can differ from the requested one when a manifest has no exact match.
  dpr: number;
  source: "placeholder" | "manifest" | "character";
  // Part of `image` to draw, in device pixels; absent means the whole image (then `w` x `h`).
  src?: { x: number; y: number };
  // Draw mirrored about the anchor (the SW, W and NW character headings).
  flip?: boolean;
}

export interface AssetOptions {
  // Character body colour (CSS hex).
  tint?: string;
  // Text for the `nametag` asset.
  label?: string;
  // Character clip to play, and how far into it (ms); providers without clips ignore both.
  clip?: string;
  timeMs?: number;
}

export interface AssetProvider {
  get(id: string, facing: Facing, dpr: number, opts?: AssetOptions): Sprite;
}

export type CanvasFactory = (w: number, h: number) => HTMLCanvasElement | OffscreenCanvas;

/** CSS-pixel rectangle that puts the sprite's anchor on (sx, sy), with `scale` applied to the scene. */
export function spriteDrawRect(sprite: Sprite, sx: number, sy: number, scale = 1) {
  const k = scale / sprite.dpr;
  return { x: sx - sprite.anchor.x * k, y: sy - sprite.anchor.y * k, w: sprite.w * k, h: sprite.h * k };
}
