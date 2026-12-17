import type { AtJob, Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api-handler";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { createActivityInTx } from "@/services/activity.service";
import { AT_JOB_STATE, withAtJobMutation, type AtJobActor } from "@/services/at-job.service";
import { createAtJobMissedNotificationInTx } from "@/services/notification-listener";
import { lockProjectAccess } from "@/services/project-access-preview.service";
import { MAX_TICK_LATENESS_MS } from "@/services/schedule-runner.service";
import { lockSchedule, lockScheduleCompany, type ScheduleTransaction } from "@/services/schedule.service";
import { createScheduledTaskInTx } from "@/services/scheduled-task.service";

type Trigger =
  | { type: "tick"; companyUuid: string; now?: Date }
  | { type: "manual"; companyUuid: string; actor: AtJobActor };

type RunResult =
  | { outcome: "created"; taskUuid: string; taskProjectUuid: string }
  | { outcome: "missed" }
  | { outcome: "failed"; error: string };

type CompletedRun = { result: RunResult; publish?: () => void | Promise<void> };

const log = logger.child({ module: "at-job-runner" });

async function markMissed(tx: ScheduleTransaction, job: AtJob): Promise<CompletedRun> {
  const { uuid, companyUuid, projectUuid, name } = job;
  await tx.atJob.update({ where: { uuid, companyUuid }, data: { state: AT_JOB_STATE.missed } });
  const missed = await createActivityInTx(tx, {
    companyUuid, projectUuid, targetType: "project", targetUuid: projectUuid,
    actorType: "system", actorUuid: uuid, action: "at_job_missed",
    value: { title: name, atJobUuid: uuid, atJobName: name, runAt: job.runAt.toISOString() },
  });
  const notification = await createAtJobMissedNotificationInTx(tx, job);
  return {
    result: { outcome: "missed" },
    publish: async () => {
      missed.publish();
      await notification?.publish();
    },
  };
}

async function executeInTx(
  tx: ScheduleTransaction,
  job: AtJob,
  trigger: Trigger,
): Promise<CompletedRun | null> {
  const { uuid, companyUuid, projectUuid, name, runAt } = job;
  const now = (trigger.type === "tick" ? trigger.now : undefined) ?? new Date();
  if (trigger.type === "tick") {
    if (!job.enabled || job.state !== AT_JOB_STATE.pending || runAt > now) return null;
    if (now.getTime() - runAt.getTime() > MAX_TICK_LATENESS_MS) return markMissed(tx, job);
  }

  // Roll back the claim and any partial task writes together. Holding the job
  // lock across the savepoint lets us record failure before another attempt.
  await tx.$executeRaw`SAVEPOINT at_job_effects`;
  let completed: CompletedRun | null;
  try {
    const claim = await tx.atJobClaim.createMany({
      data: { companyUuid, atJobUuid: uuid, scheduledFor: runAt },
      skipDuplicates: true,
    });
    completed = null;
    if (claim.count) {
      const created = await createScheduledTaskInTx(
        tx, job, trigger.type === "tick" ? runAt : now, { atJobName: name },
      );
      const activity = await createActivityInTx(tx, {
        companyUuid, projectUuid, targetType: "project", targetUuid: projectUuid,
        actorType: "system", actorUuid: uuid, action: "at_job_ran",
        value: { title: name, atJobUuid: uuid, atJobName: name, taskUuid: created.taskUuid, trigger: trigger.type },
      });
      // Prisma cascades to AtJobClaim. The advisory lock protects this transaction
      // from stale readers while the claim and parent disappear in the same commit.
      await tx.atJob.delete({ where: { uuid, companyUuid } });
      completed = {
        result: { outcome: "created", taskUuid: created.taskUuid, taskProjectUuid: projectUuid },
        publish: () => {
          created.publish();
          activity.publish();
        },
      };
    }
  } catch (error) {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT at_job_effects`;
    log.warn({ err: error, atJobUuid: uuid }, "At job execution failed");
    const message = error instanceof ApiError ? error.message : "Could not create scheduled task";
    await tx.atJob.update({ where: { uuid, companyUuid }, data: { lastError: message } });
    completed = { result: { outcome: "failed", error: message } };
  }
  await tx.$executeRaw`RELEASE SAVEPOINT at_job_effects`;
  return completed;
}

export async function executeAtJob(atJobUuid: string, trigger: Trigger): Promise<RunResult | null> {
  const { companyUuid } = trigger;
  const completed = trigger.type === "manual"
    ? await withAtJobMutation(companyUuid, trigger.actor, atJobUuid, (tx, job) => executeInTx(tx, job, trigger))
    : await prisma.$transaction(async (tx) => {
        await lockScheduleCompany(tx, companyUuid);
        await lockSchedule(tx, atJobUuid);
        const job = await tx.atJob.findUnique({ where: { uuid: atJobUuid, companyUuid } });
        if (!job) return null;
        await lockProjectAccess(tx, companyUuid, job.projectUuid);
        return executeInTx(tx, job, trigger);
      });
  try {
    await completed?.publish?.();
  } catch (error) {
    log.error({ err: error, atJobUuid }, "Could not publish committed at job events");
  }
  return completed?.result ?? null;
}

/** Run now on a pending job, or run late on a missed one. Skips the lateness rule. */
export async function runAtJobNow(companyUuid: string, actor: AtJobActor, uuid: string): Promise<RunResult> {
  const result = await executeAtJob(uuid, { type: "manual", companyUuid, actor });
  // Only reachable if a claim for this run time already exists, i.e. another run won.
  if (!result) throw new ApiError("CONFLICT", "At job has already run", 409);
  return result;
}

const DUE_ORDER = [{ runAt: "asc" }, { uuid: "asc" }] as const;
type Cursor = Pick<AtJob, "runAt" | "uuid">;
type PollLane = { cursor?: Cursor; work?: Promise<void> };
const timelyLane: PollLane = {};
const overdueLane: PollLane = {};

async function runDuePage(
  lane: PollLane,
  runAt: Prisma.DateTimeFilter<"AtJob">,
  take: number,
  now?: Date,
) {
  const where = { enabled: true, state: AT_JOB_STATE.pending, runAt };
  const orderBy = [...DUE_ORDER];
  const select = { uuid: true, companyUuid: true, runAt: true } as const;
  const cursor = lane.cursor;
  const jobs = await prisma.atJob.findMany({
    where: { ...where, OR: cursor && [
      { runAt: { gt: cursor.runAt } },
      { runAt: cursor.runAt, uuid: { gt: cursor.uuid } },
    ] },
    orderBy, take, select,
  });
  if (cursor && jobs.length < take) {
    // Use the rest of this poll's budget for older rows, including failed jobs.
    const wrapped = await prisma.atJob.findMany({
      where: {
        ...where,
        uuid: { notIn: jobs.map(({ uuid }) => uuid) },
        OR: [{ runAt: { lt: cursor.runAt } }, { runAt: cursor.runAt, uuid: { lte: cursor.uuid } }],
      },
      orderBy, take: take - jobs.length, select,
    });
    jobs.push(...wrapped);
  }
  // Resume at the last row considered even if its attempt failed.
  lane.cursor = jobs.length === take ? jobs.at(-1) : undefined;

  for (const { uuid, companyUuid } of jobs) {
    try {
      await executeAtJob(uuid, { type: "tick", companyUuid, now });
    } catch (error) {
      log.error({ err: error, atJobUuid: uuid }, "At job tick failed");
    }
  }
}

export async function pollAtJobs(now?: Date): Promise<void> {
  const asOf = now ?? new Date();
  const cutoff = new Date(asOf.getTime() - MAX_TICK_LATENESS_MS);
  // Give timely jobs their own bounded page so an outage backlog doesn't delay them.
  timelyLane.work ??= runDuePage(timelyLane, { gte: cutoff, lte: asOf }, 16, now)
    .catch((error) => log.error({ err: error }, "Timely at job poll failed"))
    .finally(() => { timelyLane.work = undefined; });
  overdueLane.work ??= runDuePage(overdueLane, { lt: cutoff }, 4, now)
    .catch((error) => log.error({ err: error }, "Overdue at job poll failed"))
    .finally(() => { overdueLane.work = undefined; });
  await Promise.all([timelyLane.work, overdueLane.work]);
}
