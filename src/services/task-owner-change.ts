// src/services/task-owner-change.ts
// The lock that keeps an agent from being deleted, taken before any idea or task lock, and what a task's old owner has
// open on it. Move or withdraw that in the transaction that changes the owner, after it has locked the task row.

import { ApiError } from "@/lib/api-handler";
import { didUpdate } from "@/lib/conditional-update";
import type { ExtendedTransactionClient } from "@/lib/prisma";
import { moveNoticeRoutes } from "@/services/external-comms/notice-thread";
import { openStatusesFor } from "@/types/question-round";

/** The person or agent that owns a task: never an instance, which stands for its agent here. */
interface TaskOwner {
  type: string;
  uuid: string;
}

type OwnedTask = { companyUuid: string; uuid: string };

/** How many rounds changed, and which requests. */
interface OwnerChangeResult {
  rounds: number;
  requestUuids: string[];
}

/**
 * Keeps an agent that gets a task or raises a request from being deleted before the commit, and refuses one that is gone.
 * Take it before any idea or task lock, as the deletion does; only a schedule run locks its project first.
 */
export async function lockLiveAgent(tx: Pick<ExtendedTransactionClient, "$queryRaw">, companyUuid: string, agentUuid: string): Promise<void> {
  if (!(await tryLockLiveAgent(tx, companyUuid, agentUuid))) throw new ApiError("NOT_FOUND", "Agent not found", 404);
}

export async function tryLockLiveAgent(tx: Pick<ExtendedTransactionClient, "$queryRaw">, companyUuid: string, agentUuid: string): Promise<boolean> {
  const agents = await tx.$queryRaw<unknown[]>`
    SELECT "uuid" FROM "Agent" WHERE "uuid" = ${agentUuid} AND "companyUuid" = ${companyUuid} FOR KEY SHARE`;
  return agents.length > 0;
}

/** The open question rounds on the task that the owner asked. Rounds asked by anyone else stay as they are. */
const openRoundsOf = (task: OwnedTask, owner: TaskOwner) => ({
  companyUuid: task.companyUuid,
  targetType: "task",
  targetUuid: task.uuid,
  status: { in: openStatusesFor("task") },
  createdByType: owner.type,
  createdByUuid: owner.uuid,
});

/**
 * Changes each open round the owner asked on the task, and counts the ones it changed. The opener closes a round
 * without a lock on the task, so a round read here as open can be closed before it is written. `updateMany` would
 * write it all the same, because its UPDATE names the rows it read and not their condition. A one-row `update`
 * repeats the condition, so a round that was closed in between stays as its opener left it and is not counted.
 */
async function changeOpenRounds(
  tx: ExtendedTransactionClient,
  task: OwnedTask,
  owner: TaskOwner,
  data: { createdByType: string; createdByUuid: string } | { status: string; withdrawnAt: Date },
): Promise<number> {
  const where = openRoundsOf(task, owner);
  const open = await tx.questionRound.findMany({ where, select: { uuid: true }, orderBy: { id: "asc" } });
  let changed = 0;
  for (const { uuid } of open) {
    if (await didUpdate(tx.questionRound.update({ where: { ...where, uuid }, data, select: { uuid: true } }))) changed += 1;
  }
  return changed;
}

/** The approval requests in one status that the agent raised on the task. */
export const approvalRequestsOf = (task: OwnedTask, agent: TaskOwner, status: "open" | "answered") => ({
  companyUuid: task.companyUuid, targetType: "task", targetUuid: task.uuid, status, createdByUuid: agent.uuid,
});

/**
 * The open approval requests on the task that the owner raised. Only an agent raises one. Every other change to
 * a request first takes a lock on the task that waits for this transaction, so the rows read here are the rows
 * the caller then changes.
 */
async function openApprovalRequestsOf(tx: ExtendedTransactionClient, task: OwnedTask, owner: TaskOwner): Promise<string[]> {
  if (owner.type !== "agent") return [];
  const requests = await tx.approvalRequest.findMany({
    where: approvalRequestsOf(task, owner, "open"),
    select: { uuid: true },
    orderBy: { id: "asc" },
  });
  return requests.map((request) => request.uuid);
}

/**
 * Gives the previous owner's open question rounds and approval requests on the task to the new owner. Nothing
 * changes when both are the same person or agent, or when no previous owner is left. A person cannot have an
 * approval request, so a person who takes the task gets the rounds only.
 */
