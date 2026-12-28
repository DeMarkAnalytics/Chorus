// Refreshes the tasks in other projects that show a changed task as the one they wait for.

import { eventBus } from "@/lib/event-bus";
import type { prisma } from "@/lib/prisma";

/**
 * Finds the tasks in other projects that depend on `taskUuids`, which are all in `projectUuid`. Read them in the
 * transaction that changes the tasks, before their dependencies are removed. Call the result after the commit.
 */
export async function prepareWaitingTaskRefresh(
  tx: Pick<typeof prisma, "taskDependency">,
  { companyUuid, projectUuid }: { companyUuid: string; projectUuid: string },
  taskUuids: string[],
): Promise<() => void> {
  if (taskUuids.length === 0) return () => {};
  const rows = await tx.taskDependency.findMany({
    where: { dependsOnUuid: { in: taskUuids }, task: { companyUuid, projectUuid: { not: projectUuid } } },
    select: { task: { select: { uuid: true, projectUuid: true } } },
  });
  if (rows.length === 0) return () => {};
  // One task can wait for several of the changed ones.
  const waitingTasks = [...new Map(rows.map(({ task }) => [task.uuid, task])).values()];
  return () => eventBus.emitDependencyChanged({ companyUuid, projectUuid, waitingTasks });
}
