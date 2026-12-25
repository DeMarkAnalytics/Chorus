// src/services/task-handoff.service.ts
// Moves an in-progress task to another agent, or puts it back to open, without making a second task.
//
// TASK_STATUS_TRANSITIONS does not allow either move, on purpose: adding them there would open them to the
// board, the REST route and chorus_update_task. These two functions are the only way in, and callers check
// the caller's permission and project access before they call.

import { ApiError } from "@/lib/api-handler";
import { computeEffectivePermissions } from "@/lib/authz/permissions";
import logger from "@/lib/logger";
import { buildMentionMarker, neutralizeMentions } from "@/lib/mention-format";
import { prisma } from "@/lib/prisma";
import { getActorName } from "@/lib/uuid-resolver";
import * as activityService from "@/services/activity.service";
import { getAgentByUuid } from "@/services/agent.service";
import { createGeneratedTaskCommentInTx, dispatchCommentMentions } from "@/services/comment.service";
import { mayReadConnections } from "@/services/daemon-connection.service";
import { moveNoticeRoutes } from "@/services/external-comms/notice-thread";
import { agentLimitStates } from "@/services/plan-limit.service";
import { lockResearchProject, type ResearchDb } from "@/services/research-eligibility.service";
import {
  assertAssigneeProjectAccess,
  formatTaskResponse,
  lockIdeasOfTask,
  recordTaskExecution,
  resolveAssigneeFields,
  resolveLiveAssignee,
  type LiveAssignee,
  type TaskResponse,
} from "@/services/task.service";
import { eventBus } from "@/lib/event-bus";
import { openStatusesFor } from "@/types/question-round";
import type { AuthContext } from "@/types/auth";
import { MAX_HANDOFF_REASON_LENGTH } from "@/lib/task-handoff";

export { MAX_HANDOFF_REASON_LENGTH };
/** How much of the previous owner's last comment the hand-off comment quotes. */
export const MAX_QUOTED_COMMENT_LENGTH = 1500;
/** How much of that comment is read and cleaned to find the part to quote. */
const MAX_READ_COMMENT_LENGTH = 4 * MAX_QUOTED_COMMENT_LENGTH;

export interface TaskHandoffActor {
  type: "user" | "agent";
  uuid: string;
}

interface HandoffBase {
  companyUuid: string;
  taskUuid: string;
  /** Why the task changes hands. 1 to 1,000 characters after trimming. */
  reason: string;
  actor: TaskHandoffActor;
  /** Who gets the returned task, and whose right to choose a folder the mention is checked against. */
  auth?: AuthContext;
}

export interface HandoffTaskParams extends HandoffBase {
  agentUuid: string;
  // The same meaning as in `claimTask`.
  instanceUuid?: string | null;
  cwdSource?: string | null;
  cwdHost?: string | null;
  runtimeCwd?: string | null;
}

export type ReleaseInProgressTaskParams = HandoffBase;

type LockedTask = NonNullable<Awaited<ReturnType<typeof prisma.task.findUnique>>>;

/** The reason as the comment, the activity and the notification show it: trimmed, with mentions as plain names. */
function requireReason(reason: unknown): string {
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  if (!trimmed) throw new ApiError("VALIDATION_ERROR", "A reason is required", 422);
  if (trimmed.length > MAX_HANDOFF_REASON_LENGTH) {
    throw new ApiError("VALIDATION_ERROR", `The reason can be at most ${MAX_HANDOFF_REASON_LENGTH} characters`, 422);
  }
  return neutralizeMentions(trimmed);
}

/**
 * The parts of a generated comment as one text that mentions nobody. Names, the reason and the quoted comment
 * are free text, and a marker can also be split between two of them, so the whole text is checked at once.
 */
const plainParts = (parts: Array<string | null>) => neutralizeMentions(parts.filter((part) => part !== null).join("\n\n"));

/**
 * Takes the project lock, then the task's ideas, then the task row, in the order `updateTask` uses, and returns the task as it is now.
 * Everything a caller read before this may be out of date.
 */
