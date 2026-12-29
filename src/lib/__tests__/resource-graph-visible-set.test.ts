import { describe, expect, it } from "vitest";
import { buildResourceGraphChains } from "../resource-graph-chains";
import { computeVisibleSet } from "../resource-graph-visible-set";
import type { ResourceGraphNode, ResourceGraphNodeType } from "@/services/resource-graph.service";

const node = (uuid: string, type: ResourceGraphNodeType, fields: Partial<ResourceGraphNode> = {}): ResourceGraphNode =>
  ({ uuid, type, title: uuid, status: "open", ...fields });
const chains = buildResourceGraphChains({
  nodes: [
    node("idea", "idea"), node("child", "idea", { parentIdeaUuid: "idea" }),
    node("proposal", "proposal", { sourceIdeaUuids: ["idea"] }),
    node("doc", "document", { proposalUuid: "proposal" }),
    node("task", "task", { proposalUuid: "proposal" }),
    node("linked", "task", { ideaUuid: "child" }),
    node("orphan", "document", { proposalUuid: "deleted" }),
  ],
  edges: [],
});
const open = new Set<string>();

describe("computeVisibleSet", () => {
  it.each([
    ["idea", [["task", "proposal"], ["doc", "proposal"]]],
    ["proposal", [["task", "idea"], ["doc", "idea"], ["linked", "child"]]],
    ["task", [["doc", "proposal"], ["proposal", "idea"]]],
    ["document", [["task", "proposal"], ["proposal", "idea"]]],
  ] as const)("skips the hidden %s type without stranding visible children", (type, expectedParents) => {
    const result = computeVisibleSet(chains, open, open, { [type]: false });
    expect(chains.nodes.filter(({ type: kind }) => kind === type)
      .some(({ uuid }) => result.visibleNodeUuids.has(uuid))).toBe(false);
    for (const [child, parent] of expectedParents) expect(result.parentById.get(child)).toBe(parent);
    expect(result.childCountByHub.get("proposal")).toBe(2);
  });

  it("shows the remaining types with ideas and proposals off together", () => {
    const result = computeVisibleSet(chains, open, open, { idea: false, proposal: false });
    expect(result.visibleNodeUuids).toEqual(new Set(["doc", "task", "linked", "orphan"]));
    expect(result.parentById.size).toBe(0);
  });

  it("closes proposals and their resources without closing child ideas", () => {
    const result = computeVisibleSet(chains, new Set(["idea"]), open);
    expect(result.visibleNodeUuids).toEqual(new Set(["idea", "child", "linked", "orphan"]));
    expect(result.edges).toContainEqual({ from: "child", to: "linked", kind: "derive" });
  });

  it("closes resources of a proposal independently of its source", () => {
    const result = computeVisibleSet(chains, open, new Set(["proposal"]));
    expect(result.visibleNodeUuids).toEqual(new Set(["idea", "child", "proposal", "linked", "orphan"]));
  });
});
