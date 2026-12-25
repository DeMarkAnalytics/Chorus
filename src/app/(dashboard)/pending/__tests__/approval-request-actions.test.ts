import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
const answerRequest = vi.hoisted(() => vi.fn());
const listForViewer = vi.hoisted(() => vi.fn());
const getClosedRequest = vi.hoisted(() => vi.fn());
const denyUnlessEntityAccess = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: auth }));
vi.mock("@/lib/project-access-action", () => ({ denyUnlessEntityAccess }));
vi.mock("@/services/approval-request.service", () => ({
  answerRequest,
  listForViewer,
  getClosedRequest,
  ApprovalRequestError: class extends Error { constructor(public code: string, message: string) { super(message); } },
}));

import { ApprovalRequestError } from "@/services/approval-request.service";
import { answerApprovalRequestAction, getApprovalRequestsAction } from "../approval-request-actions";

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
    answerRequest.mockRejectedValueOnce(new ApprovalRequestError("TARGET_CLOSED", "Closed"));
    expect(await answerApprovalRequestAction("r", "a")).toEqual({ success: false, code: "TARGET_CLOSED", error: "Closed" });
    expect(getClosedRequest).not.toHaveBeenCalled();
    answerRequest.mockRejectedValueOnce(new Error("secret"));
    expect(await answerApprovalRequestAction("r", "a")).toEqual({ success: false, code: "FAILED", error: "Failed to answer the request" });
  });
});

describe("answerApprovalRequestAction on a request that is closed already", () => {
  const already = { success: false, code: "ALREADY_CLOSED", error: "Already" };
  beforeEach(() => {
    vi.clearAllMocks();
    auth.mockResolvedValue(USER);
    answerRequest.mockRejectedValue(new ApprovalRequestError("ALREADY_CLOSED", "Already"));
  });

  it("returns how it closed, read as the caller", async () => {
    const closed = { request: { uuid: "r", status: "answered" }, answeredByCaller: true };
    getClosedRequest.mockResolvedValue(closed);
    expect(await answerApprovalRequestAction("r", "a")).toEqual({ ...already, closed });
    expect(getClosedRequest).toHaveBeenCalledExactlyOnceWith(USER, "r");
  });

  it("still says it is closed when that cannot be read", async () => {
    getClosedRequest.mockResolvedValueOnce(null);
    expect(await answerApprovalRequestAction("r", "a")).toEqual(already);
    getClosedRequest.mockRejectedValueOnce(new Error("secret"));
    expect(await answerApprovalRequestAction("r", "a")).toEqual(already);
  });
});

describe("getApprovalRequestsAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.mockResolvedValue(USER);
    denyUnlessEntityAccess.mockResolvedValue(null);
  });

  it("checks view access to the item, then lists its requests for the caller", async () => {
    listForViewer.mockResolvedValue([{ uuid: "r", canAnswer: true }]);
    expect(await getApprovalRequestsAction("document", "d1")).toEqual({ success: true, data: [{ uuid: "r", canAnswer: true }] });
    expect(denyUnlessEntityAccess).toHaveBeenCalledWith(USER, "document", "d1", "viewer");
    expect(listForViewer).toHaveBeenCalledWith(USER, { targetType: "document", targetUuid: "d1" });
  });

  it("refuses a signed-out caller, an unknown item type and a malformed ID before any lookup", async () => {
    for (const args of [["comment", "c1"], ["task", ""], ["task", { in: ["t1"] }], [undefined, "t1"]]) {
      expect(await getApprovalRequestsAction(...(args as ["task", string]))).toMatchObject({ success: false, code: "INVALID_ARGS" });
    }
    auth.mockResolvedValue(null);
    expect(await getApprovalRequestsAction("task", "t1")).toMatchObject({ success: false, code: "UNAUTHORIZED" });
    expect(denyUnlessEntityAccess).not.toHaveBeenCalled();
    expect(listForViewer).not.toHaveBeenCalled();
  });

  it("gives the same answer for an item the caller cannot open and one that does not exist", async () => {
    const replies = [];
    for (const error of ["Task not found", "Access denied"]) {
      denyUnlessEntityAccess.mockResolvedValueOnce({ success: false, error });
      replies.push(await getApprovalRequestsAction("task", "t1"));
    }
    expect(replies[0]).toEqual({ success: false, code: "NOT_FOUND", error: "Item not found" });
    expect(replies[1]).toEqual(replies[0]);
    expect(listForViewer).not.toHaveBeenCalled();
  });

  it("gives that same answer when the service finds the item hidden on its own read", async () => {
    // The item moved to a project the caller cannot see after the first check passed.
    listForViewer.mockRejectedValue(new ApprovalRequestError("NOT_FOUND", "Item not found"));
    expect(await getApprovalRequestsAction("task", "t1")).toEqual({ success: false, code: "NOT_FOUND", error: "Item not found" });
  });

  it("returns FAILED without details when the list cannot be read", async () => {
    listForViewer.mockRejectedValue(new Error("secret"));
    expect(await getApprovalRequestsAction("idea", "i1")).toEqual({ success: false, code: "FAILED", error: "Failed to load the requests" });
  });
});
