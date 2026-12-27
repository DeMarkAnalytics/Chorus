import { afterEach, describe, expect, it, vi } from "vitest";

const { findMany, runDueSchedule } = vi.hoisted(() => ({
  findMany: vi.fn(),
  runDueSchedule: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: { schedule: { findMany } } }));
vi.mock("../at-job-runner.service", () => ({ pollAtJobs: vi.fn() }));
vi.mock("../task-block.service", () => ({ pollTaskBlocks: vi.fn(async () => {}) }));
vi.mock("../pending-wake.service", () => ({ pollStopWakes: vi.fn() }));
vi.mock("../schedule-runner.service", () => ({ MAX_TICK_LATENESS_MS: 90_000, runDueSchedule }));

import { pollTaskBlocks } from "../task-block.service";
import { pollAtJobs } from "../at-job-runner.service";
import { pollSchedules, startScheduler, stopScheduler } from "../scheduler";

type DueSchedule = { uuid: string; nextRunAt: Date };
type DueQuery = {
  where: {
    uuid?: { notIn: string[] };
    nextRunAt: { gt?: Date; lt?: Date; gte?: Date; lte?: Date };
    OR?: { nextRunAt: Date | { gt?: Date; lt?: Date }; uuid?: { gt: string } }[];
  };
  orderBy: { nextRunAt: "asc" } | [{ nextRunAt: "asc" }, { uuid: "asc" }];
  take?: number;
};

