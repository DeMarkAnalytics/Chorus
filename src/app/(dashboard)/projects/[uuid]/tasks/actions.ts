"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import { listBoardTasks, type BoardScope, listTasks, updateTask, getTaskByUuid, getProjectTaskDependencies, checkDependenciesResolved, checkAcceptanceCriteriaGate, DESIGN_TASK_STAYS_FINISHED_MESSAGE } from "@/services/task.service";
import { createActivity } from "@/services/activity.service";
import logger from "@/lib/logger";
import { ApiError } from "@/lib/api-handler";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";
import { OpenQuestionRoundError } from "@/services/question-round-gate";

// Map column IDs to task statuses
const columnToStatusMap: Record<string, string> = {
  todo: "open",
  in_progress: "in_progress",
  to_verify: "to_verify",
  done: "done",
};

// Server action arguments are untyped at runtime.
const uuidSchema = z.guid();
const moveTaskSchema = z.object({
  taskUuid: uuidSchema,
  columnId: z.string(),
  projectUuid: uuidSchema,
  expectedStatus: z.string().optional(),
});
const forceMoveTaskSchema = z.object({ taskUuid: uuidSchema, status: z.string() });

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
    return { success: false, error: "Invalid input" };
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

    // Dependency check when moving to in_progress
    if (newStatus === "in_progress") {
      const depResult = await checkDependenciesResolved(auth.companyUuid, taskUuid);
      if (!depResult.resolved) {
        return { success: false, error: "Dependencies not resolved", blocked: true, blockers: depResult.blockers };
      }
    }

    // Don't allow moving to done directly for non-verified tasks
    // Done column should only be reached through verify action
    if (newStatus === "done" && task.status !== "to_verify") {
      // When dragging to done column, set to_verify instead
      await updateTask(taskUuid, { status: "to_verify" }, { actorType: auth.type, actorUuid: auth.actorUuid }, task.status);
    } else if (newStatus === "done" && task.status === "to_verify") {
      // If task is in to_verify and dragged to done, verify it
      const gate = await checkAcceptanceCriteriaGate(auth.companyUuid, taskUuid);
      if (!gate.allowed) {
        return { success: false, error: gate.reason || "Not all required acceptance criteria are passed", gateBlocked: true, unresolvedCriteria: gate.unresolvedCriteria || [] };
      }
      await updateTask(taskUuid, { status: "done" }, { actorType: auth.type, actorUuid: auth.actorUuid }, task.status);
    } else {
      await updateTask(taskUuid, { status: newStatus }, { actorType: auth.type, actorUuid: auth.actorUuid }, task.status);
    }

    revalidatePath(`/projects/${projectUuid}/tasks`);
    return { success: true };
  } catch (error) {
    if (error instanceof OpenQuestionRoundError) return { success: false, error: error.message, openRoundNumber: error.roundNumber };
    if (error instanceof ApiError && error.code === "CONFLICT") {
      return { success: false, error: "Failed to move task", reason: "statusChanged" as const };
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
  status: string
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  if (!forceMoveTaskSchema.safeParse({ taskUuid, status }).success) {
    return { success: false, error: "Invalid input" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    await updateTask(taskUuid, { status }, { actorType: auth.type, actorUuid: auth.actorUuid }, task.status);

    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: task.projectUuid,
      targetType: "task",
      targetUuid: task.uuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      action: "force_status_change",
      value: JSON.stringify({
        from: task.status,
        to: status,
      }),
    });

    return { success: true };
  } catch (error) {
    if (error instanceof ApiError && error.code === "INVALID_STATUS_TRANSITION") return { success: false, error: error.message };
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
    return { success: false as const, error: "Invalid input" };
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  try {
    const { tasks } = await listTasks({
      companyUuid: auth.companyUuid,
      projectUuid,
      skip: 0,
      take: 1000,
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
  if (typeof projectUuid !== "string" || !parsedScope.success) {
    return { success: false as const, error: "Invalid task scope" };
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  try {
    const data = await listBoardTasks({ companyUuid: auth.companyUuid, projectUuid, scope: parsedScope.data });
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
    return await getProjectTaskDependencies(auth.companyUuid, projectUuid);
  } catch (error) {
    logger.error({ err: error }, "Failed to get project dependencies");
    return { nodes: [], edges: [] };
  }
}
