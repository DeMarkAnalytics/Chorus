import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { runDueSchedule } from "@/services/schedule-runner.service";

const POLL_INTERVAL_MS = 30_000;
let timer: ReturnType<typeof setInterval> | undefined;
let polling = false;

export async function pollSchedules(now?: Date): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    const due = await prisma.schedule.findMany({
      where: { enabled: true, nextRunAt: { lte: now ?? new Date() } },
      orderBy: { nextRunAt: "asc" },
    });
    for (const schedule of due) {
      try {
        await runDueSchedule(schedule, now ?? new Date());
      } catch (error) {
        logger.error({ err: error, scheduleUuid: schedule.uuid }, "Schedule tick failed");
      }
    }
  } catch (error) {
    logger.error({ err: error }, "Schedule poll failed");
  } finally {
    polling = false;
  }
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
