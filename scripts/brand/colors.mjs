// Reads the color list. A value is "#RRGGBB", "#RRGGBBAA", or a pointer such as "{main-deep}" with an optional
// two-digit transparency behind it: "{main-deep}40".
import { readFileSync } from 'node:fs';

const THEMES = ['light', 'dark'];
const HEX = /^#[0-9A-F]{6}([0-9A-F]{2})?$/;
const POINTER = /^\{([a-z0-9-]+)\}([0-9A-F]{2})?$/;

export function resolveColors({ main, roles }) {
  for (const [name, value] of Object.entries(main)) {
    if (!/^#[0-9A-F]{6}$/.test(value)) throw new Error(`colors.json: main color "${name}" must look like #0A1B2C`);
  }
  const resolve = (role, theme, value) => {
    const [, name, alpha = ''] = POINTER.exec(value) ?? [];
    if (name && !Object.hasOwn(main, name)) throw new Error(`colors.json: "${role}" (${theme}) points to "${name}", which is not under "main"`);
    const color = name ? main[name] + alpha : value;
    if (!HEX.test(color ?? '')) throw new Error(`colors.json: "${role}" has no valid ${theme} value`);
    return color;
  };
  return Object.fromEntries(
    Object.entries(roles).map(([role, values]) => [role, Object.fromEntries(THEMES.map((theme) => [theme, resolve(role, theme, values[theme])]))]),
  );
}

export const readColors = (file) => resolveColors(JSON.parse(readFileSync(file, 'utf8')));

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast of two solid colors as WCAG 2.2 defines it, from 1 to 21. */
export function contrast(a, b) {
  if (a.length !== 7 || b.length !== 7) throw new Error(`contrast needs two solid colors, not ${a} and ${b}`);
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}
