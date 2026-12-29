"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { getServerAuthContext } from "@/lib/auth-server";
import { listBoardTasks, type BoardScope, listTasks, updateTask, forceUpdateTask, getTaskByUuid, getProjectTaskDependencies, DESIGN_TASK_STAYS_FINISHED_MESSAGE } from "@/services/task.service";
import logger from "@/lib/logger";
import { ApiError } from "@/lib/api-handler";
import { INVALID_ARGS } from "@/lib/action-args";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";
import { OpenQuestionRoundError } from "@/services/question-round-gate";
import { UnmetCriteriaError } from "@/services/unmet-criteria-error";
import { TaskSetWaitingError } from "@/services/task-set-waiting-error";
import { TaskStatusChangedError } from "@/services/edit-conflict-error";
import { TaskStartBlockedError } from "@/services/unresolved-dependencies-error";
import { setWaitingResult } from "./set-waiting-result";

// Map column IDs to task statuses
const columnToStatusMap: Record<string, string> = {
  todo: "open",
  in_progress: "in_progress",
  to_verify: "to_verify",
  done: "done",
};

const uuidSchema = z.guid();
const moveTaskSchema = z.object({
  taskUuid: uuidSchema,
  columnId: z.string(),
  projectUuid: uuidSchema,
  expectedStatus: z.string().optional(),
});
// A forced move skips the dependency check, which only applies to in_progress.
const forceMoveTaskSchema = z.object({
  taskUuid: uuidSchema,
  status: z.literal("in_progress"),
  expectedStatus: z.string().optional(),
});

export async function moveTaskToColumnAction(
  taskUuid: string,
  columnId: string,
  projectUuid: string,
  /** The status the caller shows. The move is refused if the task has left it. */
  expectedStatus?: string
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  if (!moveTaskSchema.safeParse({ taskUuid, columnId, projectUuid, expectedStatus }).success) {
    return INVALID_ARGS;
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    // Verify task exists and belongs to this company and project
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task || task.projectUuid !== projectUuid) {
      return { success: false, error: "Task not found" };
    }

    if (expectedStatus !== undefined && task.status !== expectedStatus) {
      return { success: false, error: "Task status changed", reason: "statusChanged" as const };
    }

    // Get the new status from the column
    const newStatus = columnToStatusMap[columnId];
    if (!newStatus) {
      return { success: false, error: "Invalid column" };
    }

    if (columnId === "todo" && (task.status === "open" || task.status === "assigned")) {
      return { success: true };
    }

    // Done is only reached by verifying, so any other card dropped there is submitted instead.
    const status = newStatus === "done" && task.status !== "to_verify" ? "to_verify" : newStatus;
    const actor = { actorType: auth.type, actorUuid: auth.actorUuid, auth };
    const updated = columnId === "todo"
      ? await updateTask(taskUuid, { status }, actor, task.status, { moveToTodo: true })
      : await updateTask(taskUuid, { status }, actor, task.status);

    revalidatePath(`/projects/${projectUuid}/tasks`);
    return {
      success: true,
      ...(updated?.needsAssignee && { needsAssignee: true }),
      ...(updated?.openItemsPreserved && { openItemsPreserved: true }),
    };
  } catch (error) {
    if (error instanceof OpenQuestionRoundError) return { success: false, error: error.message, openRoundNumber: error.roundNumber };
    if (error instanceof TaskSetWaitingError) return setWaitingResult(auth, taskUuid, error);
    if (error instanceof TaskStartBlockedError) {
      return { success: false, error: error.message, blocked: true, blockers: error.blockers, ...(error.block && { block: error.block }) };
    }
    if (error instanceof UnmetCriteriaError) {
      return { success: false, error: error.message, gateBlocked: true, unresolvedCriteria: error.unresolvedCriteria };
    }
    if (error instanceof ApiError && error.code === "MISSING_ACCEPTANCE_CRITERIA") {
      const t = await getTranslations("acceptanceCriteria");
      return { success: false, error: t("atLeastOneRequired") };
    }
    if (error instanceof TaskStatusChangedError) {
      return { success: false, error: error.message, reason: "statusChanged" as const };
    }
    if (error instanceof ApiError && error.code === "CONFLICT") {
      const t = await getTranslations("common");
      return { success: false, error: t("genericError"), refreshBoard: true as const };
    }
    if (error instanceof ApiError && error.code === "INVALID_STATUS_TRANSITION") {
      if (error.message !== DESIGN_TASK_STAYS_FINISHED_MESSAGE) return { success: false, error: error.message };
      return { success: false, error: error.message, reason: "designTaskStaysFinished" as const };
    }
    logger.error({ err: error }, "Failed to move task");
    return { success: false, error: "Failed to move task" };
  }
}

