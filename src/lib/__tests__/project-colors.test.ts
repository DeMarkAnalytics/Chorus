import { describe, it, expect } from "vitest";
import { ICON_COLORS } from "../icon-colors";
import { getProjectInitials, getProjectIconColor, projectIconStyle } from "../project-colors";

describe("getProjectInitials", () => {
  it("returns first letters of two words", () => {
    expect(getProjectInitials("Chorus App")).toBe("CA");
  });

  it("returns first two chars for single word", () => {
    expect(getProjectInitials("Chorus")).toBe("CH");
  });

  it("handles extra whitespace", () => {
    expect(getProjectInitials("  Hello   World  ")).toBe("HW");
  });
});

describe("getProjectIconColor", () => {
  it("returns one of the eight icon pairs", () => {
    for (const name of ["Test Project", "Alpha", "Beta", "", "项目"]) expect(ICON_COLORS).toContain(getProjectIconColor(name));
  });

  it("returns consistent color for same name", () => {
    const a = getProjectIconColor("My Project");
    const b = getProjectIconColor("My Project");
    expect(a).toBe(b);
  });

  it("returns different colors for different names", () => {
    expect(getProjectIconColor("Alpha")).not.toBe(getProjectIconColor("Beta"));
  });

  // The pairs stand in the order of the colors from before the roles, so a project keeps a similar color.
  // The numbers are the places that these names had in the old list, read from the old code:
  // 0 coral, 1 amber, 2 purple, 3 blue, 4 green, 5 teal, 6 pink, 7 peach.
  it.each([
    ["Beta", 0],
    ["Data platform", 1],
    ["Docs", 3],
    ["Website relaunch", 5],
    ["Alpha", 6],
  ])("gives %s the pair at its old place", (name, place) => {
    expect(getProjectIconColor(name)).toBe(ICON_COLORS[place]);
  });

  it("uses every pair", () => {
    const used = new Set(Array.from({ length: 200 }, (_, i) => getProjectIconColor(`Project ${i}`)));
    expect(used.size).toBe(ICON_COLORS.length);
  });
});

describe("projectIconStyle", () => {
  it("passes the two color roles of the pair on, which follow the theme", () => {
    expect(projectIconStyle(ICON_COLORS[2])).toEqual({ "--icon-bg": "var(--icon-3-surface)", "--icon-text": "var(--icon-3-text)" });
  });

  it("has no typed-in color for any pair", () => {
    for (const pair of ICON_COLORS) {
      for (const value of Object.values(projectIconStyle(pair))) expect(value).toMatch(/^var\(--icon-[1-8]-(?:surface|text)\)$/);
    }
  });
});
