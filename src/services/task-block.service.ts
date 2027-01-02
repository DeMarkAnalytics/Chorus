import type { ActivityAction } from "@/lib/activity-text";
import { z } from "zod";
import type { AwaitedPullRequest, Prisma, Task } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api-handler";
import { eventBus } from "@/lib/event-bus";
import logger from "@/lib/logger";
import { oneLine } from "@/lib/one-line";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { formatSessionAnchor } from "@/lib/session-anchor";
import { SYSTEM_ACTOR } from "@/lib/system-actor";
import type { TaskBlockNotice, TaskBlockNoticeAction } from "@/lib/task-block-notice";
import { TASK_BLOCK_LINK_MAX, TASK_BLOCK_REASON_MAX, type TaskBlock, type TaskBlockRefusal } from "@/lib/task-block";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import { hasPermission, isAgent } from "@/lib/auth";
import type { AuthContext } from "@/types/auth";
import { createActivityInTx } from "./activity.service";
import { createNotificationInCommit, type CommitNotification, type NotificationCreateParams } from "./notification.service";
import { getGitHost } from "./git-hosts/registry";
import { gitHostNames } from "./idea-branches/repositories";
import { canActorAccessProject, requireEntityAccess } from "./project-access.service";
import {
  checkBeforeWait, isSamePullRequest, parsePullRequestLink, pullRequestName, saveAwaited, type PullRequestLink, type WaitRefusal,
} from "./pull-request-wait.service";
import { CLEAR_TASK_BLOCK } from "./task-block-fields";
import { loadTaskBlocks } from "./task-block-view.service";
import { FINISHED_TASK_STATUSES } from "./task-completion";
import { liveAssigneeOf } from "./task.service";
import { findWaitingSet } from "./task-set.service";

export const taskBlockInput = z.object({
  reason: z.string().trim().min(1).max(TASK_BLOCK_REASON_MAX),
  waitingOn: z.object({ type: z.enum(["user", "agent"]), uuid: z.string().uuid() }).nullish(),
  until: z.string().datetime({ offset: true }).nullish(),
  pullRequest: z.string().trim().min(1).max(TASK_BLOCK_LINK_MAX).nullish().describe("Link to the pull request that the task waits for. Chorus reads it and clears the block after the merge"),
});

type Actor = { type: string; uuid: string };
type BlockChange<T> = { value: T; publish?: () => void };

class TaskChanged extends Error {}

export class TaskBlockRefused extends ApiError {
  /** `host`: the name of the Git host that a refused pull request is on. */
  constructor(public reason: TaskBlockRefusal, code: string, message: string, status: number, public host?: string) {
    super(code, message, status, { reason });
  }
}

const INSTEAD = "Block the task without it, and say in the reason what it waits for.";
const WAIT_REFUSALS: Record<WaitRefusal, string> = {
  already_merged: "This pull request is already merged, so the task doesn't have to wait for it.",
  no_access: `Chorus can't watch this pull request: its Git host can't find it, or the workspace's token can't read it. ${INSTEAD}`,
  not_watched: `Chorus can't watch this pull request: the workspace has no working connection to its Git host, and no agent reports its status. ${INSTEAD}`,
};

function parseLink(link: string): PullRequestLink {
  const found = parsePullRequestLink(link);
  if (!found) throw new TaskBlockRefused("not_a_pull_request", "BAD_REQUEST", `pullRequest is not a link to a pull request on ${gitHostNames().join(" or ")}.`, 400);
  return found;
}

async function readPullRequest(companyUuid: string, link: PullRequestLink) {
  const checked = await checkBeforeWait(companyUuid, link);
  if (!("refusal" in checked)) return checked.read;
  const isMerged = checked.refusal === "already_merged";
  throw new TaskBlockRefused(checked.refusal, isMerged ? "CONFLICT" : "BAD_REQUEST", WAIT_REFUSALS[checked.refusal], isMerged ? 409 : 400, getGitHost(link.hostId)?.displayName);
}

function dateValue(date: Date | null) {
  return date?.getTime() ?? null;
}