export async function moveOpenQuestions(
  tx: ExtendedTransactionClient,
  task: OwnedTask,
  previous: TaskOwner | null,
  next: TaskOwner,
): Promise<OwnerChangeResult> {
  if (!previous || (previous.type === next.type && previous.uuid === next.uuid)) return { rounds: 0, requestUuids: [] };
  const rounds = await changeOpenRounds(tx, task, previous, { createdByType: next.type, createdByUuid: next.uuid });
  const requestUuids = next.type === "agent" ? await openApprovalRequestsOf(tx, task, previous) : [];
  if (requestUuids.length > 0) {
    const { companyUuid } = task;
    await tx.approvalRequest.updateMany({ where: { companyUuid, uuid: { in: requestUuids } }, data: { createdByUuid: next.uuid } });
    // A reply to a request's notice on an external provider goes to the agent that has the request.
    await moveNoticeRoutes(tx, { companyUuid, requestUuids, fromAgentUuid: previous.uuid, toAgentUuid: next.uuid });
  }
  return { rounds, requestUuids };
}

/**
 * Withdraws the previous owner's open question rounds and approval requests on a task that now has no owner:
 * nobody is left to use the answers, and an open round would block the next owner's submit.
 */
export async function withdrawOpenQuestions(
  tx: ExtendedTransactionClient,
  task: OwnedTask,
  previous: TaskOwner | null,
): Promise<OwnerChangeResult> {
  if (!previous) return { rounds: 0, requestUuids: [] };
  const withdrawal = { status: "withdrawn", withdrawnAt: new Date() };
  const rounds = await changeOpenRounds(tx, task, previous, withdrawal);
  const requestUuids = await openApprovalRequestsOf(tx, task, previous);
  if (requestUuids.length > 0) {
    await tx.approvalRequest.updateMany({ where: { companyUuid: task.companyUuid, uuid: { in: requestUuids } }, data: withdrawal });
  }
  return { rounds, requestUuids };
}

/** Recover the owner of a deleted instance from its deletion or the task's recorded assignment. */
export async function retiredInstanceOwner(
  tx: ExtendedTransactionClient, task: OwnedTask, instanceUuid: string,
): Promise<string | null> {
  const deleted = await tx.activity.findFirst({
    where: { companyUuid: task.companyUuid, targetType: "agent_instance", targetUuid: instanceUuid, action: "deleted" },
    select: { value: true },
  });
  if (deleted?.value && typeof deleted.value === "object" && "agentUuid" in deleted.value &&
      typeof deleted.value.agentUuid === "string") return deleted.value.agentUuid;

  const assignment = await tx.activity.findFirst({
    where: {
      companyUuid: task.companyUuid, targetType: "task", targetUuid: task.uuid, action: "assigned",
      value: { path: ["instanceUuid"], equals: instanceUuid },
    },
    select: { value: true },
    orderBy: { id: "desc" },
  });
  const value = assignment?.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (typeof value.agentUuid === "string") return value.agentUuid;
  return value.assigneeType === "agent" && typeof value.assigneeUuid === "string" ? value.assigneeUuid : null;
}

/** An instance can be gone along with its agent. Their open work still names the agent. */
export async function withdrawOrphanedAgentQuestions(tx: ExtendedTransactionClient, task: OwnedTask): Promise<void> {
  const target = { companyUuid: task.companyUuid, targetType: "task", targetUuid: task.uuid };
  const [rounds, requests] = await Promise.all([
    tx.questionRound.findMany({
      where: { ...target, status: { in: openStatusesFor("task") }, createdByType: "agent" },
      select: { createdByUuid: true },
    }),
    tx.approvalRequest.findMany({ where: { ...target, status: "open" }, select: { createdByUuid: true } }),
  ]);
  const authors = new Set([...rounds, ...requests].map(({ createdByUuid }) => createdByUuid));
  if (authors.size === 0) return;
  const live = await tx.agent.findMany({
    where: { companyUuid: task.companyUuid, uuid: { in: [...authors] } },
    select: { uuid: true },
  });
  for (const agent of live) authors.delete(agent.uuid);
  for (const uuid of [...authors].sort()) await withdrawOpenQuestions(tx, task, { type: "agent", uuid });
}
