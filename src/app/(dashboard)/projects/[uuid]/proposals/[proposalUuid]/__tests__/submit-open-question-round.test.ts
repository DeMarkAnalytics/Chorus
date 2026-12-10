import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenQuestionRoundError } from "@/services/question-round-gate";

const mockSubmit = vi.hoisted(() => vi.fn());

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth-server", () => ({
  getServerAuthContext: vi.fn(async () => ({ type: "user", companyUuid: "c", actorUuid: "u" })),
}));
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessEntityAccess: vi.fn(async () => null),
  denyUnlessProposalInputsAccess: vi.fn(async () => null),
}));
vi.mock("@/services/proposal.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/proposal.service")>()),
  getProposalByUuid: vi.fn(async () => ({ uuid: "pr", projectUuid: "p", status: "draft" })),
  submitProposal: mockSubmit,
}));

import { submitProposalAction } from "../actions";

describe("submitProposalAction with an open question round", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the OPEN_QUESTION_ROUND message", async () => {
    const blocked = new OpenQuestionRoundError("round-1", "proposal", "pr", 1);
    mockSubmit.mockRejectedValue(blocked);
    expect(await submitProposalAction("pr")).toEqual({ success: false, error: blocked.message, openRoundNumber: 1 });
  });

  it("keeps the generic message for other failures", async () => {
    mockSubmit.mockRejectedValue(new Error("db down"));
    expect(await submitProposalAction("pr")).toEqual({ success: false, error: "Failed to submit proposal" });
  });
});
