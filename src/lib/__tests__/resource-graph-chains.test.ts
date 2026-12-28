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

describe("show only this chain", () => {
  const project: ResourceGraphResult = {
    nodes: [
      node("ridge", "idea"),
      ...graph.nodes.map((item) => item.uuid === "north" || item.uuid === "south"
        ? { ...item, parentIdeaUuid: "ridge" }
        : item),
      node("archive", "task", { proposalUuid: "survey" }),
    ],
    edges: [...graph.edges, { from: "publish", to: "archive", kind: "depends" }],
  };
  const fullChains = buildResourceGraphChains(project);
  const open = new Set<string>();
  const scopedChains = (id: string) => buildResourceGraphChains(project, fullChains.chainOf(id));
  const ridgeNorth = { from: "ridge", to: "north", kind: "lineage" };
  const ridgeSouth = { from: "ridge", to: "south", kind: "lineage" };
  const northSurvey = { from: "north", to: "survey", kind: "derive" };
  const southSurvey = { from: "south", to: "survey", kind: "derive" };
  const surveyRecord = { from: "survey", to: "record", kind: "derive" };
  const surveyTasks = [
    { from: "survey", to: "measure", kind: "derive" },
    { from: "survey", to: "sample", kind: "derive" },
    { from: "measure", to: "publish", kind: "depends" },
    { from: "publish", to: "archive", kind: "depends" },
    { from: "sample", to: "publish", kind: "depends" },
  ];

  it.each([
    {
      selection: "south",
      ids: ["ridge", "south", "survey", "record", "measure", "sample", "publish", "archive"],
      parents: {
        south: "ridge", survey: "south", record: "survey", measure: "survey",
        sample: "survey", publish: "measure", archive: "publish",
      },
      edges: [ridgeSouth, southSurvey, surveyRecord, ...surveyTasks],
    },
    {
      selection: "survey",
      ids: ["ridge", "north", "south", "survey", "record", "measure", "sample", "publish", "archive"],
      parents: {
        north: "ridge", south: "ridge", survey: "north", record: "survey",
        measure: "survey", sample: "survey", publish: "measure", archive: "publish",
      },
      edges: [ridgeNorth, ridgeSouth, northSurvey, southSurvey, surveyRecord, ...surveyTasks],
    },
    {
      selection: "record",
      ids: ["ridge", "north", "south", "survey", "record"],
      parents: { north: "ridge", south: "ridge", survey: "north", record: "survey" },
      edges: [ridgeNorth, ridgeSouth, northSurvey, southSurvey, surveyRecord],
    },
    {
      selection: "publish",
      ids: ["ridge", "north", "south", "survey", "measure", "sample", "publish", "archive"],
      parents: {
        north: "ridge", south: "ridge", survey: "north", measure: "survey",
        sample: "survey", publish: "measure", archive: "publish",
      },
      edges: [ridgeNorth, ridgeSouth, northSurvey, southSurvey, ...surveyTasks],
    },
  ])("keeps exactly the members, parents, and edges for $selection", ({ selection, ids, parents, edges }) => {
    const result = computeVisibleSet(scopedChains(selection), open, open);
    expect(result.visibleNodeUuids).toEqual(new Set(ids));
    expect(Object.fromEntries(result.parentById)).toEqual(parents);
    expect(new Set(result.edges)).toEqual(new Set(edges));
  });

  it("places the proposal under the selected open source when the first source is its ancestor", () => {
    const related = {
      ...project,
      nodes: project.nodes.map((item) => item.uuid === "south"
        ? { ...item, parentIdeaUuid: "north" }
        : item),
    };
    const members = buildResourceGraphChains(related).chainOf("south");
    const scoped = buildResourceGraphChains(related, members, "south");
    const expanded = computeVisibleSet(scoped, open, open);

    expect(expanded.parentById.get("survey")).toBe("south");
    expect(expanded.edges).toEqual(expect.arrayContaining([northSurvey, southSurvey]));
    const collapsed = computeVisibleSet(scoped, new Set(["south"]), open);
    expect(collapsed.parentById.get("survey")).toBe("north");
  });

  it("can close the second source and its proposal even when the first source is open outside the chain", () => {
    const secondSource = scopedChains("south");
    const ideaClosed = computeVisibleSet(secondSource, new Set(["south"]), open);
    expect(ideaClosed.visibleNodeUuids).toEqual(new Set(["ridge", "south"]));
    expect(ideaClosed.edges).toEqual([ridgeSouth]);
    expect(ideaClosed.childCountByHub.get("south")).toBe(1);

    const proposalClosed = computeVisibleSet(secondSource, open, new Set(["survey"]));
    expect(proposalClosed.visibleNodeUuids).toEqual(new Set(["ridge", "south", "survey"]));
    expect(proposalClosed.edges).toEqual([ridgeSouth, southSurvey]);
    expect(proposalClosed.childCountByHub.get("survey")).toBe(5);
  });

  it("bridges a switched-off proposal only to the ideas in the chain", () => {
    const result = computeVisibleSet(scopedChains("south"), open, open, { proposal: false });
    expect(result.parentById.get("record")).toBe("south");
    expect(result.edges.filter(({ to }) => to === "record")).toEqual([
      { from: "south", to: "record", kind: "derive" },
    ]);
  });
});
