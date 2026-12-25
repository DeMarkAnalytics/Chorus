import { describe, it, expect } from "vitest";
import {
  assignedPermissions,
  computeAgentPermissions,
  computeEffectivePermissions,
  isValidPermission,
} from "../permissions";
import { ROLE_PRESETS } from "../presets";
import { ALL_PERMISSIONS, type Permission } from "../types";

describe("ALL_PERMISSIONS", () => {
  it("contains exactly 18 entries", () => {
    expect(ALL_PERMISSIONS).toHaveLength(18);
  });

  it("contains every resource × action combination", () => {
    const expected = new Set<string>();
    for (const r of ["idea", "proposal", "document", "task", "project", "design"]) {
      for (const a of ["read", "write", "admin"]) {
        expected.add(`${r}:${a}`);
      }
    }
    expect(new Set(ALL_PERMISSIONS)).toEqual(expected);
  });
});

describe("ROLE_PRESETS", () => {
  it("grants designers only the eight specified permissions", () => {
    expect(ROLE_PRESETS.designer_agent).toEqual([
      "idea:read", "proposal:read", "document:read", "document:write", "project:read", "task:read", "task:write", "design:write",
    ]);
  });

  it("developer_agent has 7 permissions", () => {
    expect(ROLE_PRESETS.developer_agent).toHaveLength(7);
    expect(new Set(ROLE_PRESETS.developer_agent)).toEqual(
      new Set<Permission>([
        "idea:read",
        "proposal:read",
        "document:read",
        "project:read",
        "task:read",
        "task:write",
        "design:read",
      ]),
    );
  });

  it("pm_agent has 11 permissions", () => {
    expect(ROLE_PRESETS.pm_agent).toHaveLength(11);
    expect(new Set(ROLE_PRESETS.pm_agent)).toEqual(
      new Set<Permission>([
        "idea:read",
        "idea:write",
        "proposal:read",
        "proposal:write",
        "document:read",
        "document:write",
        "task:read",
        "task:write",
        "project:read",
        "project:write",
        "design:read",
      ]),
    );
  });

  it("admin_agent has all 18 permissions", () => {
    expect(ROLE_PRESETS.admin_agent).toHaveLength(18);
    expect(new Set(ROLE_PRESETS.admin_agent)).toEqual(new Set(ALL_PERMISSIONS));
  });
});

describe("computeEffectivePermissions", () => {
  it.each(["designer", "designer_agent"])("expands %s to include design read", (role) => {
    expect(computeEffectivePermissions([role], [])).toEqual(
      new Set([...ROLE_PRESETS.designer_agent, "design:read"]),
    );
  });

  it.each([
    ["design:read", ["design:read"]],
    ["design:write", ["design:read", "design:write"]],
    ["design:admin", ["design:read", "design:write", "design:admin"]],
  ] as const)("expands only lower design levels for %s", (grant, expected) => {
    expect(computeEffectivePermissions([], [grant])).toEqual(new Set(expected));
  });

  it("returns pm_agent preset for ['pm_agent']", () => {
    const result = computeEffectivePermissions(["pm_agent"], assignedPermissions(["pm_agent"]));
    expect(result).toEqual(new Set(ROLE_PRESETS.pm_agent));
  });

  it("returns developer_agent preset for ['developer_agent']", () => {
    const result = computeEffectivePermissions(["developer_agent"], assignedPermissions(["developer_agent"]));
    expect(result).toEqual(new Set(ROLE_PRESETS.developer_agent));
  });

  const designGrants = (roles: string[], stored: string[]) =>
    [...computeEffectivePermissions(roles, stored)].filter((p) => p.startsWith("design:"));

  it.each(["developer", "developer_agent"])("always gives %s design read, and nothing above it", (role) => {
    expect(designGrants([role], [])).toEqual(["design:read"]);
    expect(designGrants([role], ["design:read"])).toEqual(["design:read"]);
  });

  it.each([
    ["pm", "design:read"],
    ["pm_agent", "design:read"],
    ["admin", "design:admin"],
    ["admin_agent", "design:admin"],
  ])("gives %s design access only once %s is stored", (role, stored) => {
    expect(designGrants([role], [])).toEqual([]);
    expect(assignedPermissions([role])).toEqual([stored]);
    expect(designGrants([role], [stored])).toContain(stored);
  });

  it("gives Custom permissions no design access unless it is ticked", () => {
    const developerWithoutDesign = ROLE_PRESETS.developer_agent.filter((p) => p !== "design:read");
    expect(computeEffectivePermissions([], developerWithoutDesign)).toEqual(new Set(developerWithoutDesign));
  });

  it("returns admin_agent preset for ['admin_agent']", () => {
    const result = computeEffectivePermissions(["admin_agent"], assignedPermissions(["admin_agent"]));
    expect(result).toEqual(new Set(ROLE_PRESETS.admin_agent));
  });

  it("treats 'pm' as 'pm_agent' (backward-compat short form)", () => {
    const short = computeEffectivePermissions(["pm"], []);
    const long = computeEffectivePermissions(["pm_agent"], []);
    expect(short).toEqual(long);
  });

  it("treats 'developer' as 'developer_agent' (backward-compat short form)", () => {
    const short = computeEffectivePermissions(["developer"], []);
    const long = computeEffectivePermissions(["developer_agent"], []);
    expect(short).toEqual(long);
  });

  it("treats 'admin' as 'admin_agent' (backward-compat short form)", () => {
    const short = computeEffectivePermissions(["admin"], []);
    const long = computeEffectivePermissions(["admin_agent"], []);
    expect(short).toEqual(long);
  });

  it("returns empty set for empty roles and empty custom", () => {
    const result = computeEffectivePermissions([], []);
    expect(result.size).toBe(0);
  });

  it("returns only custom permissions when roles are empty", () => {
    const result = computeEffectivePermissions([], ["proposal:admin"]);
    expect(result).toEqual(new Set<Permission>(["proposal:admin"]));
  });

  it("returns union of role preset and custom permissions", () => {
    const result = computeEffectivePermissions(
      ["developer_agent"],
      ["proposal:write"],
    );
    expect(result.size).toBe(8);
    expect(result).toEqual(
      new Set<Permission>([
        "idea:read",
        "proposal:read",
        "document:read",
        "project:read",
        "task:read",
        "task:write",
        "design:read",
        "proposal:write",
      ]),
    );
  });

  it("deduplicates when custom permission overlaps preset", () => {
    const result = computeEffectivePermissions(
      ["developer_agent"],
      ["task:read", "task:write"],
    );
    expect(result.size).toBe(7);
    expect(result).toEqual(new Set(ROLE_PRESETS.developer_agent));
  });

  it("ignores invalid permission strings in custom input", () => {
    const result = computeEffectivePermissions([], ["foo:bar", "task:read"]);
    expect(result).toEqual(new Set<Permission>(["task:read"]));
  });

  it("ignores unknown role names", () => {
    const result = computeEffectivePermissions(["unknown_agent"], []);
    expect(result.size).toBe(0);
  });

  it("merges multiple roles", () => {
    const result = computeEffectivePermissions(
      ["developer_agent", "pm_agent"],
      assignedPermissions(["developer_agent", "pm_agent"]),
    );
    expect(result).toEqual(new Set(ROLE_PRESETS.pm_agent));
  });
});

