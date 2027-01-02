// @vitest-environment jsdom
// A menu entry that rejects or deletes has one shared red style. No menu sets a red of its own.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../dropdown-menu";

afterEach(cleanup);

const classesOf = (name: string) => screen.getByRole("menuitem", { name }).className.split(" ");

const RED = /text-(?:destructive|error-text|red-)/;
// The names of the text constants of a file that hold a red class, as `const RED_ENTRY = "text-destructive"`.
const redConstants = (source: string) =>
  [...source.matchAll(/\bconst\s+(\w+)(?:\s*:\s*string)?\s*=\s*(["'`])([^"'`]*)\2/g)]
    .filter(([, , , text]) => RED.test(text))
    .map(([, name]) => name);
// The menu entries of a file that are red by a class of their own: one written in the entry (a red icon in
// it counts too), or one that comes from such a constant. A class from a function or from a field of an
// object is not followed.
const ownRedEntries = (source: string, constants: Set<string>) =>
  [...source.matchAll(/<DropdownMenuItem\b[\s\S]*?<\/DropdownMenuItem>/g)]
    .map(([entry]) => entry)
    .filter((entry) => RED.test(entry) || (entry.match(/\b[A-Za-z_]\w*\b/g) ?? []).some((word) => constants.has(word)));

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
    const sources = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => /\.tsx?$/.test(file) && !file.includes("__tests__"))
      .map((file) => ({ file, source: readFileSync(path.join(root, file), "utf8") }));
    const files = sources.filter(({ file }) => file.endsWith(".tsx"));
    expect(files.length).toBeGreaterThan(200);
    // A constant can be imported, so the names of all files count.
    const constants = new Set(sources.flatMap(({ source }) => redConstants(source)));
    const entries = files.reduce((sum, { source }) => sum + (source.match(/<DropdownMenuItem\b/g)?.length ?? 0), 0);
    expect(entries).toBeGreaterThan(20);
    expect(files.filter(({ source }) => ownRedEntries(source, constants).length > 0).map(({ file }) => file)).toEqual([]);
  });

  it("finds a red class in the entry, in an icon of the entry and in a text constant", () => {
    const inline = '<DropdownMenuItem className="text-destructive">Reject</DropdownMenuItem>';
    const icon = '<DropdownMenuItem><Trash2 className="text-red-600" />Delete</DropdownMenuItem>';
    const constant = 'const RED_ENTRY = "text-destructive focus:text-destructive";\n<DropdownMenuItem className={RED_ENTRY}>Reject</DropdownMenuItem>';
    const shared = '<DropdownMenuItem variant="destructive" onClick={remove}><Trash2 />Delete</DropdownMenuItem>';

    expect(redConstants(constant)).toEqual(["RED_ENTRY"]);
    expect(ownRedEntries(inline, new Set())).toHaveLength(1);
    expect(ownRedEntries(icon, new Set())).toHaveLength(1);
    expect(ownRedEntries(constant, new Set(redConstants(constant)))).toHaveLength(1);
    expect(ownRedEntries(shared, new Set(["RED_ENTRY"]))).toEqual([]);
  });
});
