import type { Schedule } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { MAX_TICK_LATENESS_MS, runDueSchedule } from "@/services/schedule-runner.service";

const POLL_INTERVAL_MS = 30_000;
const TICK_CONCURRENCY = 4;
const running = new Set<string>();
const timelyQueue = new Map<string, { schedule: Schedule; now?: Date; complete: () => void }>();
let timer: ReturnType<typeof setInterval> | undefined;
let fetching = false;
let timelyRunning = 0;
let overdueWork: Promise<void> | undefined;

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

export async function pollSchedules(now?: Date): Promise<void> {
  if (fetching) return;
  fetching = true;
  const started: Promise<void>[] = [];
  try {
    const asOf = now ?? new Date();
    const due = await prisma.schedule.findMany({
      where: { enabled: true, nextRunAt: { lte: asOf } },
      orderBy: { nextRunAt: "asc" },
    });
    const cutoff = asOf.getTime() - MAX_TICK_LATENESS_MS;
    // Expired queued ticks return to the database-backed overdue scan.
    expireTimelyQueue(asOf);
    const available = due.filter((schedule) => !running.has(schedule.uuid) && !timelyQueue.has(schedule.uuid));
    for (const schedule of available) {
      if (schedule.nextRunAt && schedule.nextRunAt.getTime() >= cutoff) {
        const { promise, resolve } = Promise.withResolvers<void>();
        timelyQueue.set(schedule.uuid, { schedule, now, complete: resolve });
        started.push(promise);
      }
    }
    dispatchTimely();

    // Keep scanning newly due rows while a long downtime scan works through
    // the missed backlog. Each process runs only one stale scan at a time.
    if (!overdueWork) {
      const overdue = available.filter((schedule) => schedule.nextRunAt && schedule.nextRunAt.getTime() < cutoff);
      if (overdue.length) {
        overdueWork = (async () => {
          for (const schedule of overdue) {
            if (!timelyQueue.has(schedule.uuid)) await runSchedule(schedule, now);
          }
        })().finally(() => { overdueWork = undefined; });
        started.push(overdueWork);
      }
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
}
