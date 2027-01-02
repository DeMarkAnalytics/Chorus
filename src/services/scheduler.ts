import type { Prisma, Schedule } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { pollAtJobs } from "@/services/at-job-runner.service";
import { pollTaskBlocks } from "@/services/task-block.service";
import { pollStopWakes } from "@/services/pending-wake.service";
import { pollMissedWakes } from "@/services/missed-wake.service";
import { MAX_TICK_LATENESS_MS, runDueSchedule } from "@/services/schedule-runner.service";

const POLL_INTERVAL_MS = 30_000;
let taskBlocksReadyAt = 0;
let pollingTaskBlocks: Promise<void> | undefined;
const TICK_CONCURRENCY = 4;
const TIMELY_PAGE_SIZE = TICK_CONCURRENCY * 4;
const TICK_PAGE_SIZE = TIMELY_PAGE_SIZE + TICK_CONCURRENCY;
const DUE_ORDER = [{ nextRunAt: "asc" }, { uuid: "asc" }] as const;
type ScheduleCursor = { nextRunAt: Date; uuid: string };

const running = new Set<string>();
const timelyQueue = new Map<string, { schedule: Schedule; now?: Date; complete: () => void }>();
let timer: ReturnType<typeof setInterval> | undefined;
let fetching = false;
let timelyRunning = 0;
let overdueWork: Promise<void> | undefined;
let timelyCursor: ScheduleCursor | undefined;
let expiringCursor: ScheduleCursor | undefined;
let overdueCursor: ScheduleCursor | undefined;

async function runSchedule(schedule: Schedule, now?: Date) {
  if (running.has(schedule.uuid)) return;
  running.add(schedule.uuid);
  try {
    await runDueSchedule(schedule, now);
  } catch (error) {
    logger.error({ err: error, scheduleUuid: schedule.uuid }, "Schedule tick failed");
  } finally {
    running.delete(schedule.uuid);
  }
}

function expireTimelyQueue(asOf?: Date): void {
  for (const [uuid, { schedule, now, complete }] of timelyQueue) {
    const cutoff = (asOf ?? now ?? new Date()).getTime() - MAX_TICK_LATENESS_MS;
    if (!schedule.nextRunAt || schedule.nextRunAt.getTime() < cutoff) {
      timelyQueue.delete(uuid);
      complete();
    }
  }
}

function dispatchTimely() {
  expireTimelyQueue();
  for (const [uuid, { schedule, now, complete }] of timelyQueue) {
    if (timelyRunning >= TICK_CONCURRENCY) break;
    timelyQueue.delete(uuid);
    timelyRunning++;
    void runSchedule(schedule, now).finally(() => {
      timelyRunning--;
      complete();
      dispatchTimely();
    });
  }
}

function afterCursor(cursor: ScheduleCursor) {
  return [
    { nextRunAt: { gt: cursor.nextRunAt } },
    { nextRunAt: cursor.nextRunAt, uuid: { gt: cursor.uuid } },
  ];
}

function nextCursor(page: Schedule[], take: number): ScheduleCursor | undefined {
  const last = page.at(-1);
  // Cycle back after the last page so failed ticks retry without blocking later rows.
  return page.length === take && last?.nextRunAt
    ? { nextRunAt: last.nextRunAt, uuid: last.uuid }
    : undefined;
}

async function readTimelyWindow(
  where: Prisma.ScheduleWhereInput,
  take: number,
  cursor: ScheduleCursor | undefined,
  pendingUuids: string[],
  admit: (page: Schedule[]) => void,
) {
  const page = await prisma.schedule.findMany({
    where: { ...where, enabled: true, uuid: { notIn: pendingUuids } },
    orderBy: [...DUE_ORDER],
    take,
  });
  admit(page);

  const remaining = take - page.length;
  if (!cursor || remaining === 0) return nextCursor(page, take);

  try {
    const wrapped = await prisma.schedule.findMany({
      where: { enabled: true, nextRunAt: where.nextRunAt, uuid: { notIn: pendingUuids } },
      orderBy: [...DUE_ORDER],
      take: remaining,
    });
    admit(wrapped);
    return nextCursor(wrapped, remaining);
  } catch (error) {
    logger.error({ err: error }, "Additional timely schedule lookup failed");
    return undefined;
  }
}