export async function forceMoveTaskToColumnAction(
  taskUuid: string,
  status: string,
  expectedStatus?: string,
) {
  const auth = await getServerAuthContext();
  if (!auth || auth.type !== "user") {
    return { success: false, error: "Unauthorized" };
  }
  if (!forceMoveTaskSchema.safeParse({ taskUuid, status, expectedStatus }).success) {
    return INVALID_ARGS;
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    if (expectedStatus !== undefined && task.status !== expectedStatus) {
      return { success: false, error: "Task status changed", reason: "statusChanged" as const };
    }

    const updated = await forceUpdateTask(taskUuid, { status }, { actorType: auth.type, actorUuid: auth.actorUuid, auth }, task.status);

    return {
      success: true,
      ...(updated?.needsAssignee && { needsAssignee: true }),
      ...(updated?.openItemsPreserved && { openItemsPreserved: true }),
    };
  } catch (error) {
    if (error instanceof TaskSetWaitingError) {
      const t = await getTranslations("tasks");
      return { success: false, error: t("setWaiting", { position: error.refusal.set.position }) };
    }
    if (error instanceof ApiError && error.code === "INVALID_STATUS_TRANSITION") return { success: false, error: error.message };
    if (error instanceof TaskStatusChangedError) {
      return { success: false, error: error.message, reason: "statusChanged" as const };
    }
    if (error instanceof ApiError && error.code === "CONFLICT") return { success: false, error: error.message };
    logger.error({ err: error }, "Failed to force move task");
    return { success: false, error: "Failed to force move task" };
  }
}

export async function fetchTasksAction(projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false as const, error: "Unauthorized" };
  }
  if (!uuidSchema.safeParse(projectUuid).success) {
    return INVALID_ARGS;
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  try {
    const { tasks } = await listTasks({
      companyUuid: auth.companyUuid,
      projectUuid,
      skip: 0,
      take: 1000,
      viewer: auth,
    });
    return { success: true as const, data: tasks };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch tasks");
    return { success: false as const, error: "Failed to fetch tasks" };
  }
}

const boardScopeSchema = z.object({
  proposalUuids: z.array(z.string()),
  ideaUuid: z.string().nullable(),
}).nullable();

export async function fetchBoardTasksAction(projectUuid: string, scope: BoardScope) {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false as const, error: "Unauthorized" };
  const parsedScope = boardScopeSchema.safeParse(scope);
  if (!uuidSchema.safeParse(projectUuid).success || !parsedScope.success) {
    return { success: false as const, error: "Invalid task scope" };
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  try {
    const data = await listBoardTasks({ companyUuid: auth.companyUuid, projectUuid, scope: parsedScope.data, viewer: auth });
    return { success: true as const, data };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch board tasks");
    return { success: false as const, error: "Failed to fetch board tasks" };
  }
}

export async function getProjectDependenciesAction(projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { nodes: [], edges: [] };
  }
  if (!uuidSchema.safeParse(projectUuid).success || await denyUnlessProjectAccess(auth, projectUuid, "viewer")) {
    return { nodes: [], edges: [] };
  }

  try {
    return await getProjectTaskDependencies(auth.companyUuid, projectUuid, auth);
  } catch (error) {
    logger.error({ err: error }, "Failed to get project dependencies");
    return { nodes: [], edges: [] };
  }
}