function sameBlock(a: Task, b: Task): boolean {
  return a.blockedReason === b.blockedReason
    && dateValue(a.blockedAt) === dateValue(b.blockedAt)
    && a.blockedWaitingType === b.blockedWaitingType
    && a.blockedWaitingUuid === b.blockedWaitingUuid
    && dateValue(a.blockedUntil) === dateValue(b.blockedUntil)
    && a.blockedPullRequestUuid === b.blockedPullRequestUuid
    && dateValue(a.blockedPullRequestToldAt) === dateValue(b.blockedPullRequestToldAt);
}

async function retryChange<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const sessionTaken = typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
      if (!(error instanceof TaskChanged) && !sessionTaken) throw error;
      if (attempt === 3) {
        if (error instanceof TaskChanged) throw new ApiError("CONFLICT", "The task changed. Try again.", 409);
        throw error;
      }
      if (sessionTaken) await new Promise((resolve) => setTimeout(resolve, 10 * attempt));
    }
  }
}

function taskNotFound() {
  return new ApiError("NOT_FOUND", "Task not found", 404);
}

async function authorize(auth: AuthContext, taskUuid: string) {
  if (isAgent(auth) && !hasPermission(auth, "task:write")) {
    throw new ApiError("FORBIDDEN", "Missing permission: task:write", 403);
  }
  return (await requireEntityAccess(auth, "task", taskUuid, "editor")).projectUuid;
}

export async function lockTask(tx: ExtendedTransactionClient, companyUuid: string, taskUuid: string) {
  const rows = await tx.$queryRaw<Array<{ uuid: string }>>`
    SELECT "uuid" FROM "Task" WHERE "uuid" = ${taskUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE
  `;
  return rows.length ? tx.task.findUnique({ where: { uuid: taskUuid } }) : null;
}

async function notification(
  task: Task,
  recipient: Actor,
  actor: Actor,
  action: TaskBlockNoticeAction,
  notice: TaskBlockNotice,
  agentMessage: (actorName: string) => string,
  pullRequest?: Pick<PullRequestLink, "repo" | "number" | "url">,
): Promise<NotificationCreateParams> {
  const { companyUuid, projectUuid } = task;
  const [project, names] = await Promise.all([
    prisma.project.findFirst({ where: { uuid: projectUuid, companyUuid }, select: { name: true } }),
    actor.type === SYSTEM_ACTOR.type ? null : batchResolveActorIdentities(companyUuid, [actor]),
  ]);
  const actorName = names ? oneLine(names.get(`${actor.type}:${actor.uuid}`)?.name ?? "Someone") : SYSTEM_ACTOR.name;
  const agent = recipient.type === "agent";
  return {
    companyUuid, projectUuid, projectName: project?.name ?? "",
    entityType: "task", entityUuid: task.uuid, entityTitle: oneLine(task.title),
    recipientType: recipient.type, recipientUuid: recipient.uuid,
    actorType: actor.type, actorUuid: actor.uuid, actorName,
    action: agent ? "mentioned" : action,
    resumeOwnSession: agent,
    message: agent ? agentMessage(actorName) : JSON.stringify(notice),
    ...(!agent && pullRequest && {
      details: { pullRequest: { repository: pullRequest.repo, number: pullRequest.number, url: pullRequest.url } },
    }),
  };
}

function activity(tx: ExtendedTransactionClient, task: Task, actor: Actor, action: ActivityAction, value: object) {
  return createActivityInTx(tx, {
    companyUuid: task.companyUuid, projectUuid: task.projectUuid, targetType: "task", targetUuid: task.uuid,
    actorType: actor.type, actorUuid: actor.uuid, action, value,
  });
}

async function commitChange<T>(
  task: Task,
  notify: NotificationCreateParams | null,
  change: (tx: ExtendedTransactionClient) => Promise<BlockChange<T>>,
): Promise<T> {
  let committed: BlockChange<T> | undefined;
  const commit: CommitNotification = async (write) => {
    const { changed, stored } = await prisma.$transaction(async (tx) => {
      const changed = await change(tx);
      return { changed, stored: changed.publish ? await write(tx) : null };
    });
    committed = changed;
    return stored;
  };
  try {
    if (notify) await createNotificationInCommit(notify, commit);
    else await commit(async () => null);
  } catch (error) {
    if (!committed) throw error;
    logger.error({ err: error, taskUuid: task.uuid }, "Task block saved, but live notification delivery failed");
  }
  if (!committed) throw new Error("The task block change was not committed");
  if (committed.publish) {
    committed.publish();
    eventBus.emitChange({
      companyUuid: task.companyUuid, projectUuid: task.projectUuid, entityType: "task", entityUuid: task.uuid, action: "updated",
    });
  }
  return committed.value;
}

