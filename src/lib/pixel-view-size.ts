// The Pixel View window's size: normal (a centred window) or full (the whole browser page).
// Remembered per browser in localStorage, not on the account. A phone-size browser always shows the view full and
// does not change this value.

export const PIXEL_VIEW_SIZES = ["normal", "full"] as const;

export const PIXEL_VIEW_SIZE_KEY = "chorus-pixel-view-size";

/**
 * A browser this small always shows the view full: under 640 px wide or under 500 px tall. The width is in rem so it
 * flips at the same point as Tailwind's `sm` breakpoint, which places the details panel.
 */
export const PIXEL_VIEW_PHONE_QUERY = "(width < 40rem), (height < 500px)";

/**
 * A device with a mouse, a trackpad or a pen among its pointers. The Pixel View shows its zoom buttons only there (and
 * not in a phone-size window): a scene zoomed in by touch alone could not be moved yet.
 */
export const PIXEL_VIEW_FINE_POINTER_QUERY = "(any-pointer: fine)";
