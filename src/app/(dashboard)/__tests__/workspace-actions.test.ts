import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  agents: vi.fn(),
  options: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: mocks.auth }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/logger", () => ({ default: { error: mocks.error } }));
vi.mock("@/services/agent-activity.service", () => ({ getWorkspaceAgents: mocks.agents }));
vi.mock("@/services/workspace-scope.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/workspace-scope.service")>(),
  listWorkspaceScopeOptions: mocks.options,
}));

import { ProjectNotFoundError } from "@/services/project-access.service";
import { GroupNotFoundError } from "@/services/project-group-access.service";
import { getWorkspaceAgentsAction, getWorkspaceScopeOptionsAction } from "../workspace-actions";

const auth = { type: "user", companyUuid: "company-1", actorUuid: "user-1" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue(auth);
});

describe("getWorkspaceAgentsAction", () => {
  it("is denied without a session", async () => {
    mocks.auth.mockResolvedValue(null);
    await expect(getWorkspaceAgentsAction({ kind: "all" }))
      .resolves.toEqual({ success: false, error: "Unauthorized", accessDenied: true });
    expect(mocks.agents).not.toHaveBeenCalled();
  });

  it("passes the trusted auth and a rebuilt scope to the service", async () => {
    mocks.agents.mockResolvedValue([{ key: "a1" }]);
    const scope = { kind: "group", groupUuid: "g1", companyUuid: "other" } as never;
    await expect(getWorkspaceAgentsAction(scope)).resolves.toEqual({ success: true, data: [{ key: "a1" }] });
    expect(mocks.agents).toHaveBeenCalledWith("company-1", { kind: "group", groupUuid: "g1" }, { auth });
  });

  it.each([null, { kind: "project" }, { kind: "nope" }])("rejects a malformed scope %j", async (scope) => {
    await expect(getWorkspaceAgentsAction(scope as never)).resolves.toEqual({ success: false, error: "Invalid scope" });
    expect(mocks.agents).not.toHaveBeenCalled();
  });

  it.each([
    ["project", { kind: "project", projectUuid: "hidden" }, new ProjectNotFoundError("project")],
    ["group", { kind: "group", groupUuid: "hidden" }, new GroupNotFoundError()],
  ])("returns accessDenied for an inaccessible %s", async (_name, scope, error) => {
    mocks.agents.mockRejectedValue(error);
    await expect(getWorkspaceAgentsAction(scope as never))
      .resolves.toEqual({ success: false, error: error.message, accessDenied: true });
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it("logs and hides an unexpected failure", async () => {
    mocks.agents.mockRejectedValue(new Error("db down"));
    await expect(getWorkspaceAgentsAction({ kind: "all" }))
      .resolves.toEqual({ success: false, error: "Failed to fetch workspace agents" });
    expect(mocks.error).toHaveBeenCalled();
  });
});

describe("getWorkspaceScopeOptionsAction", () => {
  it("returns the options for the signed-in viewer", async () => {
    const data = { groups: [], ungrouped: [{ uuid: "p1", name: "One" }] };
    mocks.options.mockResolvedValue(data);
    await expect(getWorkspaceScopeOptionsAction()).resolves.toEqual({ success: true, data });
    expect(mocks.options).toHaveBeenCalledWith(auth);
  });

  it("is denied without a session and hides unexpected failures", async () => {
    mocks.auth.mockResolvedValue(null);
    await expect(getWorkspaceScopeOptionsAction()).resolves.toEqual({ success: false, error: "Unauthorized" });
    mocks.auth.mockResolvedValue(auth);
    mocks.options.mockRejectedValue(new Error("db down"));
    await expect(getWorkspaceScopeOptionsAction())
      .resolves.toEqual({ success: false, error: "Failed to list workspace scope options" });
  });
});
