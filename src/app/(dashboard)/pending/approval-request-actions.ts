"use server";

import logger from "@/lib/logger";
import { areIds, isBoundedString } from "@/lib/action-args";
import { getServerAuthContext } from "@/lib/auth-server";
import { denyUnlessEntityAccess } from "@/lib/project-access-action";
import { answerRequest, ApprovalRequestError, getClosedRequest, listForViewer } from "@/services/approval-request.service";
import {
  APPROVAL_LIMITS,
  isApprovalTargetType,
  type ApprovalRequestActionErrorCode,
  type ApprovalRequestForPage,
  type ApprovalRequestForViewer,
  type ApprovalTargetType,
  type ClosedApprovalRequest,
} from "@/types/approval-request";

// `error` is English for logs; clients translate `code`. ALREADY_CLOSED is not a failure: `closed`
// says how the request closed, and is left out when that could not be read.
export type AnswerApprovalRequestResult =
  | { success: true; data: ApprovalRequestForPage }
  | { success: false; code: ApprovalRequestActionErrorCode; error: string; closed?: ClosedApprovalRequest };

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
    if (error instanceof ApprovalRequestError) {
      const failure = { success: false as const, code: error.code, error: error.message };
      if (error.code !== "ALREADY_CLOSED") return failure;
      const closed = await getClosedRequest(auth, requestUuid).catch((err: unknown) => {
        logger.warn({ err, requestUuid }, "Failed to read how the approval request closed");
        return null;
      });
      return closed ? { ...failure, closed } : failure;
    }
    logger.error({ err: error, requestUuid }, "Failed to answer approval request");
    return { success: false, code: "FAILED", error: "Failed to answer the request" };
  }
}

export type ApprovalRequestsResult =
  | { success: true; data: ApprovalRequestForViewer[] }
  | { success: false; code: ApprovalRequestActionErrorCode; error: string };

/** The requests on an item the caller can open, newest first, with what the caller may do. */
export async function getApprovalRequestsAction(
  targetType: ApprovalTargetType,
  targetUuid: string,
): Promise<ApprovalRequestsResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, code: "UNAUTHORIZED", error: "Unauthorized" };
  if (!isApprovalTargetType(targetType) || !areIds(targetUuid)) {
    return { success: false, code: "INVALID_ARGS", error: "Invalid arguments" };
  }
  // A hidden item and a missing one give the same answer.
  const denied = await denyUnlessEntityAccess(auth, targetType, targetUuid, "viewer");
  if (denied) return { success: false, code: "NOT_FOUND", error: "Item not found" };
  try {
    return { success: true, data: await listForViewer(auth, { targetType, targetUuid }) };
  } catch (error) {
    // The service checks again on its own read of the item: it may have moved since the check above.
    if (error instanceof ApprovalRequestError) return { success: false, code: error.code, error: error.message };
    logger.error({ err: error, targetType, targetUuid }, "Failed to load approval requests");
    return { success: false, code: "FAILED", error: "Failed to load the requests" };
  }
}
