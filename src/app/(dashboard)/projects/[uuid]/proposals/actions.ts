"use server";

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import {
  listProposals,
  createProposal,
  checkIdeasAssignee,
  type DocumentDraftInput,
  type TaskDraftInput,
} from "@/services/proposal.service";
import logger from "@/lib/logger";
import { INVALID_ARGS, isIdList } from "@/lib/action-args";
import { actionErrorText } from "@/lib/action-error";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";

// Create Proposal
export async function createProposalAction(
  projectUuid: string,
  data: {
    title: string;
    description?: string;
    inputType: "idea" | "document";
    inputUuids: string[];
    documentDrafts?: DocumentDraftInput[];
    taskDrafts?: TaskDraftInput[];
  }
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  if (!data || !isIdList(data.inputUuids ?? [])) return INVALID_ARGS;
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "editor");
  if (denied) return denied;
  if (!["idea", "document"].includes(data.inputType)) return { success: false, error: "Invalid input type" };
  // Inputs are client-supplied: each must be readable by the caller.
  for (const inputUuid of data.inputUuids ?? []) {
    const inputDenied = await denyUnlessEntityAccess(auth, data.inputType, inputUuid, "viewer");
    if (inputDenied) return inputDenied;
  }

  try {
    // Validate required fields
    const title: unknown = data.title ?? "";
    if (typeof title !== "string") return { success: false, error: "Title must be a string" };
    if (title.trim() === "") {
      return { success: false, error: "Title is required" };
    }
    const description: unknown = data.description ?? null;
    if (description !== null && typeof description !== "string") return { success: false, error: "Description must be a string" };
    if (!data.inputUuids || data.inputUuids.length === 0) {
      return { success: false, error: "Input sources are required" };
    }

    // If input type is idea, additional validation is needed
    if (data.inputType === "idea") {
      // Validate if user is the assignee of these Ideas
      const assigneeCheck = await checkIdeasAssignee(
        auth.companyUuid,
        data.inputUuids,
        auth.actorUuid,
        auth.type
      );
      if (!assigneeCheck.valid) {
        return {
          success: false,
          error: "You can only create proposals from ideas assigned to you",
        };
      }

      // Note: Ideas can be reused across multiple Proposals (no availability check blocking)
    }

    const proposal = await createProposal({
      companyUuid: auth.companyUuid,
      projectUuid,
      title: title.trim(),
      description: description?.trim() || null,
      inputType: data.inputType,
      inputUuids: data.inputUuids,
      documentDrafts: data.documentDrafts,
      taskDrafts: data.taskDrafts,
      createdByUuid: auth.actorUuid,
      createdByType: "user",
    });

    revalidatePath(`/projects/${projectUuid}/proposals`);

    return { success: true, proposal };
  } catch (error) {
    return { success: false, error: actionErrorText(error, "Failed to create proposal") };
  }
}

/**
 * Fetch proposals for client-side refetch (SSE-driven updates).
 */
export async function fetchProposalsAction(projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false as const, error: "Unauthorized" };
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  try {
    const { proposals } = await listProposals({
      companyUuid: auth.companyUuid,
      projectUuid,
      skip: 0,
      take: 1000,
    });
    return { success: true as const, data: proposals };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch proposals");
    return { success: false as const, error: "Failed to fetch proposals" };
  }
}
