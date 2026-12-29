import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadReviewNotice, REVIEW_NOTICE_TIMEOUT_MS } from "../review-notice";

const request = vi.fn();

describe("loadReviewNotice", () => {
  beforeEach(() => {
    request.mockReset();
    vi.stubGlobal("fetch", request);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([null, "selfReview", "unknownAuthor", "noPass"])("returns the notice from the read endpoint (%s)", async (notice) => {
    request.mockResolvedValue(Response.json({ success: true, data: notice }));
    expect(await loadReviewNotice("task", "t1")).toBe(notice);
    expect(request).toHaveBeenCalledWith("/api/review-status?targetType=task&targetUuid=t1",
      { signal: expect.any(AbortSignal), cache: "no-store" });
  });

  it("reports a refused read", async () => {
    request.mockResolvedValue(new Response(null, { status: 404 }));
    expect(await loadReviewNotice("task", "t1")).toBe("loadFailed");
  });

  it("reports a failed request instead of throwing", async () => {
    request.mockRejectedValue(new Error("offline"));
    expect(await loadReviewNotice("proposal", "p1")).toBe("loadFailed");
  });

  it("aborts an unfinished response body when the deadline expires", async () => {
    vi.useFakeTimers();
    try {
      request.mockImplementation((_url, { signal }: RequestInit) => Promise.resolve({
        ok: true,
        json: () => new Promise((_resolve, reject) => {
          signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
        }),
      }));

      const notice = loadReviewNotice("task", "t1");
      await vi.advanceTimersByTimeAsync(REVIEW_NOTICE_TIMEOUT_MS);
      await expect(notice).resolves.toBe("loadFailed");
    } finally {
      vi.useRealTimers();
    }
  });
});
