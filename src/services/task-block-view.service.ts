// The manual blocks of tasks as the tools, routes and pages show them.
import type { TaskBlock } from "@/lib/task-block";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import { blockPullRequests } from "./pull-request-wait.service";
import type { ResearchDb } from "./research-eligibility.service";
import { formatTaskBlock, taskBlockActors, type TaskBlockFields } from "./task-block-fields";

/** Loads the names and pull requests of all these blocks together. The result gives the block of each task, or null. */
export async function loadTaskBlocks(db: ResearchDb, companyUuid: string, tasks: TaskBlockFields[]): Promise<(task: TaskBlockFields) => TaskBlock | null> {
  if (!tasks.some(({ blockedAt }) => blockedAt)) return () => null;
  const pullRequestUuids = [...new Set(tasks.flatMap(({ blockedPullRequestUuid }) => blockedPullRequestUuid ?? []))];
  const [names, pullRequests] = await Promise.all([
    batchResolveActorIdentities(companyUuid, tasks.flatMap(taskBlockActors), false, db, true),
    blockPullRequests(db, companyUuid, pullRequestUuids),
  ]);
  return (task) => formatTaskBlock(task, names, pullRequests);
}
