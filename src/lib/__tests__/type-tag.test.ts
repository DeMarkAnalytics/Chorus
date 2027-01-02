import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TYPE_TAG } from "@/lib/type-tag";

const CSS = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

/** The value that the first rule of `globals.css` gives a setting, such as `0.5rem` for `--radius`. */
function setting(name: string): string {
  const all = [...CSS.matchAll(new RegExp(`^\\s*${name}:\\s*([^;]+);`, "gm"))].map((m) => m[1].trim());
  // A line such as `--radius: var(--radius);` only passes the setting on to the CSS library.
  const own = all.filter((value) => value !== `var(${name})`);
  expect(own, `${name} in globals.css`).toHaveLength(1);
  return own[0];
}

/** Pixels of a length of the theme: `0.5rem`, `4px`, `var(--radius)` or `calc(var(--radius) - 4px)`. */
function pixels(value: string): number {
  const rem = /^([\d.]+)rem$/.exec(value);
  if (rem) return Number(rem[1]) * 16;
  const px = /^([\d.]+)px$/.exec(value);
  if (px) return Number(px[1]);
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  if (ref) return pixels(setting(ref[1]));
  const calc = /^calc\((.+) ([+-]) (.+)\)$/.exec(value);
  if (calc) return pixels(calc[1]) + (calc[2] === "+" ? 1 : -1) * pixels(calc[3]);
  throw new Error(`cannot read the length "${value}"`);
}

/** The corner radius that a `rounded…` class has in this project's theme. */
function radiusOf(cls: string): number {
  return pixels(setting(cls === "rounded" ? "--radius" : `--radius-${cls.slice("rounded-".length)}`));
}

describe("the tag of a type", () => {
  it("has exactly one corner class", () => {
    expect(TYPE_TAG.split(" ").filter((cls) => cls.startsWith("rounded"))).toHaveLength(1);
  });

  it("has a corner radius of 4 px in this project's theme, not the 8 px of the bare class", () => {
    const corner = TYPE_TAG.split(" ").find((cls) => cls.startsWith("rounded"))!;
    expect(radiusOf(corner)).toBe(4);
    // The trap this test is for: the theme sets `--radius`, so `rounded` is 8 px here.
    expect(radiusOf("rounded")).toBe(8);
  });

  it("is gray and has no outline and no color of its own", () => {
    const classes = TYPE_TAG.split(" ");
    expect(classes).toContain("bg-secondary");
    expect(classes).toContain("text-muted-foreground");
    expect(classes.filter((cls) => cls.startsWith("border"))).toEqual([]);
  });
});
