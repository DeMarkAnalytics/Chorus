import type { AtJob } from "@/generated/prisma/client";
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

const DUE_ORDER = [{ runAt: "asc" }, { uuid: "asc" }] as const;
let timelyWork: Promise<void> | undefined;
let overdueWork: Promise<void> | undefined;

async function runDuePage(asOf: Date, cutoff: Date, overdue: boolean, now?: Date) {
  const jobs = await prisma.atJob.findMany({
    where: {
      enabled: true,
      state: AT_JOB_STATE.pending,
      runAt: overdue ? { lt: cutoff } : { gte: cutoff, lte: asOf },
    },
    orderBy: [...DUE_ORDER],
    take: overdue ? 4 : 16,
    select: { uuid: true, companyUuid: true },
  });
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
  timelyWork ??= runDuePage(asOf, cutoff, false, now)
    .catch((error) => log.error({ err: error }, "Timely at job poll failed"))
    .finally(() => { timelyWork = undefined; });
  overdueWork ??= runDuePage(asOf, cutoff, true, now)
    .catch((error) => log.error({ err: error }, "Overdue at job poll failed"))
    .finally(() => { overdueWork = undefined; });
  await Promise.all([timelyWork, overdueWork]);
}
