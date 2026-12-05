import { describe, it, expect, vi } from "vitest";

const emitTurnProjectChange = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emit: vi.fn(), emitChange: vi.fn() } }));
vi.mock("@/services/turn-project.service", () => ({ emitTurnProjectChange }));

import { publishSessionActivityEvent } from "@/services/daemon-session.service";

describe("publishSessionActivityEvent", () => {
  it("emits a project change so the pixel workspace refreshes on turn start/end", () => {
    publishSessionActivityEvent({
      type: "session_started", companyUuid: "c", sessionUuid: "s", activityUuid: "t",
      directIdeaUuid: null, agentUuid: "a", originConnectionUuid: null, agentOwnerUuid: null,
    });
    expect(emitTurnProjectChange).toHaveBeenCalledWith("c", "s");
  });
});
