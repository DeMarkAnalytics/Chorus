// Writes the colors of colors.json into the parts of the app's style sheet that carry a mark.
const PARTS = {
  light: (role, { light }) => `--${role}: ${light};`,
  dark: (role, { dark }) => `--${role}: ${dark};`,
  classes: (role) => `--color-${role}: var(--${role});`,
};

/** Returns the style sheet with the values of today's color list. */
export function withColors(css, colors) {
  return Object.entries(PARTS).reduce((text, [part, line]) => {
    const pattern = new RegExp(`^([ \\t]*)(/\\* brand:build ${part}:[^\\n]*\\*/)\\n[\\s\\S]*?^[ \\t]*(/\\* brand:build end \\*/)$`, 'gm');
    if ([...text.matchAll(pattern)].length !== 1) throw new Error(`the style sheet needs the mark "brand:build ${part}:" and its end exactly once`);
    return text.replace(pattern, (_, space, start, end) => [start, ...Object.entries(colors).map(([role, values]) => line(role, values)), end].map((l) => space + l).join('\n'));
  }, css);
}
