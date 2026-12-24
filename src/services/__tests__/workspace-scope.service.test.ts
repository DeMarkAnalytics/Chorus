import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  project: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const access = vi.hoisted(() => ({ where: vi.fn(), require: vi.fn(), group: vi.fn() }));
vi.mock("@/services/project-access.service", () => ({
  accessibleProjectWhere: access.where,
  requireProjectAccess: access.require,
}));
vi.mock("@/services/project-group-access.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/project-group-access.service")>(),
  getGroupAccess: access.group,
}));

import { GroupNotFoundError } from "@/services/project-group-access.service";
import {
  listWorkspaceScopeProjects,
  parseWorkspaceScope,
  resolveWorkspaceScopeProjects,
} from "@/services/workspace-scope.service";

const auth = { type: "user" as const, companyUuid: "company-1", actorUuid: "viewer" };
const visible = { companyUuid: "company-1", OR: [{ visibility: { not: "private" } }] };

beforeEach(() => {
  vi.clearAllMocks();
  access.where.mockResolvedValue(visible);
  access.group.mockResolvedValue({ group: { uuid: "g1" } });
  mockPrisma.project.findMany.mockResolvedValue([]);
});

describe("resolveWorkspaceScopeProjects", () => {
  it("returns the project itself after a viewer access check", async () => {
    await expect(resolveWorkspaceScopeProjects(auth, { kind: "project", projectUuid: "p1" })).resolves.toEqual(["p1"]);
    expect(access.require).toHaveBeenCalledWith(auth, "p1", "viewer");
    expect(mockPrisma.project.findMany).not.toHaveBeenCalled();
  });

  it("propagates a denied project", async () => {
    access.require.mockRejectedValue(new Error("Project not found"));
    await expect(resolveWorkspaceScopeProjects(auth, { kind: "project", projectUuid: "hidden" })).rejects.toThrow("Project not found");
  });

  it("returns only the accessible projects of a group", async () => {
    mockPrisma.project.findMany.mockResolvedValue([{ uuid: "p1" }, { uuid: "p2" }]);
    await expect(resolveWorkspaceScopeProjects(auth, { kind: "group", groupUuid: "g1" })).resolves.toEqual(["p1", "p2"]);
    expect(mockPrisma.project.findMany.mock.calls[0][0].where).toEqual({ ...visible, groupUuid: "g1" });
  });

  it("denies a group the viewer cannot see, whatever projects it holds", async () => {
    access.group.mockResolvedValue({ group: null });
    mockPrisma.project.findMany.mockResolvedValue([{ uuid: "p1" }]);
    await expect(resolveWorkspaceScopeProjects(auth, { kind: "group", groupUuid: "hidden" })).rejects.toBeInstanceOf(GroupNotFoundError);
  });

  it("returns every accessible project for all, with no cap", async () => {
    mockPrisma.project.findMany.mockResolvedValue(Array.from({ length: 150 }, (_, i) => ({ uuid: `p${i}` })));
    const result = await resolveWorkspaceScopeProjects(auth, { kind: "all" });
    expect(result).toHaveLength(150);
    expect(mockPrisma.project.findMany.mock.calls[0][0].where).toEqual(visible);
    expect(mockPrisma.project.findMany.mock.calls[0][0]).not.toHaveProperty("take");
  });
});

describe("listWorkspaceScopeProjects", () => {
  it("groups accessible projects, lists ungrouped ones and orders groups by name", async () => {
    const g1 = { uuid: "g1", name: "Zulu" };
    const g2 = { uuid: "g2", name: "Alpha" };
    mockPrisma.project.findMany.mockResolvedValue([
      { uuid: "p1", name: "Alpha", group: g1 },
      { uuid: "p2", name: "Beta", group: null },
      { uuid: "p3", name: "Gamma", group: g1 },
      { uuid: "p4", name: "Delta", group: g2 },
    ]);
    await expect(listWorkspaceScopeProjects(auth)).resolves.toEqual({
      groups: [
        { uuid: "g2", name: "Alpha", projects: [{ uuid: "p4", name: "Delta" }] },
        { uuid: "g1", name: "Zulu", projects: [{ uuid: "p1", name: "Alpha" }, { uuid: "p3", name: "Gamma" }] },
      ],
      ungrouped: [{ uuid: "p2", name: "Beta" }],
    });
    expect(mockPrisma.project.findMany.mock.calls[0][0].where).toBe(visible);
  });

  it("returns no groups when no visible project belongs to one", async () => {
    mockPrisma.project.findMany.mockResolvedValue([{ uuid: "p2", name: "Beta", group: null }]);
    await expect(listWorkspaceScopeProjects(auth)).resolves.toEqual({ groups: [], ungrouped: [{ uuid: "p2", name: "Beta" }] });
  });
});

describe("parseWorkspaceScope", () => {
  it.each([
    [{ kind: "all", extra: 1 }, { kind: "all" }],
    [{ kind: "group", groupUuid: "g", companyUuid: "x" }, { kind: "group", groupUuid: "g" }],
    [{ kind: "project", projectUuid: "p" }, { kind: "project", projectUuid: "p" }],
    [{ kind: "group" }, null],
    [{ kind: "project", projectUuid: "" }, null],
    [{ kind: "other" }, null],
    [null, null],
    ["all", null],
  ])("%j -> %j", (value, expected) => {
    expect(parseWorkspaceScope(value)).toEqual(expected);
  });
});
