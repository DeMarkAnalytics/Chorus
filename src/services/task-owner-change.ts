// src/services/task-owner-change.ts
// The lock that keeps an agent from being deleted, taken before any idea or task lock, and what a task's old owner has
// open on it. Move or withdraw that in the transaction that changes the owner, after it has locked the task row.
// The deletion of an agent also withdraws its requests on every other item.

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
 * The open approval requests on the task that the owner raised. Only an agent raises one. The caller can change these
 * rows: its lock on the task, or on the agent, makes every other change to them wait.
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

/**
 * Withdraws every open approval request of an agent that is being deleted, whatever it is on, and returns their items.
 * Call it last, so that the deletion never waits for another lock while it holds these requests.
 */
export async function withdrawRequestsOfAgent(tx: ExtendedTransactionClient, companyUuid: string, agentUuid: string) {
  // Waits for an answer in progress and then checks the status again, so an answered request keeps its answer.
  const open = await tx.$queryRaw<{ uuid: string; targetType: string; targetUuid: string }[]>`
    SELECT "uuid", "targetType", "targetUuid" FROM "ApprovalRequest"
    WHERE "companyUuid" = ${companyUuid} AND "createdByUuid" = ${agentUuid} AND "status" = 'open'
    ORDER BY "id" FOR UPDATE`;
  if (open.length > 0) {
    await tx.approvalRequest.updateMany({
      where: { companyUuid, uuid: { in: open.map((request) => request.uuid) } }, data: { status: "withdrawn", withdrawnAt: new Date() },
    });
    // A request for a new set of tasks: withdrawing it declines the set, as `applyTaskSetAnswer` does. No answer can be
    // applying one of these: it would hold the request's lock.
    await tx.taskSet.updateMany({
      where: { companyUuid, approvalRequestUuid: { in: open.map((request) => request.uuid) }, status: "proposed" }, data: { status: "declined" },
    });
  }
  return open;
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
      companyUuid: task.companyUuid, targetType: "task", targetUuid: task.uuid,
      OR: [
        { action: "assigned", value: { path: ["instanceUuid"], equals: instanceUuid } },
        {
          action: "handed_off",
          AND: [
            { value: { path: ["assigneeType"], equals: "agent_instance" } },
            { value: { path: ["assigneeUuid"], equals: instanceUuid } },
          ],
        },
      ],
    },
    select: { value: true },
    orderBy: { id: "desc" },
  });
  const value = assignment?.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (typeof value.agentUuid === "string") return value.agentUuid;
  return value.assigneeType === "agent" && typeof value.assigneeUuid === "string" ? value.assigneeUuid : null;
}

/** Check for open items when the historical instance lacks an owner record. */
export async function hasUnattributedOpenItems(tx: ExtendedTransactionClient, task: OwnedTask): Promise<boolean> {
  const target = { companyUuid: task.companyUuid, targetType: "task", targetUuid: task.uuid };
  const [round, request] = await Promise.all([
    tx.questionRound.findFirst({
      where: { ...target, status: { in: openStatusesFor("task") }, createdByType: "agent" },
      select: { uuid: true },
    }),
    tx.approvalRequest.findFirst({ where: { ...target, status: "open" }, select: { uuid: true } }),
  ]);
  return Boolean(round || request);
}
