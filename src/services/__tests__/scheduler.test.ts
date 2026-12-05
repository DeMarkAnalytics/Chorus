import { afterEach, describe, expect, it, vi } from "vitest";

const { findMany, runDueSchedule } = vi.hoisted(() => ({
  findMany: vi.fn(),
  runDueSchedule: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: { schedule: { findMany } } }));
vi.mock("../schedule-runner.service", () => ({ runDueSchedule }));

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

  it("passes the poll time to every due schedule even if one execution throws", async () => {
    vi.useFakeTimers();
    const now = new Date("2026-12-05T12:00:00Z");
    vi.setSystemTime(now);
    const failing = { uuid: "first" };
    const succeeding = { uuid: "second" };
    findMany.mockResolvedValue([failing, succeeding]);
    runDueSchedule.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(null);

    await pollSchedules();

    expect(runDueSchedule.mock.calls).toEqual([[failing, now], [succeeding, now]]);
  });
});
