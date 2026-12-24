"use server";

import logger from "@/lib/logger";
import { areIds, isBoundedString } from "@/lib/action-args";
import { getServerAuthContext } from "@/lib/auth-server";
import { answerRequest, ApprovalRequestError } from "@/services/approval-request.service";
import {
  APPROVAL_LIMITS,
  type ApprovalRequestActionErrorCode,
  type ApprovalRequestView,
} from "@/types/approval-request";

// `error` is English for logs; clients translate `code`. ALREADY_CLOSED means reload, not failure.
export type AnswerApprovalRequestResult =
  | { success: true; data: ApprovalRequestView }
  | { success: false; code: ApprovalRequestActionErrorCode; error: string };

/** The only way to answer an approval request. `answerRequest` checks who may. */
export async function answerApprovalRequestAction(
  requestUuid: string,
  optionId: string,
  note?: string,
): Promise<AnswerApprovalRequestResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, code: "UNAUTHORIZED", error: "Unauthorized" };
  if (!areIds(requestUuid, optionId) || (note !== undefined && !isBoundedString(note, APPROVAL_LIMITS.note))) {
    return { success: false, code: "INVALID_ARGS", error: "Invalid arguments" };
  }
  try {
    return { success: true, data: await answerRequest({ auth, requestUuid, optionId, note }) };
  } catch (error) {
    if (error instanceof ApprovalRequestError) return { success: false, code: error.code, error: error.message };
    logger.error({ err: error, requestUuid }, "Failed to answer approval request");
    return { success: false, code: "FAILED", error: "Failed to answer the request" };
  }
}
