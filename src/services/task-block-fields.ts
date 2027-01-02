import type { Task } from "@/generated/prisma/client";
import type { TaskBlock, TaskBlockActor, TaskBlockPullRequest } from "@/lib/task-block";
import type { ActorIdentityMap } from "@/lib/uuid-resolver";

export const CLEAR_TASK_BLOCK = {
  blockedReason: null,
  blockedAt: null,
  blockedByType: null,
  blockedByUuid: null,
  blockedWaitingType: null,
  blockedWaitingUuid: null,
  blockedUntil: null,
  blockedPullRequestUuid: null,
  blockedPullRequestToldAt: null,
} as const;

export type TaskBlockFields = Partial<Pick<Task, keyof typeof CLEAR_TASK_BLOCK>>;

export const taskBlockSelect = {
  blockedReason: true,
  blockedAt: true,
  blockedByType: true,
  blockedByUuid: true,
  blockedWaitingType: true,
  blockedWaitingUuid: true,
  blockedUntil: true,
  blockedPullRequestUuid: true,
  blockedPullRequestToldAt: true,
} as const;

export function taskBlockActors(task: TaskBlockFields): Array<{ type: string; uuid: string }> {
  if (!task.blockedAt) return [];
  const actors = [];
  if (task.blockedByType && task.blockedByUuid) actors.push({ type: task.blockedByType, uuid: task.blockedByUuid });
  if (task.blockedWaitingType && task.blockedWaitingUuid) actors.push({ type: task.blockedWaitingType, uuid: task.blockedWaitingUuid });
  return actors;
}

export function formatTaskBlock(
  task: TaskBlockFields, identities: ActorIdentityMap, pullRequests: ReadonlyMap<string, TaskBlockPullRequest>,
): TaskBlock | null {
  if (!task.blockedAt) return null;
  function actor(type: string | null | undefined, uuid: string | null | undefined): TaskBlockActor | null {
    if ((type !== "user" && type !== "agent") || !uuid) return null;
    const identity = identities.get(`${type}:${uuid}`);
    return identity ? { type, uuid, name: identity.name, avatarSeed: identity.avatarSeed } : null;
  }
  const waitingOn = actor(task.blockedWaitingType, task.blockedWaitingUuid);
  return {
    reason: task.blockedReason ?? "",
    since: task.blockedAt.toISOString(),
    until: task.blockedUntil?.toISOString() ?? null,
    waitingOn,
    ...(!waitingOn && task.blockedWaitingUuid && { waitingOnUnavailable: true }),
    pullRequest: pullRequests.get(task.blockedPullRequestUuid ?? "") ?? null,
    setBy: actor(task.blockedByType, task.blockedByUuid),
  };
}
