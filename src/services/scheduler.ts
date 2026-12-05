import type { Schedule } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { MAX_TICK_LATENESS_MS, runDueSchedule } from "@/services/schedule-runner.service";

const POLL_INTERVAL_MS = 30_000;
const TICK_CONCURRENCY = 4;
const queued = new Set<string>();
let timer: ReturnType<typeof setInterval> | undefined;
let fetching = false;
let timelyWork: Promise<void> | undefined;
let overdueWork: Promise<void> | undefined;

async function runBatch(schedules: Schedule[], concurrency: number, now?: Date) {
  for (let offset = 0; offset < schedules.length; offset += concurrency) {
    await Promise.all(schedules.slice(offset, offset + concurrency).map(async (schedule) => {
      if (queued.has(schedule.uuid)) return;
      queued.add(schedule.uuid);
      try {
        await runDueSchedule(schedule, now);
      } catch (error) {
        logger.error({ err: error, scheduleUuid: schedule.uuid }, "Schedule tick failed");
      } finally {
        queued.delete(schedule.uuid);
      }
    }));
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
    const available = due.filter((schedule) => !queued.has(schedule.uuid));
    if (!timelyWork) {
      const timely = available.filter((schedule) => schedule.nextRunAt && schedule.nextRunAt.getTime() >= cutoff);
      if (timely.length) {
        timelyWork = runBatch(timely, TICK_CONCURRENCY, now).finally(() => { timelyWork = undefined; });
        started.push(timelyWork);
      }
    }
    // Keep scanning newly due rows while a long downtime scan works through
    // the missed backlog. Each process runs only one stale scan at a time.
    if (!overdueWork) {
      const overdue = available.filter((schedule) => schedule.nextRunAt && schedule.nextRunAt.getTime() < cutoff);
      if (overdue.length) {
        overdueWork = runBatch(overdue, 1, now).finally(() => { overdueWork = undefined; });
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
