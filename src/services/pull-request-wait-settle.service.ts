// Ends or questions the wait of blocked tasks for a pull request: a merge clears the block, a close without a merge is told. It looks at
// what is stored, never at what changed, so after a stop or a failed send the next pass does the same.
import type { AwaitedPullRequest } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { plain, sendOnce, wantsPullRequests, type NoticeTarget, type Recipient } from "./idea-notice.service";
import { awaitedStates, pullRequestName } from "./pull-request-wait.service";
import { WATCH_NOTICE_ACTIONS } from "./pull-request-watch.service";
import type { ResearchDb } from "./research-eligibility.service";
import { clearMergedBlock, lockTask } from "./task-block.service";
import { resolveLiveAssignee } from "./task.service";

const log = logger.child({ module: "pull-request-wait" });

/** The message that a pull request was closed, if this task still waits for it and nobody was told. */
async function planClosed(db: ResearchDb, taskUuid: string, awaitedUuid: string) {
  const task = await db.task.findFirst({
    where: { uuid: taskUuid, blockedPullRequestUuid: awaitedUuid, blockedPullRequestToldAt: null },
    include: { blockedPullRequest: true, project: { select: { name: true } } },
  });
  const awaited = task?.blockedPullRequest;
  if (!awaited) return null;
  const { companyUuid, projectUuid, title, project, assigneeType, assigneeUuid, blockedByType, blockedByUuid } = task;
  const [{ status }] = await awaitedStates(db, companyUuid, [awaited]);
  if (status !== "closed") return null;

  const target: NoticeTarget = { type: "task", uuid: taskUuid, title };
  const to = new Map<string, { recipient: Recipient; target: NoticeTarget }>();
  let isMuted = false;
  for (const [type, uuid] of [[assigneeType, assigneeUuid], [blockedByType, blockedByUuid]]) {
    const live = type && uuid ? await resolveLiveAssignee(companyUuid, { type, uuid }, db) : null;
    if (!live) continue;
    const recipient: Recipient = { type: live.type, uuid: live.uuid };
    if (recipient.type === "user" && !await wantsPullRequests(db, recipient)) isMuted = true;
    else to.set(live.uuid, { recipient, target });
  }
  const name = pullRequestName(awaited);
  return {
    companyUuid, projectUuid, projectName: project.name, to: [...to.values()], isMuted,
    text: [
      `PR ${plain(name)} was closed without a merge, and this task still waits for it: ${plain(awaited.url)}`,
      "Next: if the task doesn't need this PR any more, clear the block. If another PR replaces it, set the block again with that one. Otherwise end your turn: Chorus clears the block if this PR is opened again and merged.",
    ].join("\n"),
    details: { pullRequest: { repository: awaited.repo, number: awaited.number, url: awaited.url }, news: ["closed" as const] },
    pullRequests: [{ hostId: awaited.hostId, repoKey: awaited.repoKey, number: awaited.number }],
  };
}

type Plan = NonNullable<Awaited<ReturnType<typeof planClosed>>>;
const isSame = (a: Plan, b: Plan) => a.text === b.text && a.projectUuid === b.projectUuid
  && a.to.map(({ recipient }) => recipient.uuid).join() === b.to.map(({ recipient }) => recipient.uuid).join();

const ATTEMPTS = 3;

/** Tells the task's agent and whoever set the block, once. */
async function tellClosed(taskUuid: string, awaitedUuid: string): Promise<void> {
  // Another round only when the text or a recipient changed between the first look and the lock.
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const planned = await planClosed(prisma, taskUuid, awaitedUuid);
    if (!planned) return;
    const { isMuted, ...message } = planned;
    if (!message.to.length) {
      // Turned off counts as told. With nobody to tell, a later pass tries again.
      if (isMuted) await prisma.task.updateMany({ where: { uuid: taskUuid, blockedPullRequestUuid: awaitedUuid }, data: { blockedPullRequestToldAt: new Date() } });
      return;
    }
    const outcome = await sendOnce(
      { ...message, action: WATCH_NOTICE_ACTIONS.needs_work, asComment: message.to.some(({ recipient }) => recipient.type === "agent") },
      async (tx) => {
        await lockTask(tx, message.companyUuid, taskUuid);
        const now = await planClosed(tx, taskUuid, awaitedUuid);
        if (!now) return "stopped";
        return isSame(now, planned) ? "due" : "changed";
      },
      (tx, sentAt) => tx.task.update({ where: { uuid: taskUuid }, data: { blockedPullRequestToldAt: sentAt } }),
    );
    if (outcome !== "changed") return;
  }
}

/** Every pull request that a blocked task waits for, of one company or of all of them. */
export async function settleAwaited({ companyUuid, signal }: { companyUuid?: string; signal?: AbortSignal }): Promise<void> {
  const awaited = await prisma.awaitedPullRequest.findMany({
    where: { companyUuid, tasks: { some: {} } }, orderBy: { uuid: "asc" }, include: { tasks: { select: { uuid: true, blockedPullRequestToldAt: true }, orderBy: { uuid: "asc" } } },
  });
  const settle = async ({ tasks, ...pullRequest }: (typeof awaited)[number], status: string) => {
    for (const { uuid, blockedPullRequestToldAt: toldAt } of tasks) {
      if (signal?.aborted) return;
      await settleTask(uuid, toldAt, pullRequest, status).catch((err) => log.error({ err, taskUuid: uuid }, "Could not update a task that waits for a pull request"));
    }
  };
  for (const company of new Set(awaited.map((one) => one.companyUuid))) {
    const own = awaited.filter((one) => one.companyUuid === company);
    const states = await awaitedStates(prisma, company, own);
    for (const [index, one] of own.entries()) await settle(one, states[index].status);
  }
}

async function settleTask(taskUuid: string, toldAt: Date | null, awaited: AwaitedPullRequest, status: string): Promise<void> {
  if (status === "merged") await clearMergedBlock(awaited.companyUuid, taskUuid, awaited);
  else if (status === "closed") {
    if (!toldAt) await tellClosed(taskUuid, awaited.uuid);
  } else if (toldAt && status !== "unknown") {
    // Opened again, so a second close is told too.
    await prisma.task.updateMany({ where: { uuid: taskUuid, blockedPullRequestUuid: awaited.uuid }, data: { blockedPullRequestToldAt: null } });
  }
}
