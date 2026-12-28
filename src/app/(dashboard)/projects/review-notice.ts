import { getReviewStatusAction } from "./review-status-actions";

/** What the approve and verify dialogs say about the review of the current version. */
export type ReviewNoticeKind = "selfReview" | "unknownAuthor" | "noPass" | "loadFailed";

export const REVIEW_NOTICE_TIMEOUT_MS = 5_000;

/** Null when no warning applies. */
export async function loadReviewNotice(
  targetType: "task" | "proposal",
  targetUuid: string,
): Promise<ReviewNoticeKind | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), REVIEW_NOTICE_TIMEOUT_MS);
  });
  const result = await Promise.race([getReviewStatusAction(targetType, targetUuid), timeout])
    .catch(() => null)
    .finally(() => clearTimeout(timer));
  if (!result?.success) return "loadFailed";
  if (!result.reviewWarning) return null;
  if (result.reviewWarning.code === "self_pass_only") return "selfReview";
  // The code is also no_current_pass when a PASS exists whose author of the work is unknown.
  return result.state === "self_pass_only" ? "unknownAuthor" : "noPass";
}
