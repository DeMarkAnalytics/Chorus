import { describe, expect, it } from "vitest";
import { kindTag } from "@/lib/kind-tag";

describe("the tag of a kind of item", () => {
  it.each(["idea", "proposal", "task", "document"])("shows %s in the color of its kind, on a card with an outline", (kind) => {
    const classes = kindTag(kind).split(" ");
    expect(classes).toEqual(expect.arrayContaining(["rounded-sm", "border", "border-border", "bg-card", `text-kind-${kind}`]));
    // The kind color is too weak on the gray of a type tag.
    expect(classes).not.toContain("bg-secondary");
  });

  it.each(["project", "project_group", "constructor", "", null, undefined])("gives %s no kind color", (kind) => {
    const classes = kindTag(kind).split(" ");
    expect(classes).toContain("text-muted-foreground");
    expect(classes.filter((name) => name.startsWith("text-kind-"))).toEqual([]);
  });
});