function mockDueSchedules(schedules: DueSchedule[]) {
  findMany.mockImplementation(async ({ where, orderBy, take }: DueQuery) => {
    const { gt, lt, gte, lte } = where.nextRunAt;
    const due = schedules.filter(({ uuid, nextRunAt }) =>
      !where.uuid?.notIn.includes(uuid)
      && (!gt || nextRunAt > gt)
      && (!lt || nextRunAt < lt)
      && (!gte || nextRunAt >= gte)
      && (!lte || nextRunAt <= lte)
      && (!where.OR || where.OR.some(({ nextRunAt: bound, uuid: after }) =>
        bound instanceof Date
          ? nextRunAt.getTime() === bound.getTime() && (!after || uuid > after.gt)
          : (!bound.gt || nextRunAt > bound.gt) && (!bound.lt || nextRunAt < bound.lt),
      )),
    );
    return due.sort((a, b) =>
      a.nextRunAt.getTime() - b.nextRunAt.getTime()
      || (Array.isArray(orderBy) ? a.uuid.localeCompare(b.uuid) : 0),
    ).slice(0, take);
  });
}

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
    expect(pollAtJobs).not.toHaveBeenCalled();
  });

  it("starts once per process and polls again after 30 seconds", async () => {
    vi.stubEnv("CHORUS_SCHEDULER_ENABLED", "true");
    vi.useFakeTimers();
    findMany.mockResolvedValue([]);

    startScheduler();
    startScheduler();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(pollAtJobs).toHaveBeenCalledTimes(1);
    const initialQueries = findMany.mock.calls.length;
    expect(initialQueries).toBe(3);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(findMany).toHaveBeenCalledTimes(initialQueries * 2);
    expect(pollAtJobs).toHaveBeenCalledTimes(2);
  });

  it("allows daemons one minute to reconnect before expiring task blocks after startup", async () => {
    vi.stubEnv("CHORUS_SCHEDULER_ENABLED", "true");
    const started = new Date("2026-12-27T10:00:00Z");
    vi.useFakeTimers({ now: started });
    findMany.mockResolvedValue([]);

    startScheduler();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(pollTaskBlocks).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(pollTaskBlocks).toHaveBeenCalledExactlyOnceWith(new Date(started.getTime() + 60_000));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pollTaskBlocks).toHaveBeenCalledTimes(2);
  });

  it("starts timely ticks before the downtime backlog", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const overdue = { uuid: "old", nextRunAt: new Date("2026-12-04T12:00:00Z") };
    const timely = { uuid: "fresh", nextRunAt: new Date("2026-12-05T11:59:30Z") };
    mockDueSchedules([overdue, timely]);

    await pollSchedules(now);

    expect(runDueSchedule.mock.calls).toEqual([[timely, now], [overdue, now]]);
  });

  it("reads at most 20 due rows per poll and drains the backlog without duplicate runs", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const overdue = Array.from({ length: 35 }, (_, index) => ({
      uuid: `overdue-${index}`,
      nextRunAt: new Date(now.getTime() - 180_000 + index * 1_000),
    }));
    const timely = Array.from({ length: 8 }, (_, index) => ({
      uuid: `timely-${index}`,
      nextRunAt: now,
    }));
    const schedules = [...timely, ...overdue.toReversed()];
    mockDueSchedules(schedules);
    runDueSchedule.mockImplementation(async (schedule: DueSchedule) => {
      schedule.nextRunAt = new Date(now.getTime() + 3_600_000);
    });

    async function readPoll(asOf: Date) {
      const firstQuery = findMany.mock.results.length;
      await pollSchedules(asOf);
      const pages: DueSchedule[][] = await Promise.all(
        findMany.mock.results.slice(firstQuery).map(({ value }) => value),
      );
      return pages.flat().map(({ uuid }) => uuid);
    }

    expect(await readPoll(now)).toEqual([...timely, ...overdue.slice(0, 12)].map(({ uuid }) => uuid));
    expect(await readPoll(new Date(now.getTime() + 30_000))).toEqual(overdue.slice(12, 32).map(({ uuid }) => uuid));
    expect(await readPoll(new Date(now.getTime() + 60_000))).toEqual(overdue.slice(32).map(({ uuid }) => uuid));
    expect(runDueSchedule.mock.calls.map(([{ uuid }]) => uuid).sort()).toEqual(
      schedules.map(({ uuid }) => uuid).sort(),
    );
  });

  it("continues past a page of overdue rows that need to be retried", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const nextRunAt = new Date(now.getTime() - 120_000);
    const retrying = Array.from({ length: 20 }, (_, index) => ({
      uuid: `retry-${String(index).padStart(2, "0")}`,
      nextRunAt,
    }));
    const healthy = { uuid: "z-healthy", nextRunAt };
    mockDueSchedules([healthy, ...retrying]);
    runDueSchedule.mockImplementation(async (schedule: DueSchedule) => {
      if (schedule === healthy) schedule.nextRunAt = new Date(now.getTime() + 3_600_000);
    });

    await pollSchedules(now);
    await pollSchedules(new Date(now.getTime() + 30_000));
    await pollSchedules(new Date(now.getTime() + 60_000));

    expect(runDueSchedule.mock.calls.map(([{ uuid }]) => uuid)).toEqual(
      [...retrying, healthy, ...retrying].map(({ uuid }) => uuid),
    );
  });

  it.each([[1, 0], [1, 1], [1, 16], [5, 16]])(
    "retries %s expiring timely ticks with %s fresh rows",
    async (retryCount, freshCount) => {
      const now = new Date("2026-12-05T12:00:00Z");
      const schedules = Array.from({ length: 32 }, (_, index) => ({
        uuid: `timely-${String(index).padStart(2, "0")}`,
        nextRunAt: now,
      }));
      const retrying = schedules.slice(0, retryCount);
      const fresh = Array.from({ length: freshCount }, (_, index) => ({
        uuid: `fresh-${String(index).padStart(2, "0")}`,
        nextRunAt: new Date(now.getTime() + 61_000),
      }));
      mockDueSchedules([...fresh, ...schedules.toReversed()]);
      runDueSchedule.mockImplementation(async (schedule: DueSchedule, asOf: Date) => {
        if (!retrying.includes(schedule) || asOf.getTime() >= now.getTime() + 61_000) {
          schedule.nextRunAt = new Date(now.getTime() + 3_600_000);
        }
      });

      await pollSchedules(new Date(now.getTime() + 1_000));
      await pollSchedules(new Date(now.getTime() + 31_000));
      await pollSchedules(new Date(now.getTime() + 61_000));

      expect(runDueSchedule.mock.calls.map(([{ uuid }]) => uuid)).toEqual(
        [...schedules, ...retrying, ...fresh.slice(0, 16 - retryCount)].map(({ uuid }) => uuid),
      );
      await pollSchedules(new Date(now.getTime() + 91_000));
      expect(runDueSchedule.mock.calls.map(([{ uuid }]) => uuid)).toEqual(
        [...schedules, ...retrying, ...fresh].map(({ uuid }) => uuid),
      );
    },
  );

  it("uses the full poll budget for ticks about to expire", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const schedules = Array.from({ length: 21 }, (_, index) => ({
      uuid: String(index).padStart(2, "0"),
      nextRunAt: new Date(now.getTime() - 89_000),
    }));
    mockDueSchedules(schedules);
    runDueSchedule.mockImplementation(async (schedule: DueSchedule) => {
      schedule.nextRunAt = new Date(now.getTime() + 3_600_000);
    });

    await pollSchedules(now);

    expect(runDueSchedule.mock.calls.map(([{ uuid }]) => uuid)).toEqual(
      schedules.slice(0, 20).map(({ uuid }) => uuid),
    );
    expect(findMany.mock.calls.map(([{ take }]) => take)).toEqual([20]);
  });

  it("keeps scanning past retrying rows even when their ticks are about to expire", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const schedules = Array.from({ length: 33 }, (_, index) => ({
      uuid: String(index).padStart(2, "0"),
      nextRunAt: now,
    }));
    mockDueSchedules(schedules);
    runDueSchedule.mockImplementation(async (schedule: DueSchedule) => {
      if (schedule.uuid >= "20") schedule.nextRunAt = new Date(now.getTime() + 3_600_000);
    });

    await pollSchedules(new Date(now.getTime() + 1_000));
    await pollSchedules(new Date(now.getTime() + 31_000));
    await pollSchedules(new Date(now.getTime() + 61_000));

    expect(runDueSchedule.mock.calls.filter(([{ uuid }]) => uuid === "32")).toEqual(
      [[schedules[32], new Date(now.getTime() + 61_000)]],
    );
  });

  it("continues a full expiring page at the next poll", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const nextRunAt = new Date(now.getTime() - 60_000);
    const retrying = Array.from({ length: 20 }, (_, index) => ({
      uuid: `retry-${String(index).padStart(2, "0")}`,
      nextRunAt,
    }));
    const healthy = { uuid: "z-healthy", nextRunAt };
    mockDueSchedules([healthy, ...retrying]);

    await pollSchedules(now);
    const nextPoll = new Date(now.getTime() + 30_000);
    await pollSchedules(nextPoll);

    expect(runDueSchedule.mock.calls.filter(([{ uuid }]) => uuid === healthy.uuid)).toEqual(
      [[healthy, nextPoll]],
    );
  });

  it("dispatches expiring ticks if the newer timely lookup fails", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const page = Array.from({ length: 4 }, (_, index) => ({
      uuid: String(index),
      nextRunAt: new Date(now.getTime() - 89_000),
    }));
    findMany.mockResolvedValueOnce(page).mockRejectedValueOnce(new Error("unavailable"));

    await pollSchedules(now);

    expect(runDueSchedule.mock.calls).toEqual(page.map((schedule) => [schedule, now]));
  });

  it("dispatches expiring ticks before a pending newer timely lookup", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const schedule = { uuid: "due", nextRunAt: new Date(now.getTime() - 89_000) };
    const finishLookup = Promise.withResolvers<DueSchedule[]>();
    findMany.mockResolvedValueOnce([schedule]).mockReturnValueOnce(finishLookup.promise).mockResolvedValueOnce([]);

    const poll = pollSchedules(now);
    try {
      await vi.waitFor(() => expect(findMany).toHaveBeenCalledTimes(2));
      expect(runDueSchedule.mock.calls).toEqual([[schedule, now]]);
    } finally {
      finishLookup.resolve([]);
      await poll;
    }
  });

  it("includes ticks with exactly one poll interval before they expire", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const schedules = Array.from({ length: 17 }, (_, index) => ({
      uuid: String(index).padStart(2, "0"),
      nextRunAt: new Date(now.getTime() - 60_000),
    }));
    mockDueSchedules(schedules);

    await pollSchedules(now);

    expect(runDueSchedule).toHaveBeenCalledTimes(17);
  });

  it("reserves overdue capacity when the timely page is full", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const timely = Array.from({ length: 17 }, (_, index) => ({
      uuid: `timely-${String(index).padStart(2, "0")}`,
      nextRunAt: now,
    }));
    const overdue = { uuid: "overdue", nextRunAt: new Date(now.getTime() - 120_000) };
    mockDueSchedules([...timely, overdue]);
    runDueSchedule.mockImplementation(async (schedule: DueSchedule) => {
      schedule.nextRunAt = new Date(now.getTime() + 3_600_000);
    });

    await pollSchedules(now);
    const firstPoll = runDueSchedule.mock.calls.map(([{ uuid }]) => uuid);
    expect(firstPoll).toHaveLength(17);
    expect(firstPoll[0]).toBe(timely[0].uuid);
    expect(firstPoll).toContain(overdue.uuid);

    await pollSchedules(new Date(now.getTime() + 30_000));
    expect(runDueSchedule.mock.calls.map(([{ uuid }]) => uuid).sort()).toEqual(
      [...timely, overdue].map(({ uuid }) => uuid).sort(),
    );
  });

  it("polls newly due ticks while an overdue scan is still in flight", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const shortly = new Date("2026-12-05T12:00:30Z");
    const overdue = { uuid: "old", nextRunAt: new Date("2026-12-04T12:00:00Z") };
    const timely = { uuid: "fresh", nextRunAt: shortly };
    const overdueStarted = Promise.withResolvers<void>();
    const finishOverdue = Promise.withResolvers<void>();
    mockDueSchedules([overdue, timely]);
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

  it("continues timely polling while an overdue lookup is pending", async () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const shortly = new Date(now.getTime() + 30_000);
    const timely = { uuid: "timely", nextRunAt: now };
    const fresh = { uuid: "fresh", nextRunAt: shortly };
    const finishLookup = Promise.withResolvers<DueSchedule[]>();
    findMany.mockResolvedValueOnce([])
      .mockResolvedValueOnce([timely])
      .mockReturnValueOnce(finishLookup.promise)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([fresh]);

    const first = pollSchedules(now);
    try {
      await vi.waitFor(() => expect(findMany).toHaveBeenCalledTimes(3));
      await pollSchedules(shortly);
      expect(findMany).toHaveBeenCalledTimes(5);
      expect(runDueSchedule.mock.calls).toEqual([[timely, now], [fresh, shortly]]);
    } finally {
      finishLookup.resolve([]);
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
    mockDueSchedules([busy, fresh]);
    runDueSchedule.mockImplementation((schedule) => {
      if (schedule !== busy) return Promise.resolve(null);
      busyStarted.resolve();
      return finishBusy.promise;
    });

    const first = pollSchedules(now);
    try {
      await busyStarted.promise;
      await new Promise<void>((resolve) => setImmediate(resolve));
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
    mockDueSchedules([...busy, backlog, fresh]);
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
    await new Promise<void>((resolve) => setImmediate(resolve));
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
    mockDueSchedules([failing, succeeding]);
    runDueSchedule.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(null);

    await pollSchedules(now);

    expect(runDueSchedule.mock.calls).toEqual([[failing, now], [succeeding, now]]);
  });
});
