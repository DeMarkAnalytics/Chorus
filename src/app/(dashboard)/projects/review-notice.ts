import type { ApiResponse } from "@/lib/api-response";

/** What the approve and verify dialogs say about the review of the current version. */
export type ReviewNoticeKind = "selfReview" | "unknownAuthor" | "noPass" | "loadFailed";

export const REVIEW_NOTICE_TIMEOUT_MS = 5_000;

/** Null when no warning applies. */
export async function loadReviewNotice(
  targetType: "task" | "proposal",
  targetUuid: string,
): Promise<ReviewNoticeKind | null> {
  // A read through the Server Action queue could hold up Confirm and other writes.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REVIEW_NOTICE_TIMEOUT_MS);
  try {
    const query = new URLSearchParams({ targetType, targetUuid });
    const response = await fetch(`/api/review-status?${query}`, { signal: controller.signal, cache: "no-store" });
    if (!response.ok) return "loadFailed";
    const result: ApiResponse<ReviewNoticeKind | null> = await response.json();
    return result.success ? result.data : "loadFailed";
  } catch {
    return "loadFailed";
  } finally {
    clearTimeout(timer);
  }
}
