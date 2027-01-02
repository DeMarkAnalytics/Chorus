// A canvas cannot read a CSS variable, so its painter asks here for the value of
// a color role. The answer follows the theme: it is read from <html> again after
// the `dark` class has changed, which is also when a painter repaints.

const values = new Map<string, string>();
let valuesAreDark: boolean | null = null;

/**
 * The value of a color role in the current theme, for example `roleColor("kind-task")`.
 * Takes the name of the role or its `var(--…)` form. Returns "" where there is no
 * page (on the server) and for a role that does not exist.
 */
export function roleColor(role: string): string {
  if (typeof document === "undefined") return "";
  const root = document.documentElement;
  const dark = root.classList.contains("dark");
  if (dark !== valuesAreDark) {
    values.clear();
    valuesAreDark = dark;
  }
  const name = role.startsWith("var(") ? role.slice(4, -1).trim() : `--${role}`;
  const known = values.get(name);
  if (known) return known;
  const value = getComputedStyle(root).getPropertyValue(name).trim();
  // An empty answer is not kept: the style sheet may not be there yet.
  if (value) values.set(name, value);
  return value;
}

/** The role behind a class name of a color: `bg-status-open-surface` gives `status-open-surface`. */
export function roleOfClass(className: string): string {
  return className.replace(/^(?:bg|text|border|outline)-/, "");
}

/**
 * A hex color at the given strength, from 0 to 1. A build can shorten `#AABBCC`
 * to `#abc`, so both forms are taken. Any other form comes back as it is.
 */
export function withAlpha(color: string, alpha: number): string {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  const full = short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : color;
  if (!/^#[0-9a-f]{6}$/i.test(full)) return color;
  const strength = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
    .toString(16)
    .padStart(2, "0");
  return `${full}${strength}`;
}
