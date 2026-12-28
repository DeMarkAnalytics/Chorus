import type { ReviewNoticeKind } from "@/app/(dashboard)/projects/review-notice";
import { areIds } from "@/lib/action-args";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { ProjectNotFoundError } from "@/services/project-access.service";
import { getReviewStatusForDialog } from "@/services/review-status.service";

export const GET = withErrorHandler(async (request) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();

  const { searchParams } = request.nextUrl;
  const targetType = searchParams.get("targetType");
  const targetUuid = searchParams.get("targetUuid");
  if ((targetType !== "task" && targetType !== "proposal") || !targetUuid || !areIds(targetUuid)) {
    return errors.badRequest("Invalid review target");
  }
  const denied = checkAgentPermission(auth, targetType === "task" ? "task:read" : "proposal:read");
  if (denied) return denied;

  // This read checks access to the target's project in the same transaction.
  try {
    const { status, warningCode } = await getReviewStatusForDialog(auth, { targetType, targetUuid });
    if (!warningCode) return success<ReviewNoticeKind | null>(null);
    if (warningCode === "self_pass_only") return success<ReviewNoticeKind>("selfReview");
    // The generic warning also covers a PASS whose author of the work is unknown.
    return success<ReviewNoticeKind>(status.state === "self_pass_only" ? "unknownAuthor" : "noPass");
  } catch (error) {
    if (error instanceof ProjectNotFoundError) return errors.notFound("Review target");
    throw error;
  }
});
