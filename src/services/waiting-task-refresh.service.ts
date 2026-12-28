// Refreshes the tasks in other projects that show a changed task as the one they wait for.

import { eventBus } from "@/lib/event-bus";
import type { prisma } from "@/lib/prisma";

/**
 * Finds the tasks in other projects that depend on `taskUuids`. Call it in the transaction that changes those tasks,
 * with their rows locked and before their dependencies are removed. Call the result after the commit.
 */
export async function prepareWaitingTaskRefresh(
  tx: Pick<typeof prisma, "taskDependency">,
  companyUuid: string,
  taskUuids: string[],
): Promise<() => void> {
  if (taskUuids.length === 0) return () => {};
  const links = await tx.taskDependency.findMany({
    where: { dependsOnUuid: { in: taskUuids }, task: { companyUuid } },
    select: { task: { select: { uuid: true, projectUuid: true } }, dependsOn: { select: { projectUuid: true } } },
  });
  // By the project of the changed task, then by waiting task: one task can wait for several of the changed ones.
  const waiting = new Map<string, Map<string, { uuid: string; projectUuid: string }>>();
  for (const { task, dependsOn } of links) {
    // Prisma reads the tasks in a second query, so one deleted in between is null here, despite its type.
    if (!task || task.projectUuid === dependsOn.projectUuid) continue;
    const tasks = waiting.get(dependsOn.projectUuid) ?? new Map();
    waiting.set(dependsOn.projectUuid, tasks.set(task.uuid, task));
  }
  return () => {
    for (const [projectUuid, tasks] of waiting) {
      eventBus.emitDependencyChanged({ companyUuid, projectUuid, waitingTasks: [...tasks.values()] });
    }
  };
}
