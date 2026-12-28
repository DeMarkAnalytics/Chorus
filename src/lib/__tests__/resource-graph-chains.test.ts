import { describe, expect, it } from "vitest";
import { buildResourceGraphChains } from "../resource-graph-chains";
import { computeVisibleSet } from "../resource-graph-visible-set";
import type { ResourceGraphNode, ResourceGraphResult } from "@/services/resource-graph.service";

const node = (uuid: string, type: ResourceGraphNode["type"], fields: Partial<ResourceGraphNode> = {}): ResourceGraphNode =>
  ({ uuid, title: uuid, type, status: "open", ...fields });

const graph: ResourceGraphResult = {
  nodes: [
    node("north", "idea"), node("south", "idea"),
    node("survey", "proposal", { sourceIdeaUuids: ["missing", "north", "south"] }),
    node("map", "proposal", { sourceIdeaUuids: ["north"] }),
    node("record", "document", { proposalUuid: "survey" }),
    node("measure", "task", { proposalUuid: "survey" }),
    node("sample", "task", { proposalUuid: "survey" }),
    node("publish", "task", { proposalUuid: "survey" }),
    node("draw", "task", { proposalUuid: "map" }),
    node("scout", "task", { ideaUuid: "north" }),
    node("walk", "task", { ideaUuid: "north" }),
    node("cycle-old", "task"), node("cycle-new", "task"),
  ],
  edges: [
    ["draw", "publish"], ["measure", "publish"], ["sample", "publish"],
    ["scout", "walk"], ["cycle-new", "cycle-old"], ["cycle-old", "cycle-new"],
  ].map(([from, to]) => ({ from, to, kind: "depends" })),
};

describe("resource graph chains", () => {
  const chains = buildResourceGraphChains(graph);
  const open = new Set<string>();

  it("keeps same-container prerequisites and excludes other containers from highlight", () => {
    expect(chains.parentById(open).get("publish")).toBe("measure");
    expect(chains.parentById(open).get("walk")).toBe("scout");
    expect(chains.chainOf("publish")).toEqual(new Set(["publish", "sample", "measure", "survey", "north", "south"]));
    expect(chains.chainOf("sample")).toContain("publish");
    expect(chains.chainOf("survey")).not.toContain("map");
  });

  it("breaks a placement cycle at its oldest task while preserving both chain members", () => {
    expect(chains.parentById(open).has("cycle-old")).toBe(false);
    expect(chains.parentById(open).get("cycle-new")).toBe("cycle-old");
    expect(chains.chainOf("cycle-old")).toEqual(new Set(["cycle-old", "cycle-new"]));
  });

  it("opens everything, keeps an alternative source, and applies existing closures to new tasks", () => {
    expect(computeVisibleSet(chains, open, open).visibleNodeUuids.size).toBe(graph.nodes.length);
    const withNewTask = buildResourceGraphChains({
      ...graph,
      nodes: [...graph.nodes, node("hike", "task", { ideaUuid: "north" })],
    });
    const result = computeVisibleSet(withNewTask, new Set(["north"]), open);
    expect(result.parentById.get("survey")).toBe("south");
    expect(result.visibleNodeUuids).not.toContain("hike");
    expect(result.childCountByHub.get("north")).toBe(5);
  });

  it("bridges a hidden proposal to both source ideas and retains visible waiting lines", () => {
    const result = computeVisibleSet(chains, open, open, { proposal: false });
    expect(result.parentById.get("measure")).toBe("north");
    expect(result.edges).toEqual(expect.arrayContaining([
      { from: "north", to: "record", kind: "derive" },
      { from: "south", to: "record", kind: "derive" },
      { from: "draw", to: "publish", kind: "depends" },
      { from: "sample", to: "publish", kind: "depends" },
    ]));
  });
});
