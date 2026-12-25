// src/services/task-owner-change.ts
// What an owner has open on a task when the task leaves it: its question rounds and its approval requests.
// The answer to either wakes its asker, and an open round blocks to_verify, so both follow the task. A hand-off,
// an assignment of an assigned task to someone else, and a release all call this, in the transaction that changes
// the owner and after it has locked the task row.

import type { ExtendedTransactionClient } from "@/lib/prisma";
import { moveNoticeRoutes } from "@/services/external-comms/notice-thread";
import { openStatusesFor } from "@/types/question-round";

/** The person or agent that owns a task: never an instance, which stands for its agent here. */
export interface TaskOwner {
  type: string;
  uuid: string;
}

type OwnedTask = { companyUuid: string; uuid: string };

/** How many rounds changed, and which requests. */
export interface OwnerChangeResult {
  rounds: number;
  requestUuids: string[];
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
  const { count: rounds } = await tx.questionRound.updateMany({
    where: openRoundsOf(task, previous),
    data: { createdByType: next.type, createdByUuid: next.uuid },
  });
  const requestUuids = next.type === "agent" ? await openApprovalRequestsOf(tx, task, previous) : [];
  if (requestUuids.length > 0) {
    const { companyUuid } = task;
    await tx.approvalRequest.updateMany({ where: { companyUuid, uuid: { in: requestUuids } }, data: { createdByUuid: next.uuid } });
    // A reply in the Slack thread of a request's notice goes to the agent that has the request.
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
  const { count: rounds } = await tx.questionRound.updateMany({ where: openRoundsOf(task, previous), data: withdrawal });
  const requestUuids = await openApprovalRequestsOf(tx, task, previous);
  if (requestUuids.length > 0) {
    await tx.approvalRequest.updateMany({ where: { companyUuid: task.companyUuid, uuid: { in: requestUuids } }, data: withdrawal });
  }
  return { rounds, requestUuids };
}
