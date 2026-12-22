export type Rgb = [number, number, number];

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function parseHex(hex: string | undefined, fallback: Rgb): Rgb {
  if (!hex || !HEX.test(hex)) return fallback;
  const h = hex.slice(1);
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
}

export const CHARCOAL: Rgb = [0x3a, 0x3a, 0x3c];

const scale = (v: number, k: number) => Math.max(0, Math.min(255, Math.round(v * k)));

/** `rgb()` string of `c` with each channel scaled by `k` (clamped). */
export function shade(c: Rgb, k: number): string {
  return `rgb(${scale(c[0], k)},${scale(c[1], k)},${scale(c[2], k)})`;
}
