import type { Schedule } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api-handler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, effects, scheduleService } = vi.hoisted(() => ({
  db: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    schedule: { findFirst: vi.fn(), update: vi.fn() },
    scheduleRun: { createMany: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
  },
  effects: {
    createTaskInTx: vi.fn(),
    createAcceptanceCriteria: vi.fn(),
    claimTaskInTx: vi.fn(),
    createTaskAssignmentActivityInTx: vi.fn(),
    createGeneratedTaskCommentInTx: vi.fn(),
    lockProjectAccess: vi.fn(),
  },
  scheduleService: {
    lockSchedule: vi.fn(),
    lockScheduleCompany: vi.fn(),
    pruneRuns: vi.fn(),
    validateScheduleAssignee: vi.fn(),
    withScheduleMutation: vi.fn(),
    visibleScheduleTaskProjects: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("../task.service", () => ({
  createTaskInTx: effects.createTaskInTx,
  createAcceptanceCriteria: effects.createAcceptanceCriteria,
  claimTaskInTx: effects.claimTaskInTx,
}));
vi.mock("../activity.service", () => ({ createTaskAssignmentActivityInTx: effects.createTaskAssignmentActivityInTx }));
vi.mock("../comment.service", () => ({ createGeneratedTaskCommentInTx: effects.createGeneratedTaskCommentInTx }));
vi.mock("../project-access-preview.service", () => ({ lockProjectAccess: effects.lockProjectAccess }));
vi.mock("../schedule.service", () => scheduleService);

import { runDueSchedule, runNow, runTick } from "../schedule-runner.service";

const now = new Date("2026-12-05T00:05:00.321Z");
const tick = new Date("2026-12-05T00:05:00.000Z");
const nextTick = new Date("2026-12-05T00:06:00.000Z");
const companyUuid = "company";
const actor = { type: "agent", uuid: "agent" } as const;
const schedule: Schedule = {
  uuid: "schedule",
  name: "Sweep",
  companyUuid,
  projectUuid: "project",
  assigneeUuid: actor.uuid,
  createdByType: actor.type,
  createdByUuid: actor.uuid,
  cron: "* * * * *",
  timezone: "America/Phoenix",
  template: { title: "Sweep {{date}} {{time}} {{datetime}}", acceptanceCriteriaItems: [{ description: "Check queue" }] },
  enabled: true,
  isDeploy: false,
  nextRunAt: tick,
  lastRunAt: null,
  lastTaskUuid: null,
  lastRunOutcome: null,
  createdAt: now,
  updatedAt: now,
};
const taskUuid = "created-task";

describe("schedule runner", () => {
  let insideTransaction: boolean;
  let publishStates: boolean[];
  const publishAssignment = vi.fn();
  const publishComment = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    insideTransaction = false;
    publishStates = [];
    db.$transaction.mockImplementation(async (callback) => {
      insideTransaction = true;
      try {
        return await callback(db);
      } finally {
        insideTransaction = false;
      }
    });
    db.$queryRaw.mockResolvedValue([{ uuid: schedule.uuid }]);
    db.schedule.findFirst.mockResolvedValue(schedule);
    db.scheduleRun.createMany.mockResolvedValue({ count: 1 });
    db.scheduleRun.update.mockImplementation(({ data }) => Promise.resolve(data));
    effects.createTaskInTx.mockResolvedValue({ task: { uuid: taskUuid }, publish: vi.fn() });
    effects.claimTaskInTx.mockResolvedValue({ task: { uuid: taskUuid }, publish: vi.fn() });
    effects.createTaskAssignmentActivityInTx.mockResolvedValue({ publish: publishAssignment });
    effects.createGeneratedTaskCommentInTx.mockResolvedValue({ publish: publishComment });
    scheduleService.withScheduleMutation.mockImplementation((_company, _actor, _uuid, callback) =>
      db.$transaction(() => callback(db, schedule)),
    );
    scheduleService.visibleScheduleTaskProjects.mockImplementation((_auth, taskUuids) => Promise.resolve(new Map(taskUuids.map((uuid: string) => [uuid, "project"]))));
    publishAssignment.mockImplementation(() => { publishStates.push(insideTransaction); });
    publishComment.mockImplementation(() => { publishStates.push(insideTransaction); });
  });

  afterEach(() => vi.useRealTimers());

  it("renders the cron time, assigns the task, and publishes once after commit", async () => {
    await expect(runTick(schedule, tick, "cron")).resolves.toMatchObject({ outcome: "created", taskUuid });

    expect(effects.createTaskInTx).toHaveBeenCalledExactlyOnceWith(db, expect.objectContaining({
      title: "Sweep 2026-12-04 17:05 2026-12-04 17:05",
      createdByUuid: actor.uuid,
    }));
    expect(effects.claimTaskInTx).toHaveBeenCalledExactlyOnceWith(db, expect.objectContaining({
      taskUuid, assigneeType: "agent", assigneeUuid: actor.uuid,
    }));
    expect(effects.createTaskAssignmentActivityInTx).toHaveBeenCalledExactlyOnceWith(db, { uuid: taskUuid }, expect.objectContaining({
      actorType: "system", actorUuid: schedule.uuid,
    }));
    expect(publishAssignment).toHaveBeenCalledTimes(1);
    expect(publishStates).toEqual([false]);
  });

  it("skips run now against the active task and preserves nextRunAt", async () => {
    const previousTaskUuid = "active-task";
    scheduleService.withScheduleMutation.mockImplementationOnce((_company, _actor, _uuid, callback) =>
      db.$transaction(() => callback(db, { ...schedule, lastTaskUuid: previousTaskUuid })),
    );
    db.$queryRaw.mockResolvedValueOnce([{ uuid: previousTaskUuid, projectUuid: schedule.projectUuid }]);

    await expect(runNow(companyUuid, actor, schedule.uuid)).resolves.toMatchObject({ outcome: "skipped", taskUuid: previousTaskUuid, taskProjectUuid: "project" });

    expect(effects.createTaskInTx).not.toHaveBeenCalled();
    expect(effects.createGeneratedTaskCommentInTx).toHaveBeenCalledWith(db, expect.objectContaining({
      authorUuid: actor.uuid,
      targetUuid: previousTaskUuid,
      content: expect.stringMatching(/^Schedule "Sweep": .*skipped/),
    }), schedule.projectUuid);
    expect(publishComment).toHaveBeenCalledTimes(1);
    expect(publishStates).toEqual([false]);
    expect(db.scheduleRun.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ scheduledFor: now, startedAt: now, trigger: "manual" }),
    }));
    expect(db.schedule.update.mock.calls[0][0].data).not.toHaveProperty("nextRunAt");
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("advances a late cron schedule to its first future tick without task writes", async () => {
    const late = new Date("2026-12-05T00:06:30.001Z");
    await expect(runDueSchedule(schedule, late)).resolves.toMatchObject({ outcome: "missed", missedCount: 2 });

    const [, next, , scheduleUuid, seen] = db.$queryRaw.mock.calls[0];
    expect(next).toEqual(new Date("2026-12-05T00:07:00.000Z"));
    expect(scheduleUuid).toEqual(schedule.uuid);
    expect(seen).toEqual(tick);
    expect(effects.createTaskInTx).not.toHaveBeenCalled();
  });

  it("allows a tick at the 90-second grace boundary", async () => {
    await expect(runDueSchedule(schedule, new Date("2026-12-05T00:06:30.000Z")))
      .resolves.toMatchObject({ outcome: "created", taskUuid });
    expect(db.$queryRaw.mock.calls[0]).toContainEqual(nextTick);
  });

  it("uses the time after waiting for locks and drops a tick that passed the grace cutoff", async () => {
    vi.setSystemTime(new Date("2026-12-05T00:06:29.000Z"));
    const startedAt = new Date("2026-12-05T00:06:31.000Z");
    effects.lockProjectAccess.mockImplementationOnce(async () => { vi.setSystemTime(startedAt); });

    await expect(runDueSchedule(schedule)).resolves.toMatchObject({ outcome: "missed", missedCount: 2 });
    expect(db.scheduleRun.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ scheduledFor: tick, startedAt }),
    }));
    expect(db.schedule.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ lastRunAt: startedAt, lastRunOutcome: "missed" }),
    }));
    expect(effects.createTaskInTx).not.toHaveBeenCalled();
  });

  it("records access failure without creating a task", async () => {
    scheduleService.validateScheduleAssignee.mockRejectedValueOnce(new ApiError("BAD_REQUEST", "Assignee lost editor access"));

    await expect(runTick(schedule, tick, "cron")).resolves.toMatchObject({
      outcome: "failed", error: "Assignee lost editor access",
    });

    expect(db.scheduleRun.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { outcome: "failed", error: "Assignee lost editor access" },
    }));
    expect(effects.createTaskInTx).not.toHaveBeenCalled();
    expect(publishAssignment).not.toHaveBeenCalled();
  });

  it("returns a failed result if the entire transaction fails", async () => {
    db.$transaction.mockRejectedValueOnce(new Error("Connection unavailable"));

    await expect(runTick(schedule, tick, "cron")).resolves.toMatchObject({
      scheduleUuid: schedule.uuid,
      scheduledFor: tick,
      startedAt: now,
      trigger: "cron",
      outcome: "failed",
      error: "Could not commit schedule run",
    });
    expect(effects.createTaskInTx).not.toHaveBeenCalled();
    expect(publishAssignment).not.toHaveBeenCalled();
  });
});