async function resolveBlock(task: Task, tx: ExtendedTransactionClient) {
  return (await loadTaskBlocks(tx, task.companyUuid, [task]))(task);
}

export async function setTaskBlock(
  auth: AuthContext, taskUuid: string, input: unknown, { keepWaitingOn = false } = {},
): Promise<TaskBlock> {
  const projectUuid = await authorize(auth, taskUuid);
  const parsed = taskBlockInput.safeParse(input);
  if (!parsed.success) throw new ApiError("BAD_REQUEST", "Provide a reason of 1–500 characters and, if set, a valid recipient, an end time with a time zone and the link of a pull request.", 400);
  const { reason, waitingOn } = parsed.data;
  const until = parsed.data.until ? new Date(parsed.data.until) : null;
  const link = parsed.data.pullRequest ? parseLink(parsed.data.pullRequest) : null;
  let read: Awaited<ReturnType<typeof readPullRequest>> | undefined;
  const actor = { type: auth.type, uuid: auth.actorUuid };
  return retryChange(async () => {
    const found = await prisma.task.findFirst({
      where: { uuid: taskUuid, companyUuid: auth.companyUuid, projectUuid }, include: { blockedPullRequest: true },
    });
    if (!found) throw taskNotFound();
    const { blockedPullRequest: awaited, ...task } = found;
    const pullRequestChanged = link ? !awaited || !isSamePullRequest(awaited, link) : task.blockedPullRequestUuid !== null;
    // Not inside the transaction: the Git host can take seconds to answer.
    if (link && pullRequestChanged) read ??= await readPullRequest(auth.companyUuid, link);
    const waitingType = keepWaitingOn ? task.blockedWaitingType : waitingOn?.type ?? null;
    const waitingUuid = keepWaitingOn ? task.blockedWaitingUuid : waitingOn?.uuid ?? null;
    const recipientChanged = waitingType !== task.blockedWaitingType || waitingUuid !== task.blockedWaitingUuid;
    const notify = waitingOn && recipientChanged && (waitingOn.type !== actor.type || waitingOn.uuid !== actor.uuid)
      ? await notification(task, waitingOn, actor, "task_waits_for_you", { reason, until: until?.toISOString() }, (name) => [
          `${name} marked "${oneLine(task.title)}" as blocked. This task waits for you.`,
          `Reason: ${oneLine(reason)}`,
          ...(until ? [`End time: ${until.toISOString()}`] : []),
          ...(link ? [`Pull request: ${link.url}`] : []),
        ].join("\n"), link ?? undefined)
      : null;
    return commitChange(task, notify, async (tx) => {
      const current = await lockTask(tx, auth.companyUuid, taskUuid);
      if (!current || current.projectUuid !== projectUuid) throw taskNotFound();
      if (FINISHED_TASK_STATUSES.includes(current.status)) {
        throw new TaskBlockRefused("finished", "CONFLICT", "A finished task cannot be marked as blocked.", 409);
      }
      if (!sameBlock(task, current) || (notify && current.title !== task.title)) {
        throw new TaskChanged();
      }
      if (keepWaitingOn && !current.blockedAt) {
        throw new ApiError("CONFLICT", "This task’s block was cleared.", 409);
      }
      if (until && !(until.getTime() > Date.now())) {
        throw new TaskBlockRefused("endTimePast", "BAD_REQUEST", "The end time must be in the future.", 400);
      }
      if (waitingOn) {
        const [live, allowed] = await Promise.all([
          waitingOn.type === "user" ? tx.user.findFirst({
            where: { companyUuid: task.companyUuid, uuid: waitingOn.uuid, status: "active", deletedAt: null },
            select: { uuid: true },
          }) : true,
          canActorAccessProject(task.companyUuid, waitingOn, task.projectUuid, "viewer", tx),
        ]);
        if (!live || !allowed) {
          throw new TaskBlockRefused("recipientWithoutAccess", "BAD_REQUEST", "The recipient must be a person or agent who can view this project.", 400);
        }
      }
      if (current.blockedAt && current.blockedReason === reason && !recipientChanged && !pullRequestChanged
        && dateValue(current.blockedUntil) === dateValue(until)) {
        return { value: (await resolveBlock(current, tx))! };
      }
      const updated = await tx.task.update({
        where: { uuid: taskUuid },
        data: {
          blockedReason: reason,
          blockedAt: current.blockedAt ?? new Date(),
          blockedByType: current.blockedAt ? current.blockedByType : actor.type,
          blockedByUuid: current.blockedAt ? current.blockedByUuid : actor.uuid,
          blockedWaitingType: waitingType,
          blockedWaitingUuid: waitingUuid,
          blockedUntil: until,
          ...(pullRequestChanged && {
            blockedPullRequestUuid: link && await saveAwaited(tx, auth.companyUuid, link, read!), blockedPullRequestToldAt: null,
          }),
        },
      });
      const block = (await resolveBlock(updated, tx))!;
      const { publish } = await activity(tx, current, actor, current.blockedAt ? "block_changed" : "blocked", {
        reason, until: block.until, pullRequest: block.pullRequest?.name ?? null,
        waitingOn: block.waitingOn && { type: block.waitingOn.type, uuid: block.waitingOn.uuid, name: block.waitingOn.name },
      });
      return { value: block, publish };
    });
  });
}

