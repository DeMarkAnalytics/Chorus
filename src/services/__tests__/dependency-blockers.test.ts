import { describe, expect, it, vi } from "vitest";
import { HIDDEN_TASK_LINK } from "@/lib/task-links";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { blockerState, tasksToClearFirst, type DependencyGraph, type GraphLink } from "../dependency-blockers.service";

/** A graph from the unfinished dependencies of each task. Every task is `open` unless `statuses` says otherwise. */
function graphOf(dependencies: Record<string, GraphLink[]>, statuses: Record<string, string> = {}): DependencyGraph {
  const names = [...Object.keys(dependencies), ...Object.values(dependencies).flat(), ...Object.keys(statuses)]
    .filter((link): link is string => typeof link === "string");
  return {
    statuses: new Map(names.map((name) => [name, statuses[name] ?? "open"])),
    dependencies: new Map(Object.entries(dependencies)),
  };
}

describe("blockerState", () => {
  const graph = graphOf(
    { waiting: ["ready"], blocked: [HIDDEN_TASK_LINK], working: ["ready"] },
    { working: "in_progress", review: "to_verify", ready: "assigned" },
  );

  it.each([
    ["working", "in_progress"],
    ["review", "waits_for_review"],
    ["ready", "ready"],
    ["waiting", "waiting"],
    // A hidden dependency keeps a task waiting too.
    ["blocked", "waiting"],
  ])("reads %s as %s", (task, state) => {
    expect(blockerState(graph, task)).toBe(state);
  });
});

describe("tasksToClearFirst", () => {
  it("names the task one step away", () => {
    expect(tasksToClearFirst(graphOf({ b: ["c"] }), "b")).toEqual(["c"]);
  });

  it("follows a chain of three to its end", () => {
    expect(tasksToClearFirst(graphOf({ b: ["c"], c: ["d"], d: ["e"] }), "b")).toEqual(["e"]);
  });

  it.each(["in_progress", "to_verify"])("stops at the first task that is %s", (status) => {
    expect(tasksToClearFirst(graphOf({ b: ["c"], c: ["d"], d: ["e"] }, { d: status }), "b")).toEqual(["d"]);
  });

  it("names the end of each branch of a split chain, in the order of the dependencies", () => {
    const graph = graphOf({ b: ["c", "d", "e"], c: ["f"], e: ["g", "h"] }, { h: "in_progress" });
    expect(tasksToClearFirst(graph, "b")).toEqual(["f", "d", "g", "h"]);
  });

  it("names a task once when two paths lead to it", () => {
    expect(tasksToClearFirst(graphOf({ b: ["c", "d"], c: ["e"], d: ["e", "f"] }), "b")).toEqual(["e", "f"]);
    // The same task as a direct dependency and at the end of a chain.
    expect(tasksToClearFirst(graphOf({ b: ["c", "d"], c: ["d"] }), "b")).toEqual(["d"]);
  });

  it("ends a path at a hidden task, and names hidden ends once", () => {
    expect(tasksToClearFirst(graphOf({ b: ["c"], c: [HIDDEN_TASK_LINK] }), "b")).toEqual([HIDDEN_TASK_LINK]);
    const graph = graphOf({ b: ["c", { hidden: true }, "d"], c: [{ hidden: true }], d: ["e", { hidden: true }] });
    expect(tasksToClearFirst(graph, "b")).toEqual([HIDDEN_TASK_LINK, "e"]);
  });

  it("ends in a loop without a way out, and leaves a loop by its way out", () => {
    expect(tasksToClearFirst(graphOf({ b: ["c"], c: ["b"] }), "b")).toEqual([]);
    expect(tasksToClearFirst(graphOf({ b: ["b"] }), "b")).toEqual([]);
    expect(tasksToClearFirst(graphOf({ b: ["c"], c: ["b", "d"], d: ["c", "e"] }), "b")).toEqual(["e"]);
  });

  it("is empty for a task that is not waiting", () => {
    const graph = graphOf({ b: ["c"], working: ["c"], review: ["c"] }, { working: "in_progress", review: "to_verify" });
    expect(["c", "working", "review", "unknown"].map((task) => tasksToClearFirst(graph, task))).toEqual([[], [], [], []]);
  });
});
