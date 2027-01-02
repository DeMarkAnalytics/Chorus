// @vitest-environment jsdom
// A menu entry that rejects or deletes has one shared red style. No menu sets a red of its own.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../dropdown-menu";

afterEach(cleanup);

const classesOf = (name: string) => screen.getByRole("menuitem", { name }).className.split(" ");

describe("a red menu entry", () => {
  it("has a red word, the usual fill under the pointer and a stronger red there", () => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Edit</DropdownMenuItem>
          <DropdownMenuItem variant="destructive">Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const red = screen.getByRole("menuitem", { name: "Delete" });
    expect(red.getAttribute("data-variant")).toBe("destructive");
    expect(screen.getByRole("menuitem", { name: "Edit" }).getAttribute("data-variant")).toBe("default");
    // Both entries carry the same classes: the red ones only act on the entry with the variant.
    expect(classesOf("Delete")).toEqual(classesOf("Edit"));
    expect(classesOf("Delete")).toEqual(expect.arrayContaining([
      "focus:bg-accent",
      "data-[variant=destructive]:text-destructive",
      "data-[variant=destructive]:focus:text-error-text",
    ]));
    // No red fill: on it the red word was too weak to read.
    expect(classesOf("Delete").filter((name) => name.includes("bg-destructive") || name.endsWith("focus:text-destructive"))).toEqual([]);
  });

  it("is never made red by a class of its own in a menu of the app", () => {
    const root = path.resolve(__dirname, "../../..");
    const files = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".tsx") && !file.includes("__tests__"));
    expect(files.length).toBeGreaterThan(200);
    let entries = 0;
    const own = files.filter((file) => {
      const source = readFileSync(path.join(root, file), "utf8");
      entries += source.match(/<DropdownMenuItem\b/g)?.length ?? 0;
      // Each menu entry with what is in it, so that a red icon in an entry counts too.
      return [...source.matchAll(/<DropdownMenuItem\b[\s\S]*?<\/DropdownMenuItem>/g)].some(([entry]) => /text-(?:destructive|error-text|red-)/.test(entry));
    });
    expect(entries).toBeGreaterThan(20);
    expect(own).toEqual([]);
  });
});