async function stillWaiting(task: Task, db: ExtendedTransactionClient) {
  const [dependencies, set] = await Promise.all([
    db.taskDependency.findFirst({
      where: { taskUuid: task.uuid, dependsOn: { status: { notIn: FINISHED_TASK_STATUSES } } },
      select: { id: true },
    }),
    findWaitingSet(db, task),
  ]);
  return { hasDependencies: Boolean(dependencies), waitingForSet: Boolean(set) };
}

type MergedPullRequest = Pick<AwaitedPullRequest, "uuid" | "repo" | "number" | "url">;

const NOT_CLEARED = { cleared: false };

async function clearBlock(companyUuid: string, taskUuid: string, actor: Actor, options: {
  dueAt?: Date;
  /** Only while the task still waits for this pull request. */
  merged?: MergedPullRequest;
  projectUuid?: string;
}): Promise<{ cleared: boolean }> {
  const { dueAt, merged, projectUuid } = options;
  const isClearable = (task: Task) => task.blockedAt && !FINISHED_TASK_STATUSES.includes(task.status)
    && (!dueAt || (task.blockedUntil && task.blockedUntil <= dueAt))
    && (!merged || task.blockedPullRequestUuid === merged.uuid);
  return retryChange(async () => {
    const task = await prisma.task.findFirst({ where: { uuid: taskUuid, companyUuid, projectUuid } });
    if (!task) {
      if (dueAt || merged) return NOT_CLEARED;
      throw taskNotFound();
    }
    if (!isClearable(task)) return NOT_CLEARED;
    const canNotifyOwner = ["assigned", "in_progress"].includes(task.status);
    const owner = canNotifyOwner || (actor.type === "agent" && task.assignmentActivityUuid)
      ? await liveAssigneeOf(task)
      : null;
    const ownerCleared = owner?.type === actor.type && owner.uuid === actor.uuid;
    const recipient = canNotifyOwner && !ownerCleared ? owner : null;
    const waiting = recipient ? await stillWaiting(task, prisma) : null;
    const reason = task.blockedReason ?? "";
    const notify = recipient && waiting
      ? {
          ...await notification(task, recipient, actor, "task_unblocked", {
            reason, expired: Boolean(dueAt), ...waiting,
          }, (name) => [
            merged ? `"${oneLine(task.title)}" was unblocked because ${pullRequestName(merged)} was merged.`
              : dueAt ? `"${oneLine(task.title)}" was unblocked because its end time was reached.`
              : `${name} unblocked "${oneLine(task.title)}".`,
            `Previous reason: ${oneLine(reason)}`,
            ...(waiting.hasDependencies ? ["This task still waits for unfinished tasks."] : []),
            ...(waiting.waitingForSet ? ["This task’s set still waits for earlier sets."] : []),
            ...(!waiting.hasDependencies && !waiting.waitingForSet ? ["You can work on it now."] : []),
          ].join("\n"), merged),
          useAssignmentPinOrder: true,
          sessionAnchorHint: formatSessionAnchor("task", "task", taskUuid),
        }
      : null;
    const cancelsAssignment = notify !== null || (owner?.type === "agent" && ownerCleared);
    return commitChange(task, notify, async (tx) => {
      const current = await lockTask(tx, companyUuid, taskUuid);
      if (current && projectUuid && current.projectUuid !== projectUuid) throw taskNotFound();
      if (!current || !isClearable(current)) return { value: NOT_CLEARED };
      if (current.status !== task.status || current.assigneeType !== task.assigneeType || current.assigneeUuid !== task.assigneeUuid
        || current.assignmentActivityUuid !== task.assignmentActivityUuid || current.projectUuid !== task.projectUuid
        || !sameBlock(current, task)
        || (notify && (current.title !== task.title || current.cwdHost !== task.cwdHost || current.runtimeCwd !== task.runtimeCwd
          || current.ideaUuid !== task.ideaUuid || current.proposalUuid !== task.proposalUuid
          || current.taskSetUuid !== task.taskSetUuid))) {
        throw new TaskChanged();
      }
      if (waiting) {
        const lockedWaiting = await stillWaiting(current, tx);
        if (lockedWaiting.hasDependencies !== waiting.hasDependencies || lockedWaiting.waitingForSet !== waiting.waitingForSet) {
          throw new TaskChanged();
        }
      }
      await tx.task.update({
        where: { uuid: taskUuid },
        data: { ...CLEAR_TASK_BLOCK, ...(cancelsAssignment && { assignmentActivityUuid: null }) },
      });
      const { publish } = await activity(tx, current, actor, "unblocked", {
        reason: merged ? "pull_request_merged" : dueAt ? "end_time" : "manual", previousReason: current.blockedReason,
        ...(merged && { pullRequest: pullRequestName(merged) }),
      });
      return { value: { cleared: true }, publish };
    });
  });
}

