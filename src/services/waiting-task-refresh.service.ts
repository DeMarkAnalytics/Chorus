// Refreshes the tasks in other projects that show a changed task as the one they wait for.

import { eventBus } from "@/lib/event-bus";
import type { prisma } from "@/lib/prisma";

/**
 * Finds the tasks in other projects that depend on `taskUuids`, which are all in `projectUuid`. Read them in the
 * transaction that changes the tasks, before their dependencies are removed. Call the result after the commit.
 */
export async function prepareWaitingTaskRefresh(
  tx: Pick<typeof prisma, "task">,
  { companyUuid, projectUuid }: { companyUuid: string; projectUuid: string },
  taskUuids: string[],
): Promise<() => void> {
  if (taskUuids.length === 0) return () => {};
  const waitingTasks = await tx.task.findMany({
    where: { companyUuid, projectUuid: { not: projectUuid }, dependsOn: { some: { dependsOnUuid: { in: taskUuids } } } },
    select: { uuid: true, projectUuid: true },
  });
  if (waitingTasks.length === 0) return () => {};
  return () => eventBus.emitDependencyChanged({ companyUuid, projectUuid, waitingTasks });
}
