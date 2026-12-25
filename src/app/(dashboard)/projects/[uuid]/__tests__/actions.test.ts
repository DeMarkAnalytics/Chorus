import { beforeEach, describe, expect, it, vi } from "vitest";

// Project-access gate: allow by default (behavioural coverage lives in
// src/app/(dashboard)/projects/__tests__/action-project-access.test.ts).
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessProjectAccess: vi.fn(async () => null),
  denyUnlessEntityAccess: vi.fn(async () => null),
  denyUnlessProjectOperation: vi.fn(async () => null),
}));

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  update: vi.fn(),
  revalidatePath: vi.fn(),
  resolveDesign: vi.fn(),
  CwdServiceError: class CwdServiceError extends Error {
    constructor(
      public readonly code: string,
      message: string,
      public readonly agentUuid?: string,
    ) {
      super(message);
    }
  },
}));

vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: mocks.auth }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/services/project.service", () => ({ deleteProject: vi.fn() }));
vi.mock("@/services/project-agent-cwd.service", () => ({
  CwdServiceError: mocks.CwdServiceError,
  updateProjectWithAgentCwds: mocks.update,
}));
vi.mock("@/services/design-plugins/project-design.service", () => ({
  DESIGN_PLUGIN_DISABLED: "design_plugin_disabled",
  DESIGNER_NOT_ELIGIBLE: "designer_not_eligible",
  resolveProjectDesignUpdate: mocks.resolveDesign,
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/event-bus", () => ({ eventBus: {} }));
vi.mock("@/lib/logger", () => ({
  default: { error: vi.fn() },
}));

import { ApiError } from "@/lib/api-handler";
import { CwdServiceError } from "@/services/project-agent-cwd.service";
import { denyUnlessProjectOperation } from "@/lib/project-access-action";
import { updateProjectAction } from "../actions";

describe("updateProjectAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({
      companyUuid: "company-1",
      actorUuid: "user-1",
    });
    mocks.resolveDesign.mockResolvedValue({});
  });

  it.each([null, { type: "user", companyUuid: "other-company", actorUuid: "other-admin" }])(
    "allowlists settings and preserves trusted identity despite extra caller properties: %j",
    async (untrustedAuth) => {
      const trustedAuth = { type: "user", companyUuid: "company-1", actorUuid: "user-1" };
      mocks.auth.mockResolvedValue(trustedAuth);
      mocks.update.mockResolvedValue({ uuid: "project-1" });
      const payload = {
        name: "Updated", description: null, doneVisibleDays: 0, agentCwds: { upserts: [], clears: [] },
        auth: untrustedAuth, companyUuid: "other-company", userUuid: "other-admin",
        projectUuid: "other-project", visibility: "public",
      };
      expect((await updateProjectAction("project-1", payload)).success).toBe(true);
      expect(mocks.update).toHaveBeenCalledWith({
        name: "Updated", description: null, doneVisibleDays: 0, design: {}, agentCwds: payload.agentCwds,
        companyUuid: trustedAuth.companyUuid, userUuid: trustedAuth.actorUuid,
        projectUuid: "project-1", auth: trustedAuth,
      });
    },
  );

  it("has the design fields checked for the signed-in person, and stores what the check returns", async () => {
    const auth = { type: "user", companyUuid: "company-1", actorUuid: "user-1" };
    mocks.auth.mockResolvedValue(auth);
    mocks.resolveDesign.mockResolvedValue({ requireDesign: true, designerAgentUuid: null });
    mocks.update.mockResolvedValue({ uuid: "project-1" });
    const agentCwds = { upserts: [], clears: [] };
    expect((await updateProjectAction("project-1", { requireDesign: true, designerAgentUuid: null, agentCwds })).success).toBe(true);
    expect(mocks.resolveDesign).toHaveBeenCalledWith(auth, "project-1", { requireDesign: true, designerAgentUuid: null });
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ design: { requireDesign: true, designerAgentUuid: null } }));
  });

  it.each(["design_plugin_disabled", "designer_not_eligible"])("names the design refusal %s so the form can explain it", async (reason) => {
    mocks.resolveDesign.mockRejectedValue(new ApiError("VALIDATION_ERROR", "Refused", 422, { reason }));
    await expect(updateProjectAction("project-1", { requireDesign: true, agentCwds: { upserts: [], clears: [] } }))
      .resolves.toEqual({ success: false, error: { code: reason, message: "Refused" } });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    new ApiError("FORBIDDEN", "Only people can change a project's design settings", 403),
    new ApiError("VALIDATION_ERROR", "requireDesign must be a boolean", 422, { reason: "something_else" }),
    new Error("boom"),
  ])("gives the general failure for any other error of the design check: %s", async (error) => {
    mocks.resolveDesign.mockRejectedValue(error);
    await expect(updateProjectAction("project-1", { requireDesign: true, agentCwds: { upserts: [], clears: [] } }))
      .resolves.toEqual({ success: false, error: { code: "INTERNAL_ERROR", message: "Failed to update project" } });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("stores the feature branch setting for a person", async () => {
    mocks.auth.mockResolvedValue({ type: "user", companyUuid: "company-1", actorUuid: "user-1" });
    mocks.update.mockResolvedValue({ uuid: "project-1" });
    const agentCwds = { upserts: [], clears: [] };
    expect((await updateProjectAction("project-1", { featureBranchPerIdea: true, agentCwds })).success).toBe(true);
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ featureBranchPerIdea: true }));
  });

  it.each([
    ["an agent", "agent", true],
    ["a value that is not a boolean", "user", "yes"],
  ])("refuses the feature branch setting from %s", async (_label, type, value) => {
    mocks.auth.mockResolvedValue({ type, companyUuid: "company-1", actorUuid: "actor-1" });
    const result = await updateProjectAction("project-1", { featureBranchPerIdea: value as boolean, agentCwds: { upserts: [], clears: [] } });
    expect(result.success).toBe(false);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("does not ask for the design check before the person may manage the project", async () => {
    vi.mocked(denyUnlessProjectOperation).mockResolvedValueOnce({ success: false, error: "Only project admins can manage this project" });
    await updateProjectAction("project-1", { requireDesign: true, agentCwds: { upserts: [], clears: [] } });
    expect(mocks.resolveDesign).not.toHaveBeenCalled();
  });

  it("returns the stable Agent-scoped cwd error contract", async () => {
    mocks.update.mockRejectedValue(
      new CwdServiceError("STALE_TARGET", "Fresh validation required", "agent-1"),
    );

    await expect(updateProjectAction("project-1", {
      name: "Updated",
      agentCwds: {
        upserts: [{ agentUuid: "agent-1", validationRequestUuid: "stale" }],
        clears: [],
      },
    })).resolves.toEqual({
      success: false,
      error: {
        code: "STALE_TARGET",
        message: "Fresh validation required",
        agentUuid: "agent-1",
      },
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("maps a manage_project denial onto the {code,message} error contract", async () => {
    vi.mocked(denyUnlessProjectOperation).mockResolvedValueOnce({
      success: false,
      error: "Only project admins can manage this project",
    });
    await expect(
      updateProjectAction("project-1", { name: "x", agentCwds: { upserts: [], clears: [] } }),
    ).resolves.toEqual({
      success: false,
      error: { code: "FORBIDDEN", message: "Only project admins can manage this project" },
    });

    vi.mocked(denyUnlessProjectOperation).mockResolvedValueOnce({
      success: false,
      error: "Project not found",
    });
    await expect(
      updateProjectAction("project-1", { name: "x", agentCwds: { upserts: [], clears: [] } }),
    ).resolves.toEqual({
      success: false,
      error: { code: "NOT_FOUND", message: "Project not found" },
    });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
