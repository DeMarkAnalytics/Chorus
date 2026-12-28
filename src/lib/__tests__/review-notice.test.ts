import { beforeEach, describe, expect, it, vi } from "vitest";

const status = vi.hoisted(() => vi.fn());
vi.mock("@/app/(dashboard)/projects/review-status-actions", () => ({ getReviewStatusAction: status }));

import { loadReviewNotice } from "../review-notice";

const warning = (code: string) => ({ reviewWarning: { code, message: "" } });

describe("loadReviewNotice", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["an independent PASS", { success: true, applies: true, state: "independent_pass" }, null],
    ["a project without a reviewer", { success: true, applies: false, state: "no_current_pass" }, null],
    ["only a self-review", { success: true, applies: true, state: "self_pass_only", ...warning("self_pass_only") }, "selfReview"],
    ["a PASS on work of an unknown author", { success: true, applies: true, state: "self_pass_only", ...warning("no_current_pass") }, "unknownAuthor"],
    ["no current PASS", { success: true, applies: true, state: "no_current_pass", ...warning("no_current_pass") }, "noPass"],
    ["a refused read", { success: false }, "loadFailed"],
  ])("maps %s", async (_name, result, notice) => {
    status.mockResolvedValue(result);
    expect(await loadReviewNotice("task", "t1")).toBe(notice);
    expect(status).toHaveBeenCalledWith("task", "t1");
  });

  it("reports a failed request instead of throwing", async () => {
    status.mockRejectedValue(new Error("offline"));
    expect(await loadReviewNotice("proposal", "p1")).toBe("loadFailed");
  });
});
