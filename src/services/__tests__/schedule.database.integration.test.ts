import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;

describe.skipIf(!databaseUrl)("schedule persistence on PostgreSQL", () => {
  let db: PrismaClient;
  let companyUuid: string;
  let projectUuid: string;
  let privateProjectUuid: string;
  let assigneeUuid: string;
  let actor: { type: "user"; uuid: string };
  let schedules: typeof import("../schedule.service");

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
    state.db = db;
    schedules = await import("../schedule.service");
    companyUuid = (await db.company.create({ data: { name: "schedules" } })).uuid;
    const owner = await db.user.create({
      data: { companyUuid, oidcSub: companyUuid, email: `${companyUuid}@test.local`, name: "Owner" },
    });
    actor = { type: "user", uuid: owner.uuid };
    projectUuid = (await db.project.create({ data: { companyUuid, name: "public" } })).uuid;
    privateProjectUuid = (await db.project.create({
      data: { companyUuid, name: "private", visibility: "private" },
    })).uuid;
    await db.projectMember.create({
      data: { companyUuid, projectUuid: privateProjectUuid, userUuid: owner.uuid, role: "admin" },
    });
    assigneeUuid = (await db.agent.create({
      data: { companyUuid, name: "Assignee", roles: [], permissions: ["task:write"] },
    })).uuid;
  });

  afterAll(async () => {
    if (companyUuid) {
      await db.task.deleteMany({ where: { companyUuid } });
      await db.project.deleteMany({ where: { companyUuid } });
      await db.agent.deleteMany({ where: { companyUuid } });
      await db.user.deleteMany({ where: { companyUuid } });
      await db.company.delete({ where: { uuid: companyUuid } });
    }
    await db?.$disconnect();
  });

  function scheduleInput(project = projectUuid) {
    return {
      projectUuid: project,
      assigneeUuid,
      name: "Sweep",
      cron: "0 6,15 * * *",
      timezone: "America/Phoenix",
      template: { title: "Sweep {{date}}", acceptanceCriteriaItems: [{ description: "Run sweep" }] },
    };
  }

  it("checks real private-project access for an agent with task:write", async () => {
    await expect(schedules.createSchedule(companyUuid, actor, scheduleInput(privateProjectUuid)))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining("editor access") });
    const owned = await db.agent.create({
      data: { companyUuid, ownerUuid: actor.uuid, name: "Private assignee", roles: ["developer"] },
    });
    const schedule = await schedules.createSchedule(companyUuid, actor, {
      ...scheduleInput(privateProjectUuid), assigneeUuid: owned.uuid,
    });
    const outsider = { type: "agent", uuid: assigneeUuid } as const;
    for (const uuid of [schedule.uuid, "absent"]) {
      await expect(schedules.getSchedule(companyUuid, outsider, uuid)).rejects.toMatchObject({
        code: "NOT_FOUND", status: 404, message: "Schedule not found",
      });
    }
    await expect(schedules.listSchedules(companyUuid, outsider)).resolves.not.toContainEqual(schedule);
  });

  it.each(["create", "update", "resume"] as const)("rejects %s when concurrent assignee deletion commits first", async (operation) => {
    const { uuid: deletedAssignee } = await db.agent.create({
      data: { companyUuid, name: "Concurrent assignee", roles: [], permissions: ["task:write"] },
    });
    const name = `Concurrent ${operation}`;
    const input = { ...scheduleInput(), name, assigneeUuid: deletedAssignee };
    const previous = operation === "create"
      ? null
      : await schedules.createSchedule(companyUuid, actor, { ...input, enabled: false });

    const { outcome, blocked } = await db.$transaction(async (deletion) => {
      const [{ pid }] = await deletion.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      // Keep the deletion uncommitted while a separate connection attempts the save.
      await deletion.agent.delete({ where: { uuid: deletedAssignee } });
      const save = previous === null
        ? schedules.createSchedule(companyUuid, actor, input)
        : operation === "update"
          ? schedules.updateSchedule(companyUuid, actor, previous.uuid, { name: "Updated" })
          : schedules.resumeSchedule(companyUuid, actor, previous.uuid);
      let finished = false;
      const outcome = save.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      ).finally(() => { finished = true; });
      let blocked = false;
      await vi.waitFor(async () => {
        const [row] = await db.$queryRaw<{ blocked: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM pg_locks AS pid_of_waiter WHERE NOT granted AND ${pid} = ANY(pg_blocking_pids(pid_of_waiter.pid))
          ) AS blocked
        `;
        blocked = row.blocked;
        expect(finished || blocked).toBe(true);
      });
      return { outcome, blocked };
    });

    expect(await outcome).toMatchObject({
      error: { status: 400, message: expect.stringContaining("task:write") },
    });
    expect(blocked).toBe(true);
    const persisted = await db.schedule.findMany({ where: { companyUuid, assigneeUuid: deletedAssignee } });
    expect(persisted).toEqual(previous === null ? [] : [previous]);
  });

  it("keeps the newest 500 runs within 90 days, then deletes just the schedule and its history", async () => {
    const schedule = await schedules.createSchedule(companyUuid, actor, scheduleInput());
    const other = await schedules.createSchedule(companyUuid, actor, scheduleInput());
    const task = await db.task.create({
      data: { companyUuid, projectUuid, title: "Prior sweep", createdByUuid: actor.uuid },
    });
    const now = new Date("2026-12-05T12:00:00Z");
    const cutoff = new Date("2026-09-06T12:00:00Z");
    const expired = new Date(cutoff.getTime() - 1);
    function run(scheduleUuid: string, scheduledFor: Date, startedAt = scheduledFor) {
      return { companyUuid, scheduleUuid, scheduledFor, startedAt, trigger: "cron", outcome: "created", taskUuid: task.uuid };
    }
    const recent = Array.from({ length: 502 }, (_, index) => run(
      schedule.uuid, new Date(now.getTime() - index * 60_000), now,
    ));
    await db.scheduleRun.createMany({
      data: [...recent, run(schedule.uuid, expired), run(other.uuid, expired), run(other.uuid, cutoff)],
    });
    // Check the age boundary independently from the count limit.
    expect(await schedules.pruneRuns(companyUuid, other.uuid, now)).toBe(1);
    expect(await schedules.listRuns(companyUuid, actor, other.uuid)).toMatchObject([{ startedAt: cutoff }]);
    expect(await schedules.pruneRuns(companyUuid, schedule.uuid, now)).toBe(3);
    const runs = await schedules.listRuns(companyUuid, actor, schedule.uuid);
    expect(runs).toHaveLength(500);
    expect(runs.map(({ scheduledFor }) => scheduledFor)).toEqual(recent.slice(0, 500).map(({ scheduledFor }) => scheduledFor));
    expect(await db.scheduleRun.count({ where: { scheduleUuid: schedule.uuid } })).toBe(500);
    expect(await schedules.pruneRuns(companyUuid, schedule.uuid, now)).toBe(0);

    await schedules.pauseSchedule(companyUuid, actor, schedule.uuid);
    await expect(schedules.resumeSchedule(companyUuid, actor, schedule.uuid)).resolves.toMatchObject({ enabled: true });
    await schedules.deleteSchedule(companyUuid, actor, schedule.uuid);
    expect(await db.scheduleRun.count({ where: { scheduleUuid: schedule.uuid } })).toBe(0);
    expect(await db.scheduleRun.count({ where: { scheduleUuid: other.uuid } })).toBe(1);
    expect(await db.task.count({ where: { uuid: task.uuid } })).toBe(1);
  });
});
