import { describe, it, expect } from "vitest";
import {
  allProjects,
  defaultWorkspaceScope,
  scopeFromKey,
  scopeKey,
  scopeName,
  scopeProjects,
} from "@/lib/workspace-scope";
import { isEntityChangeEvent } from "@/contexts/dashboard-event-context";

const options = {
  groups: [{ uuid: "g1", name: "G", projects: [{ uuid: "b", name: "Bravo" }, { uuid: "a", name: "Alpha" }] }],
  ungrouped: [{ uuid: "c", name: "Charlie" }],
};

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
    expect(allProjects(options).map((p) => p.name)).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(scopeName({ kind: "group", groupUuid: "g1" }, options)).toBe("G");
    expect(scopeName({ kind: "project", projectUuid: "c" }, options)).toBe("Charlie");
    expect(scopeName({ kind: "project", projectUuid: "zzz" }, options)).toBeUndefined();
    expect(scopeName({ kind: "project", projectUuid: "a" }, null)).toBeUndefined();
    expect(scopeName({ kind: "all" }, options)).toBeUndefined();
  });

  it("derives the projects whose events matter, or null for every project", () => {
    expect(scopeProjects({ kind: "all" }, options)).toBeNull();
    expect(scopeProjects({ kind: "project", projectUuid: "p" }, null)).toEqual(new Set(["p"]));
    expect(scopeProjects({ kind: "group", groupUuid: "g1" }, options)).toEqual(new Set(["a", "b"]));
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
