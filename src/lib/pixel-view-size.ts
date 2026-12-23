// The Pixel View window's size: normal (a centred window) or full (the whole browser page).
// Remembered per browser in localStorage, not on the account. A phone-size browser always shows the view full and
// neither reads nor writes this value.

export type PixelViewSize = "normal" | "full";

export const PIXEL_VIEW_SIZE_KEY = "chorus-pixel-view-size";

/**
 * A browser this small always shows the view full: under 640 px wide or under 500 px tall. The width is in rem so it
 * flips at the same point as Tailwind's `sm` breakpoint, which places the details panel.
 */
export const PIXEL_VIEW_PHONE_QUERY = "(width < 40rem), (height < 500px)";

/** The remembered size. Normal on the server, and when the value is missing, unknown or cannot be read. */
export function readPixelViewSize(): PixelViewSize {
  if (typeof window === "undefined") return "normal";
  try {
    return window.localStorage.getItem(PIXEL_VIEW_SIZE_KEY) === "full" ? "full" : "normal";
  } catch {
    return "normal";
  }
}

/** Remembers the size. Best effort: when the browser blocks storage the choice lasts for this page only. */
export function writePixelViewSize(size: PixelViewSize): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, size);
  } catch {
    // Storage is blocked or full; the caller keeps the size in memory.
  }
}