async function lockInProgressTask(tx: ResearchDb, companyUuid: string, taskUuid: string, verb: string): Promise<LockedTask> {
  const anchor = await tx.task.findFirst({ where: { uuid: taskUuid, companyUuid }, select: { projectUuid: true } });
  if (!anchor) throw new ApiError("NOT_FOUND", "Task not found", 404);
  await lockResearchProject(tx, companyUuid, anchor.projectUuid);
  const unlocked = await tx.task.findUnique({ where: { uuid: taskUuid } });
  if (unlocked) await lockIdeasOfTask(tx, unlocked);
  await tx.$queryRaw`SELECT "uuid" FROM "Task" WHERE "uuid" = ${taskUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
  const task = await tx.task.findUnique({ where: { uuid: taskUuid } });
  if (!task) throw new ApiError("NOT_FOUND", "Task not found", 404);
  // A move to another project puts the task under a lock this transaction does not hold.
  if (task.projectUuid !== anchor.projectUuid) {
    throw new ApiError("CONFLICT", "Task changed during update. Refresh and try again.", 409);
  }
  if (task.status !== "in_progress") {
    throw new ApiError(
      "TASK_NOT_IN_PROGRESS",
      `Only an in-progress task can be ${verb}; this task is ${task.status.replaceAll("_", " ")}`,
      409,
    );
  }
  return task;
}

/** The person or agent behind the stored assignee; null when the task has none or it no longer exists. */
async function previousOwnerOf(tx: ResearchDb, task: LockedTask): Promise<LiveAssignee | null> {
  if (!task.assigneeType || !task.assigneeUuid) return null;
  return resolveLiveAssignee(task.companyUuid, { type: task.assigneeType, uuid: task.assigneeUuid }, tx);
}

/** Checks the previous owner's sessions out of this task. The sessions stay active: they may be on other tasks. */
async function checkOutPreviousOwner(tx: ResearchDb, task: LockedTask, previous: LiveAssignee | null) {
  if (previous?.type !== "agent") return;
  const sessions = await tx.agentSession.findMany({
    where: { companyUuid: task.companyUuid, agentUuid: previous.uuid, taskCheckins: { some: { taskUuid: task.uuid, checkoutAt: null } } },
    select: { uuid: true },
  });
  if (sessions.length === 0) return;
  await tx.sessionTaskCheckin.updateMany({
    where: { taskUuid: task.uuid, checkoutAt: null, sessionUuid: { in: sessions.map((session) => session.uuid) } },
    data: { checkoutAt: new Date() },
  });
}

/** The open question rounds on the task that the previous owner asked. Rounds asked by anyone else stay as they are. */
function openRoundsOf(task: LockedTask, previous: LiveAssignee | null) {
  return previous && {
    companyUuid: task.companyUuid,
    targetType: "task",
    targetUuid: task.uuid,
    status: { in: openStatusesFor("task") },
    createdByType: previous.type,
    createdByUuid: previous.uuid,
  };
}

/** The approval requests in one status that the agent raised on the task. */
const approvalRequestsOf = (task: LockedTask, agent: LiveAssignee, status: "open" | "answered") => ({
  companyUuid: task.companyUuid, targetType: "task", targetUuid: task.uuid, status, createdByUuid: agent.uuid,
});

/**
 * The open approval requests on the task that the previous owner raised. Only an agent raises one. Every other
 * change to a request first takes a lock on the task that waits for this transaction, so the rows read here are
 * the rows the caller then changes.
 */
async function openApprovalRequestsOf(tx: ResearchDb, task: LockedTask, previous: LiveAssignee | null): Promise<string[]> {
  if (previous?.type !== "agent") return [];
  const requests = await tx.approvalRequest.findMany({
    where: approvalRequestsOf(task, previous, "open"),
    select: { uuid: true },
    orderBy: { id: "asc" },
  });
  return requests.map((request) => request.uuid);
}

/**
 * How many approval requests the previous owner raised on the task that already have an answer. They stay as
 * they are; the new owner is told, so that it reads the answers instead of asking again.
 */
async function answeredApprovalRequestsOf(tx: ResearchDb, task: LockedTask, previous: LiveAssignee | null): Promise<number> {
  if (previous?.type !== "agent") return 0;
  return tx.approvalRequest.count({ where: approvalRequestsOf(task, previous, "answered") });
}

// A lone carriage return ends a Markdown line too, so it must not end the quote.
const quote = (text: string) => text.split(/\r\n|\r|\n/).map((line) => `> ${line}`.trimEnd()).join("\n");

/** The previous owner's newest comment on the task as a quoted block, or null when it wrote none. */
async function lastCommentBlock(tx: ResearchDb, task: LockedTask, previous: LiveAssignee | null): Promise<string | null> {
  if (!previous) return null;
  const comment = await tx.comment.findFirst({
    where: { companyUuid: task.companyUuid, targetType: "task", targetUuid: task.uuid, authorType: previous.type, authorUuid: previous.uuid },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { content: true, createdAt: true },
  });
  if (!comment) return null;
  // A comment has no length limit and this runs under the task's locks, so only the part that can be shown is
  // cleaned. A marker cut in half here is plain text, and the whole comment is cleaned once more when it is built.
  const text = neutralizeMentions(comment.content.slice(0, MAX_READ_COMMENT_LENGTH)).trim();
  const cut = text.length > MAX_QUOTED_COMMENT_LENGTH || comment.content.length > MAX_READ_COMMENT_LENGTH;
  const shown = cut ? `${text.slice(0, MAX_QUOTED_COMMENT_LENGTH).trimEnd()}…` : text;
  return `**Last comment from ${ownerName(previous)}** (${comment.createdAt.toISOString()}):\n${quote(shown)}`;
}

const ownerName = (owner: LiveAssignee | null) => owner?.name?.trim() || (owner ? `an unnamed ${owner.type}` : "nobody");

/** The previous owner as an activity stores it: the agent, never one of its instances, which not every reader may see. */
const previousOwnerValue = (previous: LiveAssignee | null) => ({
  previousAssigneeType: previous?.type ?? null,
  previousAssigneeUuid: previous?.uuid ?? null,
  previousAssigneeName: previous?.name ?? null,
});

/** Tells the pages that show the task, its comments and its activity. Call only after the commit. */
function publishTaskChange(task: { companyUuid: string; projectUuid: string; uuid: string }, publishers: Array<() => void>) {
  eventBus.emitChange({
    companyUuid: task.companyUuid, projectUuid: task.projectUuid, entityType: "task", entityUuid: task.uuid, action: "updated",
  });
  for (const publish of publishers) publish();
}

/**
 * Hands an in-progress task to another agent. The task stays one record and becomes `assigned`; its comments,
 * criteria, references, dependencies and links are not touched. The hand-off comment mentions the new owner, and
 * that mention is its only wake: there is no `assigned` activity and no assignment delivery, which would each
 * wake it again.
 */
export async function handoffTask(params: HandoffTaskParams): Promise<TaskResponse> {
  const { companyUuid, taskUuid, agentUuid, instanceUuid, cwdSource, cwdHost, runtimeCwd, actor, auth } = params;
  const reason = requireReason(params.reason);

  const agent = await getAgentByUuid(companyUuid, agentUuid);
  if (!agent) throw new ApiError("NOT_FOUND", "Agent not found", 404);
  if (!computeEffectivePermissions(agent.roles, agent.permissions).has("task:write")) {
    throw new ApiError("FORBIDDEN", `Agent "${agent.name}" does not have task:write permission`, 403);
  }
  const instance = instanceUuid
    ? await prisma.agentInstance.findFirst({ where: { uuid: instanceUuid, companyUuid, agentUuid }, select: { host: true, cwd: true } })
    : null;
  if (instanceUuid && !instance) throw new ApiError("NOT_FOUND", "Agent instance not found", 404);
  // A stale or missing reading is `ok`, as everywhere else. The reading can lag: an agent that reaches its
  // stop just after this check still gets the task, which can then be reassigned the ordinary way.
  if ((await agentLimitStates(companyUuid, [agentUuid])).get(agentUuid) === "stop") {
    throw new ApiError(
      "AGENT_AT_PLAN_LIMIT",
      `${agent.name} has reached its plan limit and can't take the task now. Choose another agent, or try again after the limit resets.`,
      409,
    );
  }
  const actorName = (await getActorName(actor.type, actor.uuid)) ?? "Someone";
  // In a fixed project folder the wake goes to the host and starts there, even when no daemon is connected in
  // that folder. A chosen instance is an exact place. Otherwise the mention finds the place as any mention does.
  const fixedFolder = Boolean(runtimeCwd && cwdSource?.trim());
  // The comment names the place only for a caller who may see where the agent runs. The mention of anyone else
  // has its place dropped before the wake, which then starts where any mention of the agent does.
  const mayNamePlace = Boolean(auth) && (await mayReadConnections(auth!, agentUuid));
  const marker = !mayNamePlace
    ? buildMentionMarker(agent.name, "agent", agentUuid)
    : fixedFolder
      ? buildMentionMarker(agent.name, "agent", agentUuid, cwdHost ?? "", runtimeCwd, true)
      : buildMentionMarker(agent.name, "agent", agentUuid, instance?.host, instance?.cwd);

  const { task, comment, publishers } = await prisma.$transaction(async (tx) => {
    const current = await lockInProgressTask(tx, companyUuid, taskUuid, "handed off");
    const previous = await previousOwnerOf(tx, current);
    if (previous?.type === "agent" && previous.uuid === agentUuid) {
      throw new ApiError("SAME_ASSIGNEE", `${agent.name} already owns this task`, 409);
    }
    await assertAssigneeProjectAccess(companyUuid, { type: "agent", uuid: agentUuid }, current.projectUuid, tx);
    const publishFixedIdeas = await recordTaskExecution(tx, current, "assigned", { actorType: actor.type, actorUuid: actor.uuid });

    const assignee = await resolveAssigneeFields(companyUuid, "agent", agentUuid, instanceUuid, tx);
    // The same assignment fields as `claimTaskInTx`. Clearing `assignmentActivityUuid` stops a delivery of the
    // old assignment that is still pending.
    const task = await tx.task.update({
      where: { uuid: taskUuid, status: "in_progress" },
      data: {
        status: "assigned",
        assigneeType: assignee.assigneeType,
        assigneeUuid: assignee.assigneeUuid,
        cwdSource: fixedFolder ? cwdSource : null,
        cwdHost: runtimeCwd ? cwdHost : null,
        runtimeCwd: runtimeCwd ?? null,
        assignmentActivityUuid: null,
        assignedAt: new Date(),
        assignedByType: actor.type,
        assignedByUuid: actor.uuid,
      },
      include: { project: { select: { uuid: true, name: true } } },
    });
    await checkOutPreviousOwner(tx, current, previous);

    // The answer to a round or to an approval request wakes its asker, and an open round blocks to_verify, so
    // both go with the task.
    const rounds = openRoundsOf(current, previous);
    const moved = rounds
      ? (await tx.questionRound.updateMany({ where: rounds, data: { createdByType: "agent", createdByUuid: agentUuid } })).count
      : 0;
    const requestUuids = await openApprovalRequestsOf(tx, current, previous);
    const movedRequests = requestUuids.length;
    if (previous && movedRequests > 0) {
      await tx.approvalRequest.updateMany({ where: { companyUuid, uuid: { in: requestUuids } }, data: { createdByUuid: agentUuid } });
      // A reply in the Slack thread of a request's notice goes to the agent that has the request.
      await moveNoticeRoutes(tx, { companyUuid, requestUuids, fromAgentUuid: previous.uuid, toAgentUuid: agentUuid });
    }
    const answeredRequests = await answeredApprovalRequestsOf(tx, current, previous);

    // Only the marker at the start is a mention.
    const content = `${marker} ${plainParts([
      `${actorName} handed this task over to you${previous ? ` from ${ownerName(previous)}` : ""}.`,
      `**Reason:** ${reason}`,
      await lastCommentBlock(tx, current, previous),
      moved === 1
        ? "1 open question round on this task is now yours. Read it, and resolve or withdraw it."
        : moved > 1
          ? `${moved} open question rounds on this task are now yours. Read them, and resolve or withdraw each one.`
          : null,
      movedRequests === 1
        ? "1 open approval request on this task is now yours. Read it with chorus_get_approval_requests, and withdraw it if you don't need it."
        : movedRequests > 1
          ? `${movedRequests} open approval requests on this task are now yours. Read them with chorus_get_approval_requests, and withdraw any you don't need.`
          : null,
      answeredRequests === 1
        ? `1 approval request from ${ownerName(previous)} on this task was already answered. Read the answer with chorus_get_approval_requests before you ask again.`
        : answeredRequests > 1
          ? `${answeredRequests} approval requests from ${ownerName(previous)} on this task were already answered. Read the answers with chorus_get_approval_requests before you ask again.`
          : null,
      "Look for an existing branch or PR before you start, then set the task to in_progress.",
    ])}`;
    const comment = {
      companyUuid, targetUuid: taskUuid, content, authorType: actor.type, authorUuid: actor.uuid,
    };
    const stored = await createGeneratedTaskCommentInTx(tx, comment, current.projectUuid);
    const activity = await activityService.createActivityInTx(tx, {
      companyUuid,
      projectUuid: current.projectUuid,
      targetType: "task",
      targetUuid: taskUuid,
      actorType: actor.type,
      actorUuid: actor.uuid,
      action: "handed_off",
      value: {
        from: "in_progress",
        to: "assigned",
        ...previousOwnerValue(previous),
        assigneeType: assignee.assigneeType,
        assigneeUuid: assignee.assigneeUuid,
        // Lets a reader who may not see the instance be shown the agent instead.
        agentUuid,
        assigneeName: agent.name,
        reason,
        commentUuid: stored.uuid,
        ...(moved > 0 ? { questionRoundsMoved: moved } : {}),
        ...(movedRequests > 0 ? { approvalRequestsMoved: movedRequests, approvalRequestUuids: requestUuids } : {}),
      },
    });
    return { task, comment: { ...comment, uuid: stored.uuid }, publishers: [publishFixedIdeas, stored.publish, activity.publish] };
  });

  publishTaskChange(task, publishers);
  // The hand-off is committed. A failure here loses the wake, as for any mention, but not the hand-off.
  await dispatchCommentMentions({ ...comment, targetType: "task", auth })
    .catch((err) => logger.error({ err, taskUuid }, "Failed to notify the new owner of a handed-off task"));
  return formatTaskResponse(task, 0, auth ?? null);
}

/**
 * Puts an in-progress task back to `open` with no owner. The reason is posted as a comment that mentions, and
 * so wakes, nobody. The previous owner's open question rounds and approval requests are withdrawn: nobody is left
 * to use the answers, and an open round would block the next owner's submit.
 */
export async function releaseInProgressTask(params: ReleaseInProgressTaskParams): Promise<TaskResponse> {
  const { companyUuid, taskUuid, actor, auth } = params;
  const reason = requireReason(params.reason);
  const actorName = (await getActorName(actor.type, actor.uuid)) ?? "Someone";

  const { task, publishers } = await prisma.$transaction(async (tx) => {
    const current = await lockInProgressTask(tx, companyUuid, taskUuid, "released with a reason");
    const previous = await previousOwnerOf(tx, current);
    const publishFixedIdeas = await recordTaskExecution(tx, current, "open", { actorType: actor.type, actorUuid: actor.uuid });

    // The same fields as `releaseTask` clears.
    const task = await tx.task.update({
      where: { uuid: taskUuid, status: "in_progress" },
      data: {
        status: "open",
        assigneeType: null,
        assigneeUuid: null,
        cwdSource: null,
        cwdHost: null,
        runtimeCwd: null,
        assignmentActivityUuid: null,
        assignedAt: null,
        assignedByType: null,
        assignedByUuid: null,
      },
      include: { project: { select: { uuid: true, name: true } } },
    });
    await checkOutPreviousOwner(tx, current, previous);

    const rounds = openRoundsOf(current, previous);
    const withdrawn = rounds
      ? (await tx.questionRound.updateMany({ where: rounds, data: { status: "withdrawn", withdrawnAt: new Date() } })).count
      : 0;
    const requestUuids = await openApprovalRequestsOf(tx, current, previous);
    const withdrawnRequests = requestUuids.length;
    if (withdrawnRequests > 0) {
      await tx.approvalRequest.updateMany({ where: { companyUuid, uuid: { in: requestUuids } }, data: { status: "withdrawn", withdrawnAt: new Date() } });
    }

    const content = plainParts([
      `${actorName} released this task${previous ? ` from ${ownerName(previous)}` : ""}. It is open again.`,
      `**Reason:** ${reason}`,
      withdrawn === 1 ? "1 open question round was withdrawn." : withdrawn > 1 ? `${withdrawn} open question rounds were withdrawn.` : null,
      withdrawnRequests === 1
        ? "1 open approval request was withdrawn."
        : withdrawnRequests > 1 ? `${withdrawnRequests} open approval requests were withdrawn.` : null,
    ]);
    const stored = await createGeneratedTaskCommentInTx(tx, {
      companyUuid, targetUuid: taskUuid, content, authorType: actor.type, authorUuid: actor.uuid,
    }, current.projectUuid);
    const activity = await activityService.createActivityInTx(tx, {
      companyUuid,
      projectUuid: current.projectUuid,
      targetType: "task",
      targetUuid: taskUuid,
      actorType: actor.type,
      actorUuid: actor.uuid,
      action: "released",
      value: {
        from: "in_progress",
        to: "open",
        ...previousOwnerValue(previous),
        reason,
        ...(withdrawn > 0 ? { questionRoundsWithdrawn: withdrawn } : {}),
        ...(withdrawnRequests > 0 ? { approvalRequestsWithdrawn: withdrawnRequests, approvalRequestUuids: requestUuids } : {}),
      },
    });
    return { task, publishers: [publishFixedIdeas, stored.publish, activity.publish] };
  });

  publishTaskChange(task, publishers);
  return formatTaskResponse(task, 0, auth ?? null);
}
