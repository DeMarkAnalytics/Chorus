"use server";

import { getTranslations } from "next-intl/server";
import { areIds, INVALID_ARGS } from "@/lib/action-args";
import { getServerAuthContext } from "@/lib/auth-server";
import logger from "@/lib/logger";
import { getReviewStatusForDialog } from "@/services/review-status.service";

export async function getReviewStatusAction(targetType: "task" | "proposal", targetUuid: string) {
  if ((targetType !== "task" && targetType !== "proposal") || !areIds(targetUuid)) return INVALID_ARGS;
  const auth = await getServerAuthContext();
  if (!auth) return { success: false as const };

  try {
    const { status, warningCode } = await getReviewStatusForDialog(auth, { targetType, targetUuid });
    const reviewWarning = warningCode
      ? { code: warningCode, message: (await getTranslations("reviewWarnings"))(warningCode) }
      : undefined;
    return { success: true as const, ...status, reviewWarning };
  } catch (err) {
    logger.warn({ err, targetType }, "Failed to load review status");
    return { success: false as const };
  }
}
