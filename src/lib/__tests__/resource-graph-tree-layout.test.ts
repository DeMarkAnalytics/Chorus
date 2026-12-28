import { describe, expect, it } from "vitest";
import { computeTreeLayout, type TreeLayoutNode } from "../resource-graph-tree-layout";

const node = (id: string, type: TreeLayoutNode["type"], parentId?: string): TreeLayoutNode =>
  ({ id, type, title: id, parentId });

describe("computeTreeLayout", () => {
  const nodes = [
    node("idea-north", "idea"), node("idea-south", "idea"),
    node("survey", "proposal", "idea-north"),
    node("brief", "document", "survey"),
    node("measure", "task", "survey"),
    node("record", "task", "measure"),
    ...Array.from({ length: 16 }, (_, index) => node(`loose-${index}`, "task")),
  ];

  it("lays out the resolved parents with a horizontal depth and spatial search order", () => {
    const { positions, outline, treeParentById } = computeTreeLayout(nodes);
    expect(treeParentById.get("record")).toBe("measure");
    expect(positions.get("record")?.depth).toBe(3);
    expect(positions.get("record")!.x).toBeGreaterThan(positions.get("measure")!.x);
    expect(outline.slice(0, 6).map(({ id }) => id)).toEqual([
      "idea-north", "survey", "brief", "measure", "record", "idea-south",
    ]);
  });

  it("places single roots below the trees in a grid without overlapping cards", () => {
    const { positions } = computeTreeLayout(nodes);
    const singles = [...positions.values()].filter(({ id }) => id.startsWith("loose"));
    expect(new Set(singles.map(({ x }) => x)).size).toBeGreaterThan(1);
    expect(new Set(singles.map(({ y }) => y)).size).toBeGreaterThan(1);
    expect(Math.min(...singles.map(({ y }) => y))).toBeGreaterThan(positions.get("idea-south")!.y);
    const all = [...positions.values()];
    for (const [index, a] of all.entries()) {
      for (const b of all.slice(index + 1)) {
        expect(Math.abs(a.x - b.x) >= 200 || Math.abs(a.y - b.y) >= 46).toBe(true);
      }
    }
  });

  it("keeps positions and search order stable across repeated and reordered inputs", () => {
    const first = computeTreeLayout(nodes);
    expect(computeTreeLayout(nodes)).toEqual(first);
    expect(computeTreeLayout([...nodes].reverse())).toEqual(first);
  });

  it("keeps a node with a missing parent in the layout", () => {
    expect(computeTreeLayout([node("loose", "task", "deleted")]).positions.get("loose")?.depth).toBe(0);
  });
});
