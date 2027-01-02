// The messages that found their agent, or the folder they were meant for, offline. missed-wake.service delivers them.
import { z } from "zod";
import type { Notification, Prisma } from "@/generated/prisma/client";
import { isFinishedGateTarget } from "@/services/human-gate-rules";
import { loadIdeaTaskContexts } from "@/services/idea-task-context.service";
import { missedWakeTarget, type MissedWakeNote, type MissedWakeTarget, type WakeNotificationContext } from "@/services/notification-turn";
import { pullRequestStatuses, type PullRequestRef } from "@/services/pull-request-wait.service";
import type { ResearchDb } from "@/services/research-eligibility.service";

export type { PullRequestRef };

// ===== What a message belongs to =====

export interface MissedItem { type: string; uuid: string }

export const itemKey = ({ type, uuid }: MissedItem) => `${type}:${uuid}`;

/** The task or idea of a message. A proposal or a document counts to its direct idea, and to itself without one. */
export function missedItemOf(entityType: string, entityUuid: string, directIdeaUuid: string | null): MissedItem {
  if ((entityType === "proposal" || entityType === "document") && directIdeaUuid) return { type: "idea", uuid: directIdeaUuid };
  return { type: entityType, uuid: entityUuid };
}

export interface ItemState {
  /** Done, closed or deleted. Terminal as the Pending page counts it; a document is only finished when it is deleted. */
  finished: boolean;
  /** The agent that has the item, also when one of its folders has it. Null for a person and for nobody. */
  assignedAgentUuid: string | null;
  /** Tasks only: when the assignment that holds now was made. */
  assignedSince: Date | null;
  /** Tasks only. */
  blocked: boolean;
}

const GONE: ItemState = { finished: true, assignedAgentUuid: null, assignedSince: null, blocked: false };
const HAS_LIFECYCLE = new Set(["task", "idea", "proposal", "document"]);

/** The state of each item now. An item of a kind without a lifecycle has no entry. Uses only `db`, so it can run in a transaction. */
export async function loadItemStates(db: ResearchDb, companyUuid: string, items: MissedItem[]): Promise<Map<string, ItemState>> {
  const uuidsOf = (type: string) => [...new Set(items.flatMap((item) => (item.type === type ? [item.uuid] : [])))];
  const inCompany = (type: string) => ({ companyUuid, uuid: { in: uuidsOf(type) } });
  const none = <T>() => Promise.resolve([] as T[]);
  const [tasks, ideas, proposals, documents] = await Promise.all([
    uuidsOf("task").length ? db.task.findMany({
      where: inCompany("task"),
      select: { uuid: true, status: true, assigneeType: true, assigneeUuid: true, blockedAt: true, assignmentActivityUuid: true },
    }) : none<never>(),
    uuidsOf("idea").length ? db.idea.findMany({
      where: inCompany("idea"),
      select: { uuid: true, projectUuid: true, status: true, elaborationStatus: true, assigneeType: true, assigneeUuid: true },
    }) : none<never>(),
    uuidsOf("proposal").length ? db.proposal.findMany({ where: inCompany("proposal"), select: { uuid: true, status: true } }) : none<never>(),
    uuidsOf("document").length ? db.document.findMany({ where: inCompany("document"), select: { uuid: true } }) : none<never>(),
  ]);
  const assigned = [...tasks, ...ideas];
  const instanceUuids = assigned.flatMap(({ assigneeType, assigneeUuid }) => (assigneeType === "agent_instance" && assigneeUuid ? [assigneeUuid] : []));
  const activityUuids = tasks.flatMap(({ assignmentActivityUuid }) => assignmentActivityUuid ?? []);
  const [instances, assignments, contexts] = await Promise.all([
    instanceUuids.length
      ? db.agentInstance.findMany({ where: { companyUuid, uuid: { in: instanceUuids } }, select: { uuid: true, agentUuid: true } }) : none<never>(),
    activityUuids.length
      ? db.activity.findMany({ where: { companyUuid, uuid: { in: activityUuids } }, select: { uuid: true, createdAt: true } }) : none<never>(),
    loadIdeaTaskContexts(db, companyUuid, ideas),
  ]);
  const agentOfInstance = new Map(instances.map(({ uuid, agentUuid }) => [uuid, agentUuid]));
  const assignedAt = new Map(assignments.map(({ uuid, createdAt }) => [uuid, createdAt]));
  const agentOf = ({ assigneeType, assigneeUuid }: { assigneeType: string | null; assigneeUuid: string | null }) =>
    !assigneeUuid ? null
      : assigneeType === "agent" ? assigneeUuid
        : assigneeType === "agent_instance" ? agentOfInstance.get(assigneeUuid) ?? null : null;

  const states = new Map<string, ItemState>();
  for (const item of items) if (HAS_LIFECYCLE.has(item.type)) states.set(itemKey(item), GONE);
  for (const task of tasks) {
    states.set(itemKey({ type: "task", uuid: task.uuid }), {
      finished: isFinishedGateTarget("task", task.status, undefined, undefined),
      assignedAgentUuid: agentOf(task),
      assignedSince: assignedAt.get(task.assignmentActivityUuid ?? "") ?? null,
      blocked: task.blockedAt !== null,
    });
  }
  for (const idea of ideas) {
    states.set(itemKey({ type: "idea", uuid: idea.uuid }), {
      finished: isFinishedGateTarget("idea", undefined, idea, contexts.get(idea.uuid)),
      assignedAgentUuid: agentOf(idea), assignedSince: null, blocked: false,
    });
  }
  for (const proposal of proposals) {
    states.set(itemKey({ type: "proposal", uuid: proposal.uuid }), {
      ...GONE, finished: isFinishedGateTarget("proposal", proposal.status, undefined, undefined),
    });
  }
  for (const document of documents) states.set(itemKey({ type: "document", uuid: document.uuid }), { ...GONE, finished: false });
  return states;
}

