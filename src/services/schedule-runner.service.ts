import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { Schedule, ScheduleRun } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api-handler";
import { nextRuns } from "@/lib/cron";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { createActivityInTx } from "@/services/activity.service";
import { createGeneratedTaskCommentInTx } from "@/services/comment.service";
import { lockProjectAccess, tryLockProjectAccess } from "@/services/project-access-preview.service";
import {
  lockSchedule,
  lockScheduleCompany,
  pruneRuns,
  validateScheduleAssignee,
  withScheduleMutation,
  visibleScheduleTaskProjects,
  type ScheduleActor,
  type ScheduleTemplate,
} from "@/services/schedule.service";
import { AssigneeAccessError, assertAssigneeProjectAccess, claimTaskInTx, createAcceptanceCriteria, createTaskInTx } from "@/services/task.service";

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Trigger = "cron" | "manual";
type RunResult = Pick<ScheduleRun, "outcome"> & Partial<Pick<ScheduleRun, "taskUuid" | "missedCount" | "error">>;
type TickPlan = { next: Date | null; fields?: { outcome: "missed"; missedCount: number } | { outcome: "failed"; error: string } };
type CompletedRun = { run: ScheduleRun; publish?: () => void };
const log = logger.child({ module: "schedule-runner" });
export const MAX_TICK_LATENESS_MS = 90_000;

function localTime(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const day = `${fields.year}-${fields.month}-${fields.day}`;
  const time = `${fields.hour}:${fields.minute}`;
  return { date: day, time, datetime: `${day} ${time}` };
}

class DestinationAccessBusyError extends ApiError {
  constructor() {
    super("CONFLICT", "Destination project access is changing. Retry the schedule run.", 409);
  }
}

async function executeTick(tx: Tx, schedule: Schedule, scheduledFor: Date, manualActor?: ScheduleActor) {
  const { uuid, companyUuid, projectUuid, name, lastTaskUuid, createdByUuid, assigneeUuid } = schedule;
  const actorType = schedule.createdByType === "agent" ? "agent" : "user";
  let scheduleName = `Schedule "${name}"`;
  const local = localTime(scheduledFor, schedule.timezone);

  const previous = lastTaskUuid && (await tx.$queryRaw<{ uuid: string; projectUuid: string }[]>`
    SELECT uuid, "projectUuid" FROM "Task"
    WHERE uuid = ${lastTaskUuid} AND "companyUuid" = ${companyUuid}
      AND status IN ('open', 'assigned', 'in_progress')
    FOR UPDATE
  `)[0];

  if (previous) {
    if (previous.projectUuid !== projectUuid) {
      if (!(await tryLockProjectAccess(tx, companyUuid, previous.projectUuid))) {
        // Roll back the entire run, including the cron claim, before retrying.
        throw new DestinationAccessBusyError();
      }
      const creator = { type: actorType, uuid: createdByUuid };
      try {
        // The creator still needs editor permission to comment in the destination.
        await assertAssigneeProjectAccess(companyUuid, creator, previous.projectUuid, tx);
        if (manualActor && (manualActor.type !== creator.type || manualActor.uuid !== creator.uuid)) {
          await assertAssigneeProjectAccess(companyUuid, manualActor, previous.projectUuid, tx);
        }
      } catch (error) {
        if (!(error instanceof AssigneeAccessError)) throw error;
        return { fields: { outcome: "skipped", taskUuid: previous.uuid } };
      }
      const source = await tx.project.findFirst({
        where: { uuid: projectUuid, companyUuid }, select: { visibility: true },
      });
      // The destination can have viewers who cannot see the source schedule.
      if (source?.visibility === "private") scheduleName = "Schedule";
    }
    const comment = await createGeneratedTaskCommentInTx(tx, {
      companyUuid,
      targetUuid: previous.uuid,
      authorType: actorType,
      authorUuid: createdByUuid,
      content: `${scheduleName}: tick at ${local.datetime} (${schedule.timezone}) skipped, because this run is still active.`,
    }, previous.projectUuid);
    return { fields: { outcome: "skipped", taskUuid: previous.uuid }, publish: comment.publish };
  }

  await validateScheduleAssignee(companyUuid, projectUuid, assigneeUuid, tx);

  const template = schedule.template as unknown as ScheduleTemplate;
  const title = template.title.replace(/{{(date|time|datetime)}}/g, (_, key: keyof typeof local) => local[key]);
  const created = await createTaskInTx(tx, {
    companyUuid,
    projectUuid,
    createdByUuid,
    title,
    description: template.description,
    priority: template.priority,
    storyPoints: template.storyPoints,
  });
  const taskUuid = created.task.uuid;
  await createAcceptanceCriteria(taskUuid, template.acceptanceCriteriaItems, tx);
  const claimed = await claimTaskInTx(tx, {
    companyUuid,
    taskUuid,
    assigneeType: "agent",
    assigneeUuid,
    assignedByType: actorType,
    assignedByUuid: createdByUuid,
  });
  const assignment = await createActivityInTx(tx, {
    companyUuid,
    projectUuid,
    targetType: "task",
    targetUuid: taskUuid,
    actorType: "system",
    actorUuid: uuid,
    action: "assigned",
    value: { assigneeType: "agent", assigneeUuid, agentUuid: assigneeUuid, assignedBy: createdByUuid, scheduleName: name },
  });

  return {
    fields: { outcome: "created", taskUuid },
    publish: () => {
      assignment.publish();
      created.publish();
      claimed.publish();
    },
  };
}

