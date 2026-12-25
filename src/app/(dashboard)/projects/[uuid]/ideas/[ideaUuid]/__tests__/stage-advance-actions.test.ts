import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ temporary: vi.fn(), start: vi.fn(), yolo: vi.fn(), findFirst: vi.fn() }));
vi.mock("@/lib/project-access-action", () => ({ denyUnlessEntityAccess: vi.fn(async () => null) }));
vi.mock("@/lib/auth-server", () => ({
  getServerAuthContext: vi.fn(async () => ({ type: "user", companyUuid: "company", actorUuid: "user" })),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { idea: { findFirst: mocks.findFirst } } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/services/project-agent-cwd.service", () => ({ resolveTemporaryRuntimeCwd: mocks.temporary }));
vi.mock("@/services/start-development.service", () => ({ startDevelopment: mocks.start, START_DEVELOPMENT_REASONS: {} }));
vi.mock("@/services/yolo-request.service", () => ({ requestYolo: mocks.yolo }));

import { startDevelopmentAction, yoloRequestedAction } from "../stage-advance-actions";

describe.each([["start development", startDevelopmentAction, mocks.start], ["yolo", yoloRequestedAction, mocks.yolo]])(
  "%s with a temporary directory",
  (_name, action, request) => {
    beforeEach(() => vi.clearAllMocks());

    it("passes only the named directory fields to the directory service", async () => {
      mocks.temporary.mockResolvedValue({ host: "host", cwd: "/project" });
      const extra = { label: "extra", agentUuid: "agent", validationRequestUuid: "validation" };
      expect(await action("idea", extra)).toEqual({ success: true });
      expect(mocks.temporary).toHaveBeenCalledWith({
        companyUuid: "company", userUuid: "user", agentUuid: "agent", validationRequestUuid: "validation",
      });
      expect(request).toHaveBeenCalledWith(expect.objectContaining({
        companyUuid: "company", actorUuid: "user", ideaUuid: "idea", temporaryCwd: { agentUuid: "agent", host: "host", cwd: "/project" },
      }));
    });
  },
);
