import { getReviewStatusAction } from "@/app/(dashboard)/projects/review-status-actions";

/** What the approve and verify dialogs say about the review of the current version. */
export type ReviewNoticeKind = "selfReview" | "unknownAuthor" | "noPass" | "loadFailed";

/** Null when no warning applies. */
export async function loadReviewNotice(
  targetType: "task" | "proposal",
  targetUuid: string,
): Promise<ReviewNoticeKind | null> {
  const result = await getReviewStatusAction(targetType, targetUuid).catch(() => null);
  if (!result?.success) return "loadFailed";
  if (!result.reviewWarning) return null;
  if (result.reviewWarning.code === "self_pass_only") return "selfReview";
  // The code is also no_current_pass when a PASS exists whose author of the work is unknown.
  return result.state === "self_pass_only" ? "unknownAuthor" : "noPass";
}
