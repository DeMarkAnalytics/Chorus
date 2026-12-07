import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const tick = new Date("2026-12-05T00:05:00.000Z");
const nextTick = new Date("2026-12-05T00:06:00.000Z");

describe.skipIf(!databaseUrl)("schedule runner on PostgreSQL", () => {
  let db: PrismaClient;
  let companyUuid: string;
  let assigneeUuid: string;
  let runner: typeof import("../schedule-runner.service");
  let schedules: typeof import("../schedule.service");
  let scheduler: typeof import("../scheduler");
  let unsubscribe: (() => void) | undefined;
  const publishedNotifications = new Set<string>();

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
    state.db = db;
    runner = await import("../schedule-runner.service");
    schedules = await import("../schedule.service");
    scheduler = await import("../scheduler");
    await import("../notification-listener");

    companyUuid = (await db.company.create({ data: { name: "Schedule runner" } })).uuid;
    assigneeUuid = (await db.agent.create({
      data: { companyUuid, name: "Sweep agent", roles: [], permissions: ["task:read", "task:write"] },
    })).uuid;
    const { eventBus } = await import("@/lib/event-bus");
    const channel = `notification:agent:${assigneeUuid}`;
    const capture = (event: { notificationUuid?: string }) => {
      if (event.notificationUuid) publishedNotifications.add(event.notificationUuid);
    };
    eventBus.on(channel, capture);
    unsubscribe = () => eventBus.off(channel, capture);
  });

  afterAll(async () => {
    unsubscribe?.();
    if (companyUuid) {
      const where = { companyUuid };
      await db.daemonSession.deleteMany({ where });
      await db.notification.deleteMany({ where });
      await db.notificationPreference.deleteMany({ where });
      await db.activity.deleteMany({ where });
      await db.comment.deleteMany({ where });
      await db.scheduleRun.deleteMany({ where });
      await db.schedule.deleteMany({ where });
      await db.task.deleteMany({ where });
      await db.project.deleteMany({ where });
      await db.agent.deleteMany({ where });
      await db.user.deleteMany({ where });
      await db.company.delete({ where: { uuid: companyUuid } });
    }
    await db?.$disconnect();
  });

  async function makeSchedule({
    name = "Sweep",
    assignee = assigneeUuid,
    nextRunAt = tick,
    visibility = "public",
  } = {}) {
    const { uuid: projectUuid } = await db.project.create({ data: { companyUuid, name, visibility } });
    return db.schedule.create({
      data: {
        companyUuid,
        projectUuid,
        name,
        assigneeUuid: assignee,
        createdByType: "agent",
        createdByUuid: assigneeUuid,
        cron: "* * * * *",
        timezone: "America/Phoenix",
        nextRunAt,
        template: {
          title: "Sweep {{date}} {{time}} ({{datetime}}) {{unknown}}",
          description: "Review the queue",
          priority: "high",
          storyPoints: 2,
          acceptanceCriteriaItems: [{ description: "Review alerts", required: false }],
        },
      },
    });
  }

  function listRuns(scheduleUuid: string) {
    return db.scheduleRun.findMany({ where: { scheduleUuid } });
  }

  async function assignedNotification(taskUuid: string) {
    return vi.waitFor(async () => {
      const notification = await db.notification.findFirst({
        where: { companyUuid, entityUuid: taskUuid, recipientUuid: assigneeUuid, action: "task_assigned" },
      });
      expect(notification).not.toBeNull();
      expect(publishedNotifications.has(notification!.uuid)).toBe(true);
      return notification;
    });
  }

  it("creates and assigns the rendered task and notifies its own creator as the agent assignee", async () => {
    const schedule = await makeSchedule();
    const run = await runner.runDueSchedule(schedule, tick);
    expect(run).toMatchObject({ outcome: "created", trigger: "cron", scheduledFor: tick, taskUuid: expect.any(String) });

    const tasks = await db.task.findMany({
      where: { companyUuid, projectUuid: schedule.projectUuid },
      include: { acceptanceCriteriaItems: true },
    });
    expect(tasks).toMatchObject([{
      uuid: run?.taskUuid,
      title: "Sweep 2026-12-04 17:05 (2026-12-04 17:05) {{unknown}}",
      description: "Review the queue",
      priority: "high",
      storyPoints: 2,
      status: "assigned",
      assigneeType: "agent",
      assigneeUuid,
      createdByUuid: assigneeUuid,
      assignedByType: "agent",
      assignedByUuid: assigneeUuid,
      acceptanceCriteriaItems: [{ description: "Review alerts", required: false }],
    }]);
    expect(await db.activity.findMany({
      where: { targetUuid: tasks[0].uuid, action: "assigned" },
    })).toMatchObject([{ actorType: "system", actorUuid: schedule.uuid }]);
    expect(await assignedNotification(tasks[0].uuid)).toMatchObject({
      actorType: "system",
      actorUuid: schedule.uuid,
      actorName: 'Schedule "Sweep"',
      message: expect.stringContaining('Schedule "Sweep" assigned you'),
    });
    expect(await db.schedule.findUnique({ where: { uuid: schedule.uuid } })).toMatchObject({
      lastRunOutcome: "created",
      lastRunAt: tick,
      lastTaskUuid: tasks[0].uuid,
      nextRunAt: nextTick,
    });
  });

  it.each(["open", "assigned", "in_progress", "to_verify", "done", "closed"])(
    "applies the overlap rule when the previous task is %s",
    async (status) => {
      const schedule = await makeSchedule();
      const task = await db.task.create({
        data: { companyUuid, projectUuid: schedule.projectUuid, title: "Previous sweep", createdByUuid: assigneeUuid, status },
      });
      // Deliberately pass the stale copy to ensure the runner rereads the overlap pointer.
      await db.schedule.update({ where: { uuid: schedule.uuid }, data: { lastTaskUuid: task.uuid } });

      const run = await runner.runDueSchedule(schedule, tick);
      const active = ["open", "assigned", "in_progress"].includes(status);

      expect(run).toMatchObject({ outcome: active ? "skipped" : "created" });
      expect(await db.task.count({ where: { companyUuid, projectUuid: schedule.projectUuid } })).toBe(active ? 1 : 2);
      const comments = await db.comment.findMany({ where: { companyUuid, targetUuid: task.uuid } });
      if (active) {
        expect(run?.taskUuid).toBe(task.uuid);
        expect(comments).toMatchObject([{
          authorType: "agent",
          authorUuid: assigneeUuid,
          content: expect.stringMatching(/^Schedule "Sweep": .*skipped/),
        }]);
      } else {
        expect(comments).toEqual([]);
        await assignedNotification(run!.taskUuid!);
      }
    },
  );

  it("skips an active task moved to another project without exposing it in history", async () => {
    const schedule = await makeSchedule();
    const { uuid: otherProject } = await db.project.create({
      data: { companyUuid, name: "Private destination", visibility: "private" },
    });
    const task = await db.task.create({
      data: {
        companyUuid, projectUuid: otherProject, title: "Moved sweep", createdByUuid: assigneeUuid, status: "assigned",
      },
    });
    await db.schedule.update({ where: { uuid: schedule.uuid }, data: { lastTaskUuid: task.uuid } });

    const run = await runner.runDueSchedule(schedule, tick);

    expect(run).toMatchObject({ outcome: "skipped", taskUuid: task.uuid });
    const actor = { type: "agent", uuid: assigneeUuid } as const;
    await expect(schedules.getSchedule(companyUuid, actor, schedule.uuid)).resolves.toMatchObject({ lastTaskUuid: null, lastTaskProjectUuid: null });
    await expect(schedules.listRuns(companyUuid, actor, schedule.uuid)).resolves.toMatchObject([{ taskUuid: null, taskProjectUuid: null }]);
    await expect(runner.runNow(companyUuid, actor, schedule.uuid)).resolves.toMatchObject({ outcome: "skipped", taskUuid: null, taskProjectUuid: null });
    expect(await db.task.count({ where: { projectUuid: schedule.projectUuid } })).toBe(0);
    expect(await db.comment.count({ where: { targetUuid: task.uuid } })).toBe(0);
  });

  it("keeps the history link and comments on a moved task when the destination permits it", async () => {
    const schedule = await makeSchedule();
    const { uuid: destination } = await db.project.create({
      data: { companyUuid, name: "Public destination", visibility: "public" },
    });
    const task = await db.task.create({
      data: { companyUuid, projectUuid: destination, title: "Moved sweep", createdByUuid: assigneeUuid, status: "assigned" },
    });
    await db.schedule.update({ where: { uuid: schedule.uuid }, data: { lastTaskUuid: task.uuid } });

    const actor = { type: "agent", uuid: assigneeUuid } as const;
    await expect(runner.runDueSchedule(schedule, tick)).resolves.toMatchObject({ outcome: "skipped", taskUuid: task.uuid });
    await expect(schedules.getSchedule(companyUuid, actor, schedule.uuid)).resolves.toMatchObject({
      lastTaskUuid: task.uuid, lastTaskProjectUuid: destination,
    });
    await expect(schedules.listRuns(companyUuid, actor, schedule.uuid)).resolves.toMatchObject([{
      taskUuid: task.uuid, taskProjectUuid: destination,
    }]);
    expect(await db.comment.findMany({ where: { targetUuid: task.uuid } })).toMatchObject([
      { authorUuid: assigneeUuid, content: expect.stringMatching(/^Schedule "Sweep": .*skipped/) },
    ]);
    await expect(runner.runNow(companyUuid, actor, schedule.uuid)).resolves.toMatchObject({
      outcome: "skipped", taskUuid: task.uuid, taskProjectUuid: destination,
    });
  });

  it("does not comment in a moved task's project on behalf of a source-only manual caller", async () => {
    const schedule = await makeSchedule();
    const creator = await db.user.create({ data: { companyUuid, oidcSub: "schedule-author" } });
    const caller = await db.user.create({ data: { companyUuid, oidcSub: "manual-caller" } });
    const { uuid: destination } = await db.project.create({
      data: { companyUuid, name: "Private destination", visibility: "private", createdByUuid: creator.uuid },
    });
    const task = await db.task.create({
      data: { companyUuid, projectUuid: destination, title: "Moved sweep", createdByUuid: creator.uuid, status: "assigned" },
    });
    await db.schedule.update({
      where: { uuid: schedule.uuid },
      data: { lastTaskUuid: task.uuid, createdByType: "user", createdByUuid: creator.uuid },
    });

    await expect(runner.runNow(companyUuid, { type: "user", uuid: caller.uuid }, schedule.uuid)).resolves.toMatchObject({
      outcome: "skipped", taskUuid: null, taskProjectUuid: null,
    });
    expect(await db.comment.count({ where: { targetUuid: task.uuid } })).toBe(0);

    await expect(runner.runNow(companyUuid, { type: "user", uuid: creator.uuid }, schedule.uuid)).resolves.toMatchObject({
      outcome: "skipped", taskUuid: task.uuid, taskProjectUuid: destination,
    });
    expect(await db.comment.count({ where: { targetUuid: task.uuid, authorUuid: creator.uuid } })).toBe(1);
  });

  it("retries the same cron tick after destination lock contention", async () => {
    const schedule = await makeSchedule();
    const { uuid: destination } = await db.project.create({
      data: { companyUuid, name: "Destination", visibility: "public" },
    });
    const task = await db.task.create({
      data: { companyUuid, projectUuid: destination, title: "Moved sweep", createdByUuid: assigneeUuid, status: "assigned" },
    });
    await db.schedule.update({ where: { uuid: schedule.uuid }, data: { lastTaskUuid: task.uuid } });

    const destinationLocked = Promise.withResolvers<void>();
    const releaseDestination = Promise.withResolvers<void>();
    const edit = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT uuid FROM "Project" WHERE uuid = ${destination} FOR UPDATE`;
      destinationLocked.resolve();
      await releaseDestination.promise;
    });
    await destinationLocked.promise;
    try {
      await expect(runner.runDueSchedule(schedule, tick)).resolves.toBeNull();
      await expect(runner.runNow(companyUuid, { type: "agent", uuid: assigneeUuid }, schedule.uuid))
        .rejects.toMatchObject({ status: 409 });
      expect(await listRuns(schedule.uuid)).toEqual([]);
      expect(await db.schedule.findUnique({ where: { uuid: schedule.uuid } })).toMatchObject({ nextRunAt: tick });
      expect(await db.comment.count({ where: { targetUuid: task.uuid } })).toBe(0);
    } finally {
      releaseDestination.resolve();
      await edit;
    }
    await expect(runner.runDueSchedule(schedule, tick)).resolves.toMatchObject({
      outcome: "skipped", taskUuid: task.uuid, scheduledFor: tick,
    });
    expect(await listRuns(schedule.uuid)).toHaveLength(1);
    expect(await db.comment.count({ where: { targetUuid: task.uuid } })).toBe(1);
  });

  it("records one missed run, prunes history, then executes the next future tick", async () => {
    const schedule = await makeSchedule();
    const expired = new Date("2026-08-01T00:00:00Z");
    await db.scheduleRun.create({
      data: {
        companyUuid, scheduleUuid: schedule.uuid, startedAt: expired,
        scheduledFor: expired, trigger: "cron", outcome: "missed",
      },
    });
    const now = new Date("2026-12-05T00:08:00Z");
    const future = new Date("2026-12-05T00:09:00Z");

    await runner.runDueSchedule(schedule, now);
    await runner.runDueSchedule(schedule, now);

    expect(await listRuns(schedule.uuid)).toMatchObject([
      { outcome: "missed", missedCount: 4, taskUuid: null, scheduledFor: tick },
    ]);
    expect(await db.task.count({ where: { projectUuid: schedule.projectUuid } })).toBe(0);
    const updated = await db.schedule.findUniqueOrThrow({ where: { uuid: schedule.uuid } });
    expect(updated.nextRunAt).toEqual(future);
    const next = await runner.runDueSchedule(updated, future);
    expect(next).toMatchObject({ outcome: "created", scheduledFor: future });
    await assignedNotification(next!.taskUuid!);
  });

  it("records a failed run for an agent whose owner can no longer authenticate", async () => {
    const owner = await db.user.create({
      data: { companyUuid, oidcSub: "disabled-owner", email: "disabled-owner@example.test", status: "disabled" },
    });
    const ownedAgent = await db.agent.create({
      data: { companyUuid, ownerUuid: owner.uuid, name: "Owned agent", permissions: ["task:write"] },
    });
    const schedule = await makeSchedule({ assignee: ownedAgent.uuid });

    const run = await runner.runDueSchedule(schedule, tick);

    expect(run).toMatchObject({ outcome: "failed", taskUuid: null, error: expect.stringContaining("owner is not eligible") });
    expect(await db.task.count({ where: { projectUuid: schedule.projectUuid } })).toBe(0);
  });

  it("records assignee permission and project access failures and continues polling", async () => {
    const denied = await db.agent.create({ data: { companyUuid, name: "Read only", roles: [] } });
    const noPermission = await makeSchedule({ assignee: denied.uuid, name: "Missing permission" });
    const noAccess = await makeSchedule({ visibility: "private", name: "Private project" });
    const other = await makeSchedule({ name: "Another schedule" });

    await scheduler.pollSchedules(tick);

    expect(await listRuns(noPermission.uuid)).toMatchObject([
      { outcome: "failed", taskUuid: null, error: expect.stringContaining("task:write") },
    ]);
    expect(await listRuns(noAccess.uuid)).toMatchObject([
      { outcome: "failed", taskUuid: null, error: expect.stringMatching(/access|permission/i) },
    ]);
    const succeeded = await listRuns(other.uuid);
    expect(succeeded).toMatchObject([{ outcome: "created", taskUuid: expect.any(String) }]);
    await assignedNotification(succeeded[0].taskUuid!);
    for (const schedule of [noPermission, noAccess]) {
      expect(await db.task.count({ where: { projectUuid: schedule.projectUuid } })).toBe(0);
      expect(await db.schedule.findUnique({ where: { uuid: schedule.uuid } })).toMatchObject({
        lastRunOutcome: "failed",
        nextRunAt: nextTick,
      });
    }
  });

  it("rolls back task creation when writing the assignment activity fails", async () => {
    const schedule = await makeSchedule();
    const activity = await import("../activity.service");
    const write = vi.spyOn(activity, "createActivityInTx").mockRejectedValueOnce(new Error("Cannot write activity"));
    try {
      const run = await runner.runDueSchedule(schedule, tick);

      expect(run).toMatchObject({ outcome: "failed", taskUuid: null, error: "Could not create scheduled task" });
      expect(await listRuns(schedule.uuid)).toMatchObject([{ uuid: run?.uuid, outcome: "failed" }]);
      expect(await db.task.count({ where: { projectUuid: schedule.projectUuid } })).toBe(0);
      expect(await db.activity.count({ where: { projectUuid: schedule.projectUuid } })).toBe(0);
      expect(await db.notification.count({ where: { projectUuid: schedule.projectUuid } })).toBe(0);
      expect(await db.schedule.findUnique({ where: { uuid: schedule.uuid } })).toMatchObject({
        lastTaskUuid: null,
        nextRunAt: nextTick,
      });
    } finally {
      write.mockRestore();
    }
  });

  it("drops a stale cron tick after pause and still allows an explicit run now", async () => {
    const schedule = await makeSchedule();
    await db.schedule.update({
      where: { uuid: schedule.uuid },
      data: { enabled: false, nextRunAt: null },
    });

    await expect(runner.runDueSchedule(schedule, tick)).resolves.toBeNull();
    expect(await listRuns(schedule.uuid)).toEqual([]);
    expect(await db.task.count({ where: { projectUuid: schedule.projectUuid } })).toBe(0);

    const manual = await runner.runNow(companyUuid, { type: "agent", uuid: assigneeUuid }, schedule.uuid);
    expect(manual).toMatchObject({ outcome: "created", trigger: "manual" });
    expect(await db.schedule.findUnique({ where: { uuid: schedule.uuid } })).toMatchObject({
      enabled: false,
      nextRunAt: null,
    });
    await assignedNotification(manual.taskUuid!);
  });

  it.each([
    { edit: { cron: "5,15 * * * *" }, expectedNext: new Date("2026-12-05T00:15:00.000Z"), titleStart: "Sweep 2026-12-04 17:05" },
    { edit: { timezone: "UTC" }, expectedNext: nextTick, titleStart: "Sweep 2026-12-05 00:05" },
  ])("drops a stale cron snapshot after editing $edit without moving nextRunAt", async ({ edit, expectedNext, titleStart }) => {
    const schedule = await makeSchedule();
    const current = await db.schedule.update({ where: { uuid: schedule.uuid }, data: edit });
    expect(current.nextRunAt).toEqual(tick);

    await expect(runner.runDueSchedule(schedule, tick)).resolves.toBeNull();
    expect(await listRuns(schedule.uuid)).toEqual([]);
    const run = await runner.runDueSchedule(current, tick);

    expect(run).toMatchObject({ outcome: "created", trigger: "cron" });
    expect(await db.task.findUnique({ where: { uuid: run!.taskUuid! } })).toMatchObject({
      title: expect.stringContaining(titleStart),
    });
    expect(await db.schedule.findUnique({ where: { uuid: schedule.uuid } })).toMatchObject({ nextRunAt: expectedNext });
    await assignedNotification(run!.taskUuid!);
  });

  it("records exactly one run and task when two claimers see the same due row", async () => {
    const schedule = await makeSchedule();
    await Promise.all([
      runner.runDueSchedule(schedule, tick),
      runner.runDueSchedule(schedule, tick),
    ]);

    const runs = await listRuns(schedule.uuid);
    expect(runs).toMatchObject([{ outcome: "created", scheduledFor: tick }]);
    expect(await runner.runTick(schedule, tick, "cron", tick)).toEqual(runs[0]);
    expect(await listRuns(schedule.uuid)).toEqual(runs);
    expect(await db.task.count({ where: { projectUuid: schedule.projectUuid } })).toBe(1);
    await assignedNotification(runs[0].taskUuid!);
  });

  it("serializes manual and cron claims and keeps run now from moving the cron cadence", async () => {
    const schedule = await makeSchedule();
    const actor = { type: "agent", uuid: assigneeUuid } as const;
    await Promise.all([
      runner.runDueSchedule(schedule, tick),
      runner.runNow(companyUuid, actor, schedule.uuid),
    ]);

    const runs = await listRuns(schedule.uuid);
    expect(runs.map(({ outcome }) => outcome).sort()).toEqual(["created", "skipped"]);
    expect(await db.task.count({ where: { projectUuid: schedule.projectUuid } })).toBe(1);
    const created = runs.find(({ outcome }) => outcome === "created");
    await assignedNotification(created!.taskUuid!);

    const manual = await runner.runNow(companyUuid, actor, schedule.uuid);
    expect(manual).toMatchObject({ outcome: "skipped", trigger: "manual" });
    expect(await db.schedule.findUnique({ where: { uuid: schedule.uuid } })).toMatchObject({ nextRunAt: nextTick });
  });

  it("serializes two run-now requests received in the same millisecond", async () => {
    const schedule = await makeSchedule();
    const actor = { type: "agent", uuid: assigneeUuid } as const;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(tick);
    try {
      const results = await Promise.all([
        runner.runNow(companyUuid, actor, schedule.uuid),
        runner.runNow(companyUuid, actor, schedule.uuid),
      ]);
      expect(results.map(({ outcome }) => outcome).sort()).toEqual(["created", "skipped"]);
      expect(await db.task.count({ where: { projectUuid: schedule.projectUuid } })).toBe(1);
      expect(await db.schedule.findUnique({ where: { uuid: schedule.uuid } })).toMatchObject({ nextRunAt: tick });
      const created = results.find(({ outcome }) => outcome === "created");
      await assignedNotification(created!.taskUuid!);
    } finally {
      vi.useRealTimers();
    }
  });
});
