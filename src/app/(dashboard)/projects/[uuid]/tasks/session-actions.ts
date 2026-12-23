"use server";

import { redirect } from "next/navigation";
import { getServerAuthContext } from "@/lib/auth-server";
import {
  getSessionsForTask,
  batchGetWorkerCountsForTasks,
  type TaskSessionInfo,
} from "@/services/session.service";
import logger from "@/lib/logger";
import { INVALID_ARGS, isIdList } from "@/lib/action-args";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";

export async function getTaskSessionsAction(taskUuid: string): Promise<{
  success: boolean;
  data?: TaskSessionInfo[];
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    redirect("/login");
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "viewer");
  if (denied) return denied;

  try {
    const sessions = await getSessionsForTask(auth.companyUuid, taskUuid);
    return { success: true, data: sessions };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch task sessions");
    return { success: false, error: "Failed to fetch task sessions" };
  }
}

export async function getBatchWorkerCountsAction(taskUuids: string[]): Promise<{
  success: boolean;
  data?: Record<string, number>;
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    redirect("/login");
  }
  if (!isIdList(taskUuids)) return INVALID_ARGS;
  // Silently drop tasks the caller cannot read (badge counts only).
  const checks = await Promise.all(
    taskUuids.map((uuid) => denyUnlessEntityAccess(auth, "task", uuid, "viewer")),
  );
  const readableTaskUuids = taskUuids.filter((_, i) => !checks[i]);

  try {
    const counts = await batchGetWorkerCountsForTasks(auth.companyUuid, readableTaskUuids);
    return { success: true, data: counts };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch batch worker counts");
    return { success: false, error: "Failed to fetch batch worker counts" };
  }
}

// All cards on a board share a project. Check access once and scope the
// aggregate to that project, including if a task moves after the board read.
export async function getBoardWorkerCountsAction(projectUuid: string, taskUuids: string[]) {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false as const, error: "Unauthorized" };
  if (!projectUuid || typeof projectUuid !== "string" || !Array.isArray(taskUuids)
    || !taskUuids.every((uuid) => typeof uuid === "string")) {
    return { success: false as const, error: "Invalid board task selection" };
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  try {
    const data = await batchGetWorkerCountsForTasks(auth.companyUuid, taskUuids, projectUuid);
    return { success: true as const, data };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch board worker counts");
    return { success: false as const, error: "Failed to fetch board worker counts" };
  }
}
