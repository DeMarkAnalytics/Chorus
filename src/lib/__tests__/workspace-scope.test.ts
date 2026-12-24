import { describe, it, expect } from "vitest";
import {
  allProjects,
  defaultWorkspaceScope,
  openingScope,
  pickerEntries,
  scopeFromKey,
  scopeKey,
  scopeName,
  scopeProjects,
} from "@/lib/workspace-scope";
import { isEntityChangeEvent } from "@/contexts/dashboard-event-context";

// Agents are working in Bravo (group G) and in Delta; Alpha, Charlie and the whole of group Quiet are idle.
const options = {
  groups: [
    { uuid: "g1", name: "G", projects: [{ uuid: "b", name: "Bravo", active: true }, { uuid: "a", name: "Alpha", active: false }] },
    { uuid: "g2", name: "Quiet", projects: [{ uuid: "e", name: "Echo", active: false }] },
  ],
  ungrouped: [{ uuid: "c", name: "Charlie", active: false }, { uuid: "d", name: "Delta", active: true }],
};
const idle = {
  groups: options.groups.map((g) => ({ ...g, projects: g.projects.map((p) => ({ ...p, active: false })) })),
  ungrouped: options.ungrouped.map((p) => ({ ...p, active: false })),
};
const names = (entries: ReturnType<typeof pickerEntries>) =>
  ({ groups: entries.groups.map((g) => g.name), projects: entries.projects.map((p) => p.name) });

describe("workspace scope helpers", () => {
  it("opens on the current project, else all projects", () => {
    expect(defaultWorkspaceScope("p")).toEqual({ kind: "project", projectUuid: "p" });
    expect(defaultWorkspaceScope(null)).toEqual({ kind: "all" });
  });

  it("round-trips a scope through its select key and falls back to all on junk", () => {
    for (const scope of [{ kind: "all" }, { kind: "group", groupUuid: "g1" }, { kind: "project", projectUuid: "p:1" }] as const) {
      expect(scopeFromKey(scopeKey(scope))).toEqual(scope);
    }
    expect(scopeFromKey("nonsense")).toEqual({ kind: "all" });
    expect(scopeFromKey("other:x")).toEqual({ kind: "all" });
  });

  it("lists every project by name and resolves a scope's name", () => {
    expect(allProjects(options).map((p) => p.name)).toEqual(["Alpha", "Bravo", "Charlie", "Delta", "Echo"]);
    expect(scopeName({ kind: "group", groupUuid: "g1" }, options)).toBe("G");
    expect(scopeName({ kind: "project", projectUuid: "c" }, options)).toBe("Charlie");
    expect(scopeName({ kind: "project", projectUuid: "zzz" }, options)).toBeUndefined();
    expect(scopeName({ kind: "project", projectUuid: "a" }, null)).toBeUndefined();
    expect(scopeName({ kind: "all" }, options)).toBeUndefined();
    expect(scopeName(null, options)).toBeUndefined();
  });

  it("opens a project page's view on the project only while agents work there, and on it when there is no list", () => {
    expect(openingScope("b", options)).toEqual({ kind: "project", projectUuid: "b" });
    expect(openingScope("a", options)).toEqual({ kind: "all" });
    expect(openingScope("not-listed", options)).toEqual({ kind: "all" });
    expect(openingScope("a", null)).toEqual({ kind: "project", projectUuid: "a" });
  });

  it("lists only the projects where agents are working, by name, and the groups that hold one", () => {
    expect(names(pickerEntries(options, { kind: "all" }))).toEqual({ groups: ["G"], projects: ["Bravo", "Delta"] });
    expect(pickerEntries(options, { kind: "all" }).projects[0]).toEqual({ uuid: "b", name: "Bravo" });
  });

  it("lists nothing when nobody is working anywhere, and nothing before the list has loaded", () => {
    expect(pickerEntries(idle, { kind: "all" })).toEqual({ groups: [], projects: [] });
    expect(pickerEntries(null, { kind: "project", projectUuid: "a" })).toEqual({ groups: [], projects: [] });
    expect(pickerEntries(options, null)).toEqual(pickerEntries(options, { kind: "all" }));
  });

  it("keeps a viewed project that stopped being active in its place by name, and drops it after a switch", () => {
    const viewing = pickerEntries(options, { kind: "project", projectUuid: "c" });
    expect(names(viewing)).toEqual({ groups: ["G"], projects: ["Bravo", "Charlie", "Delta"] });
    // Its group is not listed for it: a group needs an active project of its own.
    expect(names(pickerEntries(options, { kind: "project", projectUuid: "e" })))
      .toEqual({ groups: ["G"], projects: ["Bravo", "Delta", "Echo"] });
    expect(names(pickerEntries(options, { kind: "project", projectUuid: "d" })).projects).toEqual(["Bravo", "Delta"]);
  });

  it("keeps a viewed group with no active project in its place, and drops it after a switch", () => {
    expect(names(pickerEntries(options, { kind: "group", groupUuid: "g2" })))
      .toEqual({ groups: ["G", "Quiet"], projects: ["Bravo", "Delta"] });
    expect(names(pickerEntries(idle, { kind: "group", groupUuid: "g2" }))).toEqual({ groups: ["Quiet"], projects: [] });
    expect(names(pickerEntries(options, { kind: "group", groupUuid: "g1" })).groups).toEqual(["G"]);
  });

  it("adds no entry for a viewed scope the list does not hold", () => {
    expect(pickerEntries(options, { kind: "project", projectUuid: "gone" })).toEqual(pickerEntries(options, { kind: "all" }));
    expect(pickerEntries(options, { kind: "group", groupUuid: "gone" })).toEqual(pickerEntries(options, { kind: "all" }));
  });

  it("derives the projects whose events matter, or null for every project", () => {
    expect(scopeProjects({ kind: "all" }, options)).toBeNull();
    // No scope yet is not "every project": there is no roster for an event to refresh.
    expect(scopeProjects(null, options)).toEqual(new Set());
    expect(scopeProjects({ kind: "project", projectUuid: "p" }, null)).toEqual(new Set(["p"]));
    // Idle projects count too: the first task started in one must refresh its group's scene.
    expect(scopeProjects({ kind: "group", groupUuid: "g1" }, options)).toEqual(new Set(["a", "b"]));
    expect(scopeProjects({ kind: "group", groupUuid: "g2" }, options)).toEqual(new Set(["e"]));
    expect(scopeProjects({ kind: "group", groupUuid: "g1" }, null)).toBeNull();
    expect(scopeProjects({ kind: "group", groupUuid: "missing" }, options)).toBeNull();
  });
});

describe("isEntityChangeEvent", () => {
  it("accepts untagged entity payloads and rejects presence, execution and control traffic", () => {
    const change = { entityType: "task", entityUuid: "t", action: "updated" };
    expect(isEntityChangeEvent(change)).toBe(true);
    expect(isEntityChangeEvent({ type: "presence", ...change })).toBe(false);
    expect(isEntityChangeEvent({ type: "execution", ...change })).toBe(false);
    expect(isEntityChangeEvent({ type: "stream_reset" })).toBe(false);
    expect(isEntityChangeEvent({ entityType: "task", entityUuid: "t" })).toBe(false);
  });
});
