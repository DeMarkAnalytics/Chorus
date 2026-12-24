import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
const answerRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: auth }));
vi.mock("@/services/approval-request.service", () => ({
  answerRequest,
  ApprovalRequestError: class extends Error { constructor(public code: string, message: string) { super(message); } },
}));

import { ApprovalRequestError } from "@/services/approval-request.service";
import { answerApprovalRequestAction } from "../approval-request-actions";

const USER = { type: "user", companyUuid: "c", actorUuid: "u" };

describe("answerApprovalRequestAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.mockResolvedValue(USER);
  });

  it("passes the caller's own auth context to the service", async () => {
    answerRequest.mockResolvedValue({ uuid: "r" });
    expect(await answerApprovalRequestAction("r", "yes", "note")).toEqual({ success: true, data: { uuid: "r" } });
    expect(answerRequest).toHaveBeenCalledWith({ auth: USER, requestUuid: "r", optionId: "yes", note: "note" });
  });

  it("refuses a signed-out caller and malformed arguments before the service", async () => {
    for (const args of [[{ not: "x" }, "a"], ["r", ""], ["r", "a", 5], ["r", "a", "x".repeat(2_001)]]) {
      expect(await answerApprovalRequestAction(...(args as [string, string]))).toMatchObject({ code: "INVALID_ARGS" });
    }
    auth.mockResolvedValue(null);
    expect(await answerApprovalRequestAction("r", "a")).toMatchObject({ code: "UNAUTHORIZED" });
    expect(answerRequest).not.toHaveBeenCalled();
  });

  it("returns the service's code, and FAILED without details for anything else", async () => {
    answerRequest.mockRejectedValueOnce(new ApprovalRequestError("ALREADY_CLOSED", "Already"));
    expect(await answerApprovalRequestAction("r", "a")).toEqual({ success: false, code: "ALREADY_CLOSED", error: "Already" });
    answerRequest.mockRejectedValueOnce(new Error("secret"));
    expect(await answerApprovalRequestAction("r", "a")).toEqual({ success: false, code: "FAILED", error: "Failed to answer the request" });
  });
});
