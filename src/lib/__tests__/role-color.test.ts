// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { roleColor, roleOfClass, withAlpha } from "../role-color";

const root = document.documentElement;

afterEach(() => {
  root.classList.remove("dark");
  root.removeAttribute("style");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("roleColor", () => {
  it("reads the value of a role from <html>", () => {
    root.style.setProperty("--kind-task", " #5E7000 ");
    expect(roleColor("kind-task")).toBe("#5E7000");
  });

  it("takes the var() form of a role", () => {
    root.style.setProperty("--icon-3-text", "#123456");
    expect(roleColor("var(--icon-3-text)")).toBe("#123456");
  });

  it("reads a role once per theme and again after the theme has changed", () => {
    root.style.setProperty("--card", "#FFFFFF");
    const read = vi.spyOn(window, "getComputedStyle");
    expect(roleColor("card")).toBe("#FFFFFF");
    expect(roleColor("card")).toBe("#FFFFFF");
    expect(read).toHaveBeenCalledTimes(1);

    root.classList.add("dark");
    root.style.setProperty("--card", "#172422");
    expect(roleColor("card")).toBe("#172422");
    expect(read).toHaveBeenCalledTimes(2);

    root.classList.remove("dark");
    root.style.setProperty("--card", "#FFFFFF");
    expect(roleColor("card")).toBe("#FFFFFF");
  });

  it("does not keep an empty answer", () => {
    expect(roleColor("not-there-yet")).toBe("");
    root.style.setProperty("--not-there-yet", "#ABCDEF");
    expect(roleColor("not-there-yet")).toBe("#ABCDEF");
  });

  it("returns an empty string where there is no page", () => {
    vi.stubGlobal("document", undefined);
    expect(roleColor("card")).toBe("");
  });
});

describe("roleOfClass", () => {
  it("gives the role behind a class name", () => {
    expect(roleOfClass("bg-status-open-surface")).toBe("status-open-surface");
    expect(roleOfClass("text-muted-foreground")).toBe("muted-foreground");
    expect(roleOfClass("border-border")).toBe("border");
    expect(roleOfClass("outline-icon-2-text")).toBe("icon-2-text");
  });
});

describe("withAlpha", () => {
  it("adds the strength to a color with six hex digits", () => {
    expect(withAlpha("#5E7000", 0.35)).toBe("#5E700059");
    expect(withAlpha("#5e7000", 1)).toBe("#5e7000ff");
    expect(withAlpha("#5E7000", 0)).toBe("#5E700000");
  });

  it("keeps the strength between 0 and 1", () => {
    expect(withAlpha("#5E7000", 2)).toBe("#5E7000ff");
    expect(withAlpha("#5E7000", -1)).toBe("#5E700000");
  });

  it("takes the short form that a build can write", () => {
    expect(withAlpha("#fff", 0.5)).toBe("#ffffff80");
    expect(withAlpha("#5A0", 1)).toBe("#55AA00ff");
  });

  it("returns any other form as it is", () => {
    expect(withAlpha("", 0.5)).toBe("");
    expect(withAlpha("#FFFF", 0.5)).toBe("#FFFF");
    expect(withAlpha("rgb(1 2 3)", 0.5)).toBe("rgb(1 2 3)");
  });
});
