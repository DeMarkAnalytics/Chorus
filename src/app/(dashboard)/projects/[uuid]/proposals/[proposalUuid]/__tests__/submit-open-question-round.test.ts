import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenQuestionRoundError } from "@/services/question-round-gate";

const { mockSubmit, mockInputsAccess } = vi.hoisted(() => ({ mockSubmit: vi.fn(), mockInputsAccess: vi.fn() }));

vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const { default: messages } = await import("../../../../../../../../messages/en.json");
  return { getTranslations: async (namespace: "proposalValidation") => createTranslator({ locale: "en", messages, namespace }) };
});

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth-server", () => ({
  getServerAuthContext: vi.fn(async () => ({ type: "user", companyUuid: "c", actorUuid: "u" })),
}));
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessEntityAccess: vi.fn(async () => null),
  denyUnlessProposalInputsAccess: mockInputsAccess,
}));
vi.mock("@/services/proposal.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/proposal.service")>()),
  getProposalByUuid: vi.fn(async () => ({ uuid: "pr", projectUuid: "p", status: "draft" })),
  submitProposal: mockSubmit,
}));

import { ProposalValidationError } from "@/services/proposal.service";
import { submitProposalAction } from "../actions";

describe("submitProposalAction with an open question round", () => {
  beforeEach(() => { vi.resetAllMocks(); mockInputsAccess.mockResolvedValue(null); });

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

describe("submitProposalAction refused by the checklist", () => {
  beforeEach(() => { vi.resetAllMocks(); mockInputsAccess.mockResolvedValue(null); });
  const elaboration = { id: "E5", level: "error" as const, message: "open", field: "Exports" };

  it("names the design errors only; the checklist shows the rest", async () => {
    mockSubmit.mockRejectedValue(new ProposalValidationError([
      elaboration,
      { id: "E-UI-MARK", level: "error", message: "mark", field: "Exports" },
      { id: "E-DESIGN-CAPTURE", level: "error", message: "capture", field: "Cart" },
      { id: "W5", level: "warning", message: "no description" },
    ]));
    expect(await submitProposalAction("pr")).toEqual({
      success: false,
      error: [
        'Idea "Exports" doesn\'t say whether it includes UI. Set "Includes UI" on the idea.',
        'Frame "Cart" has no captured image yet. Refresh it under Designs.',
      ].join(" · "),
    });
  });

  it("names no idea that was hidden from the person during the submit", async () => {
    const hidden = { success: false, error: "Idea not found" };
    mockInputsAccess.mockResolvedValueOnce(null).mockResolvedValueOnce(hidden);
    mockSubmit.mockRejectedValue(new ProposalValidationError([{ id: "E-UI-MARK", level: "error", message: "mark", field: "Exports" }]));
    expect(await submitProposalAction("pr")).toEqual(hidden);
    // A second auth object: access is cached per object.
    expect(mockInputsAccess.mock.calls[1][0]).not.toBe(mockInputsAccess.mock.calls[0][0]);
  });

  it("keeps the generic message when no design error is among them", async () => {
    mockSubmit.mockRejectedValue(new ProposalValidationError([elaboration, { id: "I-DESIGN-WAIVED", level: "info", message: "waived" }]));
    expect(await submitProposalAction("pr")).toEqual({ success: false, error: "Failed to submit proposal" });
  });
});
