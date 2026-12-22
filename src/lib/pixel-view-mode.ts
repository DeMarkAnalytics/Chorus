// Which Pixel View renderer to show: the isometric canvas scene or the flat 2D (DOM) view.

/** Why the view fell back to flat on its own. Per page session; it never writes the user's setting. */
export type PixelFallbackReason = "canvas" | "sprites" | "render";

export type PixelViewMode = "iso" | "flat";

/** Flat when the user asked for it or anything forced a fallback; isometric otherwise. */
export function selectPixelViewMode(userFlat2d: boolean, fallbackReason: PixelFallbackReason | null): PixelViewMode {
  return userFlat2d || fallbackReason !== null ? "flat" : "iso";
}
