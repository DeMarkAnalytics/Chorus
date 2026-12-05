import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  task: { findMany: vi.fn() },
  proposal: { findMany: vi.fn() },
  idea: { findMany: vi.fn() },
  daemonSession: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emitChange: vi.fn() } }));

import { eventBus } from "@/lib/event-bus";
import { emitTurnProjectChange, resolveSessionProjects } from "@/services/turn-project.service";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.task.findMany.mockResolvedValue([{ uuid: "T1", projectUuid: "P", title: "t" }]);
  mockPrisma.proposal.findMany.mockResolvedValue([]);
  mockPrisma.idea.findMany.mockResolvedValue([]);
});

describe("emitTurnProjectChange", () => {
  it("emits a project change event for a mappable session", async () => {
    mockPrisma.daemonSession.findUnique.mockResolvedValue({ sessionId: "task:T1", directIdeaUuid: null });
    await emitTurnProjectChange("c", "s");
    expect(eventBus.emitChange).toHaveBeenCalledWith({
      companyUuid: "c", projectUuid: "P", entityType: "task", entityUuid: "T1", action: "updated",
    });
  });

  it("emits nothing for an unmappable session or a lookup failure", async () => {
    mockPrisma.daemonSession.findUnique.mockResolvedValue({ sessionId: "adhoc", directIdeaUuid: null });
    await emitTurnProjectChange("c", "s");
    mockPrisma.daemonSession.findUnique.mockRejectedValue(new Error("db"));
    await emitTurnProjectChange("c", "s");
    expect(eventBus.emitChange).not.toHaveBeenCalled();
  });
});

describe("resolveSessionProjects", () => {
  it("scopes entity lookups to the company", async () => {
    await resolveSessionProjects("c", [{ sessionId: "task:T1", directIdeaUuid: null }]);
    expect(mockPrisma.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { uuid: { in: ["T1"] }, companyUuid: "c" } }),
    );
    expect(mockPrisma.proposal.findMany).not.toHaveBeenCalled();
  });
});
