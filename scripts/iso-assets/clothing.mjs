// The clothing classifier, shared by optimize-character.mjs (--lift-grey) and the character mask pass
// (render-characters-page.mjs runs it in the browser, so this module has no imports).
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Weight of a base-colour texel (sRGB bytes) in the clothing cluster: 1 for a neutral mid-to-light grey,
// 0 for saturated (skin) or dark (hair, shoes) texels, with a soft ramp between.
export const greyWeight = (r, g, b) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx ? (mx - mn) / mx : 0, lum = (r + g + b) / 3;
  return smoothstep(55, 85, lum) * (1 - smoothstep(0.1, 0.2, sat));
};
