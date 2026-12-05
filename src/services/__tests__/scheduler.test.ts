import { afterEach, describe, expect, it, vi } from "vitest";

const { findMany, runDueSchedule } = vi.hoisted(() => ({
  findMany: vi.fn(),
  runDueSchedule: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: { schedule: { findMany } } }));
vi.mock("../schedule-runner.service", () => ({ MAX_TICK_LATENESS_MS: 90_000, runDueSchedule }));

import { pollSchedules, startScheduler, stopScheduler } from "../scheduler";

describe("scheduler", () => {
  afterEach(() => {
    stopScheduler();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it("does not start a timer or query schedules when disabled", () => {
    vi.stubEnv("CHORUS_SCHEDULER_ENABLED", "false");
    vi.useFakeTimers();

    startScheduler();

    expect(vi.getTimerCount()).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("starts once per process and polls again after 30 seconds", async () => {
    vi.stubEnv("CHORUS_SCHEDULER_ENABLED", "true");
    vi.useFakeTimers();
    findMany.mockResolvedValue([]);

    startScheduler();
    startScheduler();
    expect(vi.getTimerCount()).toBe(1);
    const initialQueries = findMany.mock.calls.length;

    await vi.advanceTimersByTimeAsync(30_000);

    expect(findMany).toHaveBeenCalledTimes(initialQueries + 1);
  });

  it("starts timely ticks before the downtime backlog", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const overdue = { uuid: "old", nextRunAt: new Date("2026-12-04T12:00:00Z") };
    const timely = { uuid: "fresh", nextRunAt: new Date("2026-12-05T11:59:30Z") };
    findMany.mockResolvedValue([overdue, timely]);

    await pollSchedules(now);

    expect(runDueSchedule.mock.calls).toEqual([[timely, now], [overdue, now]]);
  });

  it("polls newly due ticks while an overdue scan is still in flight", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const shortly = new Date("2026-12-05T12:00:30Z");
    const overdue = { uuid: "old", nextRunAt: new Date("2026-12-04T12:00:00Z") };
    const timely = { uuid: "fresh", nextRunAt: shortly };
    const overdueStarted = Promise.withResolvers<void>();
    const finishOverdue = Promise.withResolvers<void>();
    findMany.mockResolvedValueOnce([overdue]).mockResolvedValueOnce([overdue, timely]);
    runDueSchedule.mockImplementation((schedule) => {
      if (schedule !== overdue) return Promise.resolve(null);
      overdueStarted.resolve();
      return finishOverdue.promise;
    });

    const first = pollSchedules(now);
    try {
      await overdueStarted.promise;
      await pollSchedules(shortly);
      expect(runDueSchedule.mock.calls).toEqual([[overdue, now], [timely, shortly]]);
    } finally {
      finishOverdue.resolve();
      await first;
    }
  });

  it("admits newly due ticks while another timely tick occupies a worker", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const shortly = new Date("2026-12-05T12:00:30Z");
    const busy = { uuid: "busy", nextRunAt: now };
    const fresh = { uuid: "fresh", nextRunAt: shortly };
    const busyStarted = Promise.withResolvers<void>();
    const finishBusy = Promise.withResolvers<void>();
    findMany.mockResolvedValueOnce([busy]).mockResolvedValueOnce([busy, fresh]);
    runDueSchedule.mockImplementation((schedule) => {
      if (schedule !== busy) return Promise.resolve(null);
      busyStarted.resolve();
      return finishBusy.promise;
    });

    const first = pollSchedules(now);
    try {
      await busyStarted.promise;
      await pollSchedules(shortly);
      expect(runDueSchedule.mock.calls).toEqual([[busy, now], [fresh, shortly]]);
    } finally {
      finishBusy.resolve();
      await first;
    }
  });

  it("moves expired queued ticks into the overdue scan before filling free timely slots", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const later = new Date(now.getTime() + 91_000);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const busy = Array.from({ length: 4 }, (_, index) => ({ uuid: String(index), nextRunAt: now }));
    const backlog = { uuid: "backlog", nextRunAt: now };
    const fresh = { uuid: "fresh", nextRunAt: later };
    const workersStarted = Promise.withResolvers<void>();
    const releaseWorkers = Promise.withResolvers<void>();
    const overdueStarted = Promise.withResolvers<void>();
    const releaseOverdue = Promise.withResolvers<void>();
    const freshStarted = Promise.withResolvers<void>();
    findMany.mockResolvedValueOnce([...busy, backlog]).mockResolvedValueOnce([backlog, fresh]);
    let workerCount = 0;
    runDueSchedule.mockImplementation((schedule) => {
      if (schedule === backlog) {
        overdueStarted.resolve();
        return releaseOverdue.promise;
      }
      if (schedule === fresh) {
        freshStarted.resolve();
        return Promise.resolve(null);
      }
      if (++workerCount === 4) workersStarted.resolve();
      return releaseWorkers.promise;
    });

    const first = pollSchedules();
    await workersStarted.promise;
    vi.setSystemTime(later);
    const second = pollSchedules();
    try {
      await overdueStarted.promise;
      releaseWorkers.resolve();
      await freshStarted.promise;
      expect(runDueSchedule.mock.calls.map(([{ uuid }]) => uuid)).toEqual(["0", "1", "2", "3", "backlog", "fresh"]);
    } finally {
      releaseWorkers.resolve();
      releaseOverdue.resolve();
      await Promise.all([first, second]);
    }
  });

  it("passes the poll time to every due schedule even if one execution throws", async () => {
    vi.useFakeTimers();
    const now = new Date("2026-12-05T12:00:00Z");
    vi.setSystemTime(now);
    const failing = { uuid: "first", nextRunAt: now };
    const succeeding = { uuid: "second", nextRunAt: now };
    findMany.mockResolvedValue([failing, succeeding]);
    runDueSchedule.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(null);

    await pollSchedules(now);

    expect(runDueSchedule.mock.calls).toEqual([[failing, now], [succeeding, now]]);
  });
});
