import { hashString } from "@/lib/agent-color";

/** One of the eight color pairs for letters on a tile: people, agents, projects and workspaces. */
export interface IconColors {
  surface: string;
  text: string;
  /** For the outline of what an agent works on. */
  outline: string;
  /** For SVG and canvas. */
  variables: { surface: string; text: string };
}

// Tailwind only finds whole class names, so none of them is put together from parts.
const CLASSES = [
  ["bg-icon-1-surface", "text-icon-1-text", "outline-icon-1-text"],
  ["bg-icon-2-surface", "text-icon-2-text", "outline-icon-2-text"],
  ["bg-icon-3-surface", "text-icon-3-text", "outline-icon-3-text"],
  ["bg-icon-4-surface", "text-icon-4-text", "outline-icon-4-text"],
  ["bg-icon-5-surface", "text-icon-5-text", "outline-icon-5-text"],
  ["bg-icon-6-surface", "text-icon-6-text", "outline-icon-6-text"],
  ["bg-icon-7-surface", "text-icon-7-text", "outline-icon-7-text"],
  ["bg-icon-8-surface", "text-icon-8-text", "outline-icon-8-text"],
];

/** The pairs `icon-1` to `icon-8`, in this order. */
export const ICON_COLORS: readonly IconColors[] = CLASSES.map(([surface, text, outline], index) => ({
  surface, text, outline,
  variables: { surface: `var(--icon-${index + 1}-surface)`, text: `var(--icon-${index + 1}-text)` },
}));

/** The pair of a person or an agent. The same name has the same pair in every place. */
export function nameIconColors(name: string): IconColors {
  return ICON_COLORS[hashString(name) % ICON_COLORS.length];
}
