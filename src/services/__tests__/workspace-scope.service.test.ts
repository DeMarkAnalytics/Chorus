import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  project: { findMany: vi.fn() },
  projectGroup: { findMany: vi.fn() },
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
  isWorkspaceScope,
  listWorkspaceScopeOptions,
  resolveWorkspaceScopeProjects,
} from "@/services/workspace-scope.service";

const auth = { type: "user" as const, companyUuid: "company-1", actorUuid: "viewer" };
const visible = { companyUuid: "company-1", OR: [{ visibility: { not: "private" } }] };

beforeEach(() => {
  vi.clearAllMocks();
  access.where.mockResolvedValue(visible);
  access.group.mockResolvedValue({ group: { uuid: "g1" } });
  mockPrisma.project.findMany.mockResolvedValue([]);
  mockPrisma.projectGroup.findMany.mockResolvedValue([]);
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

  it("denies a group the viewer cannot see before listing projects", async () => {
    access.group.mockResolvedValue({ group: null });
    await expect(resolveWorkspaceScopeProjects(auth, { kind: "group", groupUuid: "hidden" })).rejects.toBeInstanceOf(GroupNotFoundError);
    expect(mockPrisma.project.findMany).not.toHaveBeenCalled();
  });

  it("returns every accessible project for all, with no cap", async () => {
    mockPrisma.project.findMany.mockResolvedValue(Array.from({ length: 150 }, (_, i) => ({ uuid: `p${i}` })));
    const result = await resolveWorkspaceScopeProjects(auth, { kind: "all" });
    expect(result).toHaveLength(150);
    expect(mockPrisma.project.findMany.mock.calls[0][0].where).toEqual(visible);
    expect(mockPrisma.project.findMany.mock.calls[0][0]).not.toHaveProperty("take");
  });
});

describe("listWorkspaceScopeOptions", () => {
  it("groups accessible projects, lists ungrouped ones, and skips groups with nothing visible", async () => {
    mockPrisma.project.findMany.mockResolvedValue([
      { uuid: "p1", name: "Alpha", groupUuid: "g1" },
      { uuid: "p2", name: "Beta", groupUuid: null },
      { uuid: "p3", name: "Gamma", groupUuid: "g1" },
    ]);
    mockPrisma.projectGroup.findMany.mockResolvedValue([{ uuid: "g1", name: "Group" }]);
    await expect(listWorkspaceScopeOptions(auth)).resolves.toEqual({
      groups: [{ uuid: "g1", name: "Group", projects: [{ uuid: "p1", name: "Alpha" }, { uuid: "p3", name: "Gamma" }] }],
      ungrouped: [{ uuid: "p2", name: "Beta" }],
    });
    expect(mockPrisma.project.findMany.mock.calls[0][0].where).toBe(visible);
    expect(mockPrisma.projectGroup.findMany.mock.calls[0][0].where)
      .toEqual({ companyUuid: "company-1", uuid: { in: ["g1"] } });
  });

  it("does not query groups when no visible project belongs to one", async () => {
    mockPrisma.project.findMany.mockResolvedValue([{ uuid: "p2", name: "Beta", groupUuid: null }]);
    await expect(listWorkspaceScopeOptions(auth)).resolves.toEqual({ groups: [], ungrouped: [{ uuid: "p2", name: "Beta" }] });
    expect(mockPrisma.projectGroup.findMany).not.toHaveBeenCalled();
  });
});

describe("isWorkspaceScope", () => {
  it.each([
    [{ kind: "all" }, true],
    [{ kind: "group", groupUuid: "g" }, true],
    [{ kind: "project", projectUuid: "p" }, true],
    [{ kind: "group" }, false],
    [{ kind: "project", projectUuid: "" }, false],
    [{ kind: "other" }, false],
    [null, false],
    ["all", false],
  ])("%j -> %s", (value, expected) => {
    expect(isWorkspaceScope(value)).toBe(expected);
  });
});
