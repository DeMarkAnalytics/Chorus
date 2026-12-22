// Asset provider contract for the iso scene (tech design 0f8e47cd). Sprites are bitmaps whose base centre sits at `anchor`.

import type { Facing8 } from "@/lib/iso/path";

/** The 4 view facings props are baked at (degrees). A layout prop with no facing of its own is drawn at 0. */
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
  source: "placeholder" | "manifest";
}

export interface AssetOptions {
  // Character body colour (CSS hex).
  tint?: string;
  // Text for the `nametag` asset.
  label?: string;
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
