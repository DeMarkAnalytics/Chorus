"use server";

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import { markAcceptanceCriteria, reportCriteriaSelfCheck, resetAcceptanceCriterion, getTaskByUuid } from "@/services/task.service";
import logger from "@/lib/logger";
import { areIds, INVALID_ARGS } from "@/lib/action-args";
import { denyUnlessEntityAccess } from "@/lib/project-access-action";
import { ApiError } from "@/lib/api-handler";

function refuseCriteriaWrite(error: unknown, message: string) {
  if (error instanceof ApiError && error.code === "CONFLICT") {
    return { success: false, error: message, reason: "statusChanged" as const };
  }
  logger.error({ err: error }, message);
  return { success: false, error: message };
}

export async function markCriteriaAction(
  taskUuid: string,
  criteria: Array<{ uuid: string; status: "passed" | "failed"; evidence?: string }>,
  /** The status the caller shows. The write is refused if the task has left it. */
  expectedStatus?: string,
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }

  // Only users (admins) can verify criteria
  if (auth.type !== "user" && auth.type !== "super_admin") {
    return { success: false, error: "Only users can verify acceptance criteria" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    const result = await markAcceptanceCriteria(
      auth.companyUuid,
      taskUuid,
      criteria,
      { type: auth.type, actorUuid: auth.actorUuid },
      expectedStatus ?? task.status,
    );

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true, data: result };
  } catch (error) {
    return refuseCriteriaWrite(error, "Failed to mark acceptance criteria");
  }
}

export async function resetCriterionAction(
  taskUuid: string,
  criterionUuid: string,
  /** The status the caller shows. The write is refused if the task has left it. */
  expectedStatus?: string,
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }

  if (auth.type !== "user" && auth.type !== "super_admin") {
    return { success: false, error: "Only users can reset acceptance criteria" };
  }
  if (!areIds(criterionUuid)) return INVALID_ARGS;
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    await resetAcceptanceCriterion(auth.companyUuid, taskUuid, criterionUuid, expectedStatus ?? task.status);

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true };
  } catch (error) {
    return refuseCriteriaWrite(error, "Failed to reset acceptance criterion");
  }
}

export async function selfCheckCriteriaAction(
  taskUuid: string,
  criteria: Array<{ uuid: string; devStatus: "passed" | "failed"; devEvidence?: string }>,
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    const result = await reportCriteriaSelfCheck(
      auth.companyUuid,
      taskUuid,
      criteria,
      { type: auth.type, actorUuid: auth.actorUuid },
    );

    revalidatePath(`/projects/${task.projectUuid}/tasks/${taskUuid}`);
    revalidatePath(`/projects/${task.projectUuid}/tasks`);

    return { success: true, data: result };
  } catch (error) {
    logger.error({ err: error }, "Failed to self-check acceptance criteria");
    return { success: false, error: "Failed to self-check acceptance criteria" };
  }
}
