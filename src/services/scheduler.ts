import type { Schedule } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { MAX_TICK_LATENESS_MS, runDueSchedule } from "@/services/schedule-runner.service";

const POLL_INTERVAL_MS = 30_000;
const TICK_CONCURRENCY = 4;
const TIMELY_PAGE_SIZE = TICK_CONCURRENCY * 4;
const TICK_PAGE_SIZE = TIMELY_PAGE_SIZE + TICK_CONCURRENCY;
const running = new Set<string>();
const timelyQueue = new Map<string, { schedule: Schedule; now?: Date; complete: () => void }>();
let timer: ReturnType<typeof setInterval> | undefined;
let fetching = false;
let timelyRunning = 0;
let overdueWork: Promise<void> | undefined;
let overdueCursor: { nextRunAt: Date; uuid: string } | undefined;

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

async function runOverduePage(cutoff: Date, take: number, pendingUuids: string[], now?: Date) {
  const overdue = await prisma.schedule.findMany({
    where: {
      enabled: true,
      uuid: { notIn: pendingUuids },
      nextRunAt: { lt: cutoff, gte: overdueCursor?.nextRunAt },
      OR: overdueCursor && [
        { nextRunAt: { gt: overdueCursor.nextRunAt } },
        { nextRunAt: overdueCursor.nextRunAt, uuid: { gt: overdueCursor.uuid } },
      ],
    },
    orderBy: [{ nextRunAt: "asc" }, { uuid: "asc" }],
    take,
  });
  const last = overdue.at(-1);
  // Cycle back after the last page so failed ticks retry without blocking later rows.
  overdueCursor = overdue.length === take && last?.nextRunAt
    ? { nextRunAt: last.nextRunAt, uuid: last.uuid }
    : undefined;

  for (const schedule of overdue) {
    if (!timelyQueue.has(schedule.uuid)) await runSchedule(schedule, now);
  }
}

export async function pollSchedules(now?: Date): Promise<void> {
  if (fetching) return;
  fetching = true;
  const started: Promise<void>[] = [];
  try {
    const asOf = now ?? new Date();
    const cutoff = new Date(asOf.getTime() - MAX_TICK_LATENESS_MS);
    expireTimelyQueue(asOf);

    const pendingUuids = [...running, ...timelyQueue.keys()];
    const timely = await prisma.schedule.findMany({
      where: {
        enabled: true,
        uuid: { notIn: pendingUuids },
        nextRunAt: { gte: cutoff, lte: asOf },
      },
      orderBy: { nextRunAt: "asc" },
      take: TIMELY_PAGE_SIZE,
    });

    for (const schedule of timely) {
      const { promise, resolve } = Promise.withResolvers<void>();
      timelyQueue.set(schedule.uuid, { schedule, now, complete: resolve });
      started.push(promise);
    }
    dispatchTimely();

    if (!overdueWork) {
      overdueWork = runOverduePage(cutoff, TICK_PAGE_SIZE - timely.length, pendingUuids, now)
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
  timer = setInterval(() => void pollSchedules(), POLL_INTERVAL_MS);
  timer.unref();
  void pollSchedules();
}

export function stopScheduler(): void {
  clearInterval(timer);
  timer = undefined;
  overdueCursor = undefined;
}
