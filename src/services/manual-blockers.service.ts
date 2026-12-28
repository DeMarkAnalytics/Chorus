// src/services/manual-blockers.service.ts
// The blocked flag of the tasks of a queue, as a blocker.

import { prisma } from "@/lib/prisma";
import type { TaskBlock } from "@/lib/task-block";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import { formatTaskBlock, taskBlockActors, type TaskBlockFields } from "@/services/task-block-fields";

export type ManualBlocker =
  | { kind: "manual_block"; block: TaskBlock }
  /** For a task the viewer cannot see. */
  | { kind: "manual_block" };

/**
 * The blocked flag of each flagged task, as one blocker. A task without a flag is not in the map.
 * A task outside `visibleProjects` gets the kind alone. The names of all flags are read together.
 */
export async function getManualBlockers(
  companyUuid: string,
  tasks: (TaskBlockFields & { uuid: string; projectUuid: string })[],
  visibleProjects: ReadonlySet<string>,
): Promise<Map<string, ManualBlocker[]>> {
  const flagged = tasks.filter((task) => task.blockedAt);
  const isShown = (task: { projectUuid: string }) => visibleProjects.has(task.projectUuid);
  const names = await batchResolveActorIdentities(companyUuid, flagged.filter(isShown).flatMap(taskBlockActors), false, prisma, true);
  return new Map(flagged.map((task) => {
    const block = isShown(task) ? formatTaskBlock(task, names) : null;
    return [task.uuid, [block ? { kind: "manual_block", block } : { kind: "manual_block" }]];
  }));
}