describe("isValidPermission", () => {
  it("returns true for valid permission strings", () => {
    expect(isValidPermission("task:admin")).toBe(true);
    expect(isValidPermission("idea:read")).toBe(true);
    expect(isValidPermission("project:write")).toBe(true);
  });

  it("returns false for invalid permission strings", () => {
    expect(isValidPermission("foo:bar")).toBe(false);
    expect(isValidPermission("task:")).toBe(false);
    expect(isValidPermission(":read")).toBe(false);
    expect(isValidPermission("task")).toBe(false);
    expect(isValidPermission("")).toBe(false);
    expect(isValidPermission("TASK:READ")).toBe(false);
  });
});

describe("computeAgentPermissions", () => {
  const owner = (over: { authType?: string; workspaceAdmin?: boolean; designer?: boolean } = {}) =>
    ({ authType: "local", workspaceAdmin: false, designer: false, ...over });
  const design = (roles: string[], permissions: string[], who: ReturnType<typeof owner> | null) =>
    [...computeAgentPermissions({ roles, permissions, owner: who })].filter((p) => p.startsWith("design:")).sort();
  const READ = ["design:read"];
  const WRITE = ["design:read", "design:write"];
  const ALL = ["design:admin", "design:read", "design:write"];

  it.each([
    ["a workspace admin", owner({ workspaceAdmin: true }), ALL],
    ["a designer", owner({ designer: true }), WRITE],
    ["a member", owner(), READ],
    ["nobody", null, READ],
    ["a designer without a local account", owner({ authType: "oidc", designer: true }), WRITE],
    ["an account that is not local, whatever its admin mark", owner({ authType: "oidc", workspaceAdmin: true }), READ],
  ])("limits the design access of an agent owned by %s", (_, who, expected) => {
    expect(design(["admin_agent"], ["design:admin"], who)).toEqual(expected);
  });

  it("adds no design access the agent does not have", () => {
    const admin = owner({ workspaceAdmin: true, designer: true });
    expect(design(["pm_agent"], [], admin)).toEqual([]);
    expect(design(["developer_agent"], [], admin)).toEqual(READ);
    expect(design(["designer_agent"], [], admin)).toEqual(WRITE);
  });

  it.each([null, owner(), owner({ designer: true }), owner({ workspaceAdmin: true })])("leaves the other permissions alone (%j)", (who) => {
    const others = ALL_PERMISSIONS.filter((p) => !p.startsWith("design:"));
    const granted = [...computeAgentPermissions({ roles: [], permissions: [...ALL_PERMISSIONS], owner: who })];
    expect(granted.filter((p) => !p.startsWith("design:"))).toEqual(others);
  });
});
