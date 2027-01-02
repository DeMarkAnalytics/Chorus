import type { CSSProperties } from "react";
import { ICON_COLORS, type IconColors } from "@/lib/icon-colors";

// The icon of a project or a workspace: its letters on a tile, in one of the eight
// pairs `icon-1` to `icon-8`. The name decides the pair, so an icon has the same
// color in every place. The pairs stand in the order of the colors that the icons
// had before the roles (coral, amber, purple, blue, green, teal, pink, peach), so
// each project keeps a similar color.
export type ProjectIconColor = IconColors;

export function getProjectInitials(name: string): string {
  const words = name.trim().split(/\s+/);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

export function getProjectIconColor(name: string): ProjectIconColor {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return ICON_COLORS[Math.abs(hash) % ICON_COLORS.length];
}

// An inline style that gives the pair to the `.project-icon` rule in globals.css.
// The values are the color roles themselves, so they follow the theme.
export function projectIconStyle(c: ProjectIconColor): CSSProperties {
  return {
    ["--icon-bg" as string]: c.variables.surface,
    ["--icon-text" as string]: c.variables.text,
  };
}
