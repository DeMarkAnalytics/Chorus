"use server";

import { getServerAuthContext } from "@/lib/auth-server";
import { getTaskVerifier, listActivitiesWithActorNames, type ActivityResponse, type TaskVerifier } from "@/services/activity.service";
import { getTaskByUuid } from "@/services/task.service";
import logger from "@/lib/logger";
import { denyUnlessEntityAccess } from "@/lib/project-access-action";

export async function getTaskActivitiesAction(
  taskUuid: string
): Promise<{ activities: ActivityResponse[]; total: number; verifier?: TaskVerifier | null }> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { activities: [], total: 0 };
  }
  if (await denyUnlessEntityAccess(auth, "task", taskUuid, "viewer")) {
    return { activities: [], total: 0 };
  }

  try {
    // Validate task exists
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { activities: [], total: 0 };
    }

    const [verifier, list] = await Promise.all([
      task.status === "done" ? getTaskVerifier(auth.companyUuid, taskUuid) : null,
      listActivitiesWithActorNames({
        companyUuid: auth.companyUuid,
        projectUuid: task.projectUuid,
        targetType: "task",
        targetUuid: taskUuid,
        skip: 0,
        take: 50,
        viewer: auth,
      }),
    ]);
    return { ...list, verifier };
  } catch (error) {
    logger.error({ err: error }, "Failed to get task activities");
    return { activities: [], total: 0 };
  }
}