async function runOverduePage(cutoff: Date, take: number, pendingUuids: string[], now?: Date) {
  const overdue = await prisma.schedule.findMany({
    where: {
      enabled: true,
      uuid: { notIn: pendingUuids },
      nextRunAt: { lt: cutoff, gte: overdueCursor?.nextRunAt },
      OR: overdueCursor && afterCursor(overdueCursor),
    },
    orderBy: [...DUE_ORDER],
    take,
  });
  overdueCursor = nextCursor(overdue, take);

  for (const schedule of overdue) {
    if (!timelyQueue.has(schedule.uuid)) await runSchedule(schedule, now);
  }
}

export async function pollSchedules(now?: Date): Promise<void> {
  if (fetching) return;
  fetching = true;
  const started: Promise<void>[] = [pollAtJobs(now), pollStopWakes(now), pollMissedWakes(now)];
  try {
    const asOf = now ?? new Date();
    if (!pollingTaskBlocks && asOf.getTime() >= taskBlocksReadyAt) {
      pollingTaskBlocks = pollTaskBlocks(asOf)
        .catch((err) => logger.error({ err }, "Task block poll failed"))
        .finally(() => { pollingTaskBlocks = undefined; });
      started.push(pollingTaskBlocks);
    }
    const cutoff = new Date(asOf.getTime() - MAX_TICK_LATENESS_MS);
    expireTimelyQueue(asOf);

    const pendingUuids = [...running, ...timelyQueue.keys()];
    let timelyCount = 0;
    function admit(page: Schedule[]) {
      timelyCount += page.length;
      for (const schedule of page) {
        pendingUuids.push(schedule.uuid);
        const { promise, resolve } = Promise.withResolvers<void>();
        timelyQueue.set(schedule.uuid, { schedule, now, complete: resolve });
        started.push(promise);
      }
      dispatchTimely();
    }

    // Ticks near the cutoff can use the full budget before newer ticks are read.
    const deadline = new Date(cutoff.getTime() + POLL_INTERVAL_MS);
    const cursor = timelyCursor;
    const deadlineCursor = [expiringCursor, cursor].find(
      (position) => position && position.nextRunAt >= cutoff && position.nextRunAt <= deadline,
    );
    expiringCursor = await readTimelyWindow({
      nextRunAt: { gte: cutoff, lte: deadline },
      OR: deadlineCursor && [
        { nextRunAt: { lt: deadlineCursor.nextRunAt } },
        ...afterCursor(deadlineCursor),
      ],
    }, TICK_PAGE_SIZE, deadlineCursor, pendingUuids, admit);

    if (timelyCount < TIMELY_PAGE_SIZE) {
      const regularCursor = cursor && cursor.nextRunAt > deadline ? cursor : undefined;
      timelyCursor = await readTimelyWindow({
        nextRunAt: { gt: deadline, lte: asOf },
        OR: regularCursor && afterCursor(regularCursor),
      }, TIMELY_PAGE_SIZE - timelyCount, regularCursor, pendingUuids, admit);
    }

    const remaining = TICK_PAGE_SIZE - timelyCount;
    if (!overdueWork && remaining > 0) {
      overdueWork = runOverduePage(cutoff, remaining, pendingUuids, now)
        .catch((error) => logger.error({ err: error }, "Overdue schedule poll failed"))
        .finally(() => { overdueWork = undefined; });
      started.push(overdueWork);
    }
  } catch (error) {
    logger.error({ err: error }, "Schedule poll failed");
  } finally {
    fetching = false;
  }
  await Promise.all(started);
}

export function startScheduler(): void {
  if (process.env.CHORUS_SCHEDULER_ENABLED === "false" || timer !== undefined) return;
  taskBlocksReadyAt = Date.now() + 60_000;
  timer = setInterval(() => void pollSchedules(), POLL_INTERVAL_MS);
  timer.unref();
  void pollSchedules();
}

export function stopScheduler(): void {
  clearInterval(timer);
  timer = undefined;
  taskBlocksReadyAt = 0;
  timelyCursor = undefined;
  expiringCursor = undefined;
  overdueCursor = undefined;
}