async function recordRun(
  tx: Tx,
  schedule: Schedule,
  scheduledFor: Date,
  startedAt: Date,
  trigger: Trigger,
  { initialFields, manualActor }: { initialFields?: RunResult; manualActor?: ScheduleActor } = {},
): Promise<CompletedRun> {
  const { uuid: scheduleUuid, companyUuid } = schedule;
  const key = { scheduleUuid, scheduledFor };

  // A cron tick's unique key must be reserved before any task/notification
  // writes. ON CONFLICT leaves the transaction usable for a replay.
  const inserted = await tx.scheduleRun.createMany({
    data: { ...key, companyUuid, startedAt, trigger, outcome: "failed" },
    skipDuplicates: true,
  });
  const where = { scheduleUuid_scheduledFor: key };
  if (!inserted.count) return { run: await tx.scheduleRun.findUniqueOrThrow({ where }) };

  let fields = initialFields;
  let publish: (() => void) | undefined;
  if (!fields) {
    await tx.$executeRaw`SAVEPOINT schedule_run_effects`;
    try {
      ({ fields, publish } = await executeTick(tx, schedule, trigger === "cron" ? scheduledFor : startedAt, manualActor));
    } catch (error) {
      if (error instanceof DestinationAccessBusyError) throw error;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT schedule_run_effects`;
      log.warn({ err: error, scheduleUuid }, "Schedule tick failed");
      fields = { outcome: "failed", error: error instanceof ApiError ? error.message : "Could not create scheduled task" };
    }
    await tx.$executeRaw`RELEASE SAVEPOINT schedule_run_effects`;
  }

  const run = await tx.scheduleRun.update({ where, data: fields });
  await tx.schedule.update({
    where: { uuid: scheduleUuid, companyUuid },
    data: {
      lastRunAt: startedAt,
      lastRunOutcome: run.outcome,
      lastTaskUuid: run.outcome === "created" ? run.taskUuid : undefined,
    },
  });
  await pruneRuns(companyUuid, scheduleUuid, startedAt, tx);
  return { run, publish };
}

async function recordManualRun(tx: Tx, schedule: Schedule, now: Date, actor?: ScheduleActor): Promise<CompletedRun> {
  // Cron uses whole-minute keys. Concurrent manual requests can also share a
  // millisecond; give each request a free key while preserving its start time.
  let scheduledFor = now;
  while (
    scheduledFor.getTime() % 60_000 === 0 ||
    await tx.scheduleRun.findUnique({
      where: { scheduleUuid_scheduledFor: { scheduleUuid: schedule.uuid, scheduledFor } },
      select: { uuid: true },
    })
  ) {
    scheduledFor = new Date(scheduledFor.getTime() + 1);
  }
  return recordRun(tx, schedule, scheduledFor, now, "manual", { manualActor: actor });
}

async function withLockedSchedule<T>(
  schedule: Schedule,
  run: (tx: Tx, current: Schedule) => Promise<T>,
): Promise<T | null> {
  return prisma.$transaction(async (tx) => {
    await lockScheduleCompany(tx, schedule.companyUuid);
    await lockSchedule(tx, schedule.uuid);
    const current = await tx.schedule.findFirst({ where: { uuid: schedule.uuid, companyUuid: schedule.companyUuid } });
    return current ? run(tx, current) : null;
  });
}

function publishRun(result: CompletedRun) {
  try {
    result.publish?.();
  } catch (error) {
    log.error({ err: error, scheduleUuid: result.run.scheduleUuid }, "Failed to publish committed schedule run");
  }
  return result.run;
}

function failedRun(schedule: Schedule, scheduledFor: Date, trigger: Trigger, startedAt: Date, error: unknown): ScheduleRun {
  // Infrastructure errors roll back the transaction, including any cron
  // claim, so the next poll can retry. The returned failure is transient.
  log.error({ err: error, scheduleUuid: schedule.uuid }, "Could not commit schedule run");
  return {
    uuid: randomUUID(), companyUuid: schedule.companyUuid, scheduleUuid: schedule.uuid,
    scheduledFor, startedAt, trigger, outcome: "failed", taskUuid: null, missedCount: null,
    error: error instanceof ApiError ? error.message : "Could not commit schedule run",
  };
}

export async function runTick(schedule: Schedule, scheduledFor: Date, trigger: Trigger, now?: Date): Promise<ScheduleRun> {
  const asOf = now ?? new Date();
  try {
    const plan = trigger === "cron" ? await planTick(schedule, scheduledFor, asOf) : null;
    const result = await withLockedSchedule(schedule, async (tx, current) => {
      if (!plan) {
        await lockProjectAccess(tx, current.companyUuid, current.projectUuid);
        return recordManualRun(tx, current, scheduledFor);
      }
      const previous = await tx.scheduleRun.findUnique({
        where: { scheduleUuid_scheduledFor: { scheduleUuid: current.uuid, scheduledFor } },
      });
      if (previous) return { run: previous };
      return claimAndRecord(tx, schedule, current, scheduledFor, plan, now);
    });
    if (!result) {
      return failedRun(schedule, scheduledFor, trigger, asOf, new ApiError("CONFLICT", "Schedule tick is no longer due", 409));
    }
    return publishRun(result);
  } catch (error) {
    return failedRun(schedule, scheduledFor, trigger, asOf, error);
  }
}

export async function runNow(
  companyUuid: string,
  actor: ScheduleActor,
  uuid: string,
): Promise<ScheduleRun & { taskProjectUuid?: string | null }> {
  const result = await withScheduleMutation(companyUuid, actor, uuid, async (tx, current, auth) => {
    const completed = await recordManualRun(tx, current, new Date(), actor);
    let taskProjectUuid = completed.run.outcome === "created" ? current.projectUuid : null;
    if (completed.run.outcome === "skipped" && completed.run.taskUuid) {
      const visible = await visibleScheduleTaskProjects(auth, [completed.run.taskUuid], [current.projectUuid], tx);
      taskProjectUuid = visible.get(completed.run.taskUuid) ?? null;
    }
    return { ...completed, taskProjectUuid };
  });
  const run = publishRun(result);
  return { ...run, taskUuid: result.taskProjectUuid ? run.taskUuid : null, taskProjectUuid: result.taskProjectUuid };
}

async function missedTicks(schedule: Schedule, due: Date, now: Date) {
  let cursor = due;
  let count = 1;
  for (;;) {
    // Batch enumeration uses the schedule's cron semantics, including DST.
    const batch = nextRuns(schedule.cron, schedule.timezone, cursor, 256);
    if (!batch.length) return { next: null, count };
    for (const date of batch) {
      if (date > now) return { next: date, count };
      count++;
    }
    cursor = batch[batch.length - 1];
    await setImmediate();
  }
}

// A long outage can require scanning thousands of ticks. Plan outside the
// transaction, then check that the schedule still uses the same cadence.
async function planTick(schedule: Schedule, due: Date, now: Date): Promise<TickPlan> {
  try {
    if (now.getTime() - due.getTime() > MAX_TICK_LATENESS_MS) {
      const missed = await missedTicks(schedule, due, now);
      return { next: missed.next, fields: { outcome: "missed", missedCount: missed.count } };
    }
    const [next = null] = nextRuns(schedule.cron, schedule.timezone, due, 1);
    return { next };
  } catch (error) {
    log.error({ err: error, scheduleUuid: schedule.uuid }, "Could not compute schedule cadence");
    return { next: null, fields: { outcome: "failed", error: "Could not compute schedule cadence" } };
  }
}

async function claimAndRecord(
  tx: Tx,
  snapshot: Schedule,
  current: Schedule,
  due: Date,
  { next, fields }: TickPlan,
  now?: Date,
): Promise<CompletedRun | null> {
  if (!current.enabled || current.nextRunAt?.getTime() !== due.getTime()
    || current.cron !== snapshot.cron || current.timezone !== snapshot.timezone) return null;

  // Project deletion locks the project before cascading to its schedules.
  await lockProjectAccess(tx, current.companyUuid, current.projectUuid);
  const startedAt = now ?? new Date();
  if (due > startedAt) return null;

  // Recheck the cutoff after waiting for the locks. For an existing missed
  // plan only the first previously-future tick and later ones need recounting.
  if (!fields && startedAt.getTime() - due.getTime() > MAX_TICK_LATENESS_MS) {
    ({ next, fields } = await planTick(current, due, startedAt));
  } else if (fields?.outcome === "missed" && next && next <= startedAt) {
    const more = await missedTicks(current, next, startedAt);
    fields = { outcome: "missed", missedCount: fields.missedCount + more.count };
    next = more.next;
  }

  const claimed = await tx.$queryRaw<{ uuid: string }[]>`
    UPDATE "Schedule"
    SET "nextRunAt" = ${next}, "updatedAt" = ${startedAt}
    WHERE uuid = ${current.uuid} AND "nextRunAt" = ${due} AND enabled
    RETURNING uuid
  `;
  if (!claimed.length) return null;
  return recordRun(tx, current, due, startedAt, "cron", { initialFields: fields });
}

export async function runDueSchedule(schedule: Schedule, now?: Date): Promise<ScheduleRun | null> {
  const due = schedule.nextRunAt;
  const asOf = now ?? new Date();
  if (!due || due > asOf) return null;
  try {
    const plan = await planTick(schedule, due, asOf);
    const result = await withLockedSchedule(schedule, (tx, current) =>
      claimAndRecord(tx, schedule, current, due, plan, now),
    );
    return result ? publishRun(result) : null;
  } catch (error) {
    if (error instanceof DestinationAccessBusyError) return null;
    return failedRun(schedule, due, "cron", asOf, error);
  }
}