// ===== What is stored =====

const nullableText = z.string().nullable();
const targetSchema = z.object({
  sessionAnchorHint: nullableText,
  pinnedHost: nullableText,
  pinnedCwd: nullableText,
  temporaryAgentUuid: nullableText,
  temporaryHost: nullableText,
  temporaryRuntimeCwd: nullableText,
  resolvedCwdAgentUuid: nullableText,
  resolvedCwdSource: nullableText,
  resolvedCwdHost: nullableText,
  resolvedRuntimeCwd: nullableText,
  resolvedCwdAvailability: z.enum(["ready", "offline", "invalid"]).nullable(),
  resumeOwnSession: z.boolean(),
  useAssignmentPinOrder: z.boolean(),
}) satisfies z.ZodType<MissedWakeTarget>;

const pullRequestsSchema = z.array(z.object({ hostId: z.string().min(1), repoKey: z.string().min(1), number: z.number().int() }));

/** null for a row that this server can't read: it wakes nobody and expires. */
export const parseMissedTarget = (value: unknown): MissedWakeTarget | null => targetSchema.safeParse(value).data ?? null;

export const parseOpenPullRequests = (value: unknown): PullRequestRef[] => pullRequestsSchema.safeParse(value).data ?? [];

const ENDED_PULL_REQUEST = new Set(["merged", "closed"]);

/** Which of these pull requests are merged or closed now. */
export async function endedPullRequests(db: ResearchDb, companyUuid: string, refs: PullRequestRef[]): Promise<boolean[]> {
  return (await pullRequestStatuses(db, companyUuid, refs)).map((status) => ENDED_PULL_REQUEST.has(status));
}

/** What the sender knows beyond the notification: how its connection was to be chosen, and the pull requests it is about. */
export type MissedWakeSource = WakeNotificationContext & { pullRequests?: PullRequestRef[] };

/**
 * Keeps a message that woke nobody, with the state of its item at this moment: nothing else records when an item was
 * closed or given away, and a pull request that was closed without a merge has no time either. A second call for the
 * same notification changes nothing. Uses only `db`, so it can run in the transaction that stores the notification.
 */
export async function recordMissedWake(
  db: ResearchDb,
  notification: Pick<Notification, "uuid" | "companyUuid" | "recipientUuid" | "entityType" | "entityUuid" | "createdAt">,
  source: MissedWakeSource,
  { directIdeaUuid }: MissedWakeNote,
): Promise<void> {
  const { companyUuid, recipientUuid: agentUuid } = notification;
  const item = missedItemOf(notification.entityType, notification.entityUuid, directIdeaUuid);
  const state = (await loadItemStates(db, companyUuid, [item])).get(itemKey(item));
  const named = source.pullRequests ?? [];
  const ended = await endedPullRequests(db, companyUuid, named);
  await db.missedWake.createMany({
    data: [{
      companyUuid, agentUuid, notificationUuid: notification.uuid,
      itemType: item.type, itemUuid: item.uuid,
      target: missedWakeTarget(source) as Prisma.InputJsonObject,
      closedWhenSent: state?.finished ?? false,
      assignedWhenSent: state?.assignedAgentUuid === agentUuid,
      openPullRequests: named.filter((_, index) => !ended[index]).map(({ hostId, repoKey, number }) => ({ hostId, repoKey, number })),
      sentAt: notification.createdAt,
    }],
    skipDuplicates: true,
  });
}