export async function clearTaskBlock(auth: AuthContext, taskUuid: string): Promise<{ cleared: boolean }> {
  const projectUuid = await authorize(auth, taskUuid);
  return clearBlock(auth.companyUuid, taskUuid, { type: auth.type, uuid: auth.actorUuid }, { projectUuid });
}

/** Clears the block of a task that waits for this pull request, and wakes its agent. */
export const clearMergedBlock = (companyUuid: string, taskUuid: string, merged: MergedPullRequest) =>
  clearBlock(companyUuid, taskUuid, SYSTEM_ACTOR, { merged });

const EXPIRY_BATCH_SIZE = 100;

export async function pollTaskBlocks(now = new Date()): Promise<void> {
  let after: Prisma.TaskWhereInput["OR"];
  for (;;) {
    const due = await prisma.task.findMany({
      where: {
        blockedAt: { not: null }, blockedUntil: { lte: now }, status: { notIn: FINISHED_TASK_STATUSES },
        OR: after,
      },
      orderBy: [{ blockedUntil: "asc" }, { uuid: "asc" }],
      take: EXPIRY_BATCH_SIZE,
      select: { uuid: true, companyUuid: true, blockedUntil: true },
    });
    for (const task of due) {
      try {
        await clearBlock(task.companyUuid, task.uuid, SYSTEM_ACTOR, { dueAt: now });
      } catch (error) {
        logger.error({ err: error, taskUuid: task.uuid }, "Failed to expire task block");
      }
    }
    if (due.length < EXPIRY_BATCH_SIZE) break;

    // Advance even if an expiry failed or another request moved the last row.
    const last = due[due.length - 1];
    after = [
      { blockedUntil: { gt: last.blockedUntil! } },
      { blockedUntil: last.blockedUntil, uuid: { gt: last.uuid } },
    ];
  }
}
