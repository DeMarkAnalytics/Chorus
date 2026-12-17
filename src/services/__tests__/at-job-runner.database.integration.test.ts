import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const now = new Date("2026-12-15T10:00:00Z");

describe.skipIf(!databaseUrl)("at job execution on PostgreSQL", () => {
  let db: PrismaClient;
  let companyUuid: string;
  let projectUuid: string;
  let assigneeUuid: string;
  let actor: { type: "user"; uuid: string };
  let executeAtJob: typeof import("../at-job-runner.service").executeAtJob;
  let runAtJobNow: typeof import("../at-job-runner.service").runAtJobNow;

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
    state.db = db;
    ({ executeAtJob, runAtJobNow } = await import("../at-job-runner.service"));
    companyUuid = (await db.company.create({ data: { name: "at-job-runner-test" } })).uuid;
    const user = await db.user.create({
      data: { companyUuid, oidcSub: companyUuid, email: `${companyUuid}@test.local`, name: "Creator" },
    });
    actor = { type: "user", uuid: user.uuid };
    projectUuid = (await db.project.create({ data: { companyUuid, name: "At job project" } })).uuid;
    assigneeUuid = (await db.agent.create({
      data: { companyUuid, name: "Assignee", roles: [], permissions: ["task:write"] },
    })).uuid;
  });

  afterAll(async () => {
    if (companyUuid) {
      await db.notification.deleteMany({ where: { companyUuid } });
      await db.project.delete({ where: { uuid: projectUuid } });
      await db.agent.deleteMany({ where: { companyUuid } });
      await db.user.deleteMany({ where: { companyUuid } });
      await db.company.delete({ where: { uuid: companyUuid } });
    }
    await db?.$disconnect();
  });

  function enqueue(name: string, offset: number, enabled = true) {
    return db.atJob.create({
      data: {
        companyUuid, projectUuid, assigneeUuid, name, enabled,
        createdByType: actor.type, createdByUuid: actor.uuid,
        runAt: new Date(now.getTime() + offset), timezone: "America/Phoenix",
        template: { title: `${name} {{datetime}}`, acceptanceCriteriaItems: [{ description: "Verify result" }] },
      },
    });
  }

  const tick = (uuid: string, asOf = now) => executeAtJob(uuid, { type: "tick", companyUuid, now: asOf });
  const manual = (uuid: string) => executeAtJob(uuid, { type: "manual", companyUuid, actor });

  it("commits only one templated task and project activity when two ticks contend", async () => {
    // The inclusive boundary is still eligible for automatic execution.
    const job = await enqueue("Concurrent", -90_000);
    const unlock = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<void>();
    const gate = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${job.uuid}))`;
      locked.resolve();
      await unlock.promise;
    });
    await locked.promise;
    const both = Promise.all([tick(job.uuid), tick(job.uuid)]);
    try {
      // Both ticks must be live in separate database transactions before the first can finish.
      await vi.waitFor(async () => {
        const rows = await db.$queryRaw<{ count: number }[]>`
          SELECT count(*)::int FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
            AND objid = (hashtext(${job.uuid})::bigint & 4294967295)::oid
        `;
        expect(rows[0].count).toBe(2);
      }, { timeout: 2000 });
    } finally {
      unlock.resolve();
      await gate;
    }
    const results = await both;
    expect(results.filter((run) => run === null)).toHaveLength(1);
    const tasks = await db.task.findMany({
      where: { companyUuid, title: "Concurrent 2026-12-15 02:58" },
      include: { acceptanceCriteriaItems: true },
    });
    expect(tasks).toMatchObject([{
      assigneeUuid,
      acceptanceCriteriaItems: [{ description: "Verify result" }],
    }]);
    expect(results).toContainEqual({ outcome: "created", taskUuid: tasks[0].uuid, taskProjectUuid: projectUuid });
    await expect(db.atJob.findUnique({ where: { uuid: job.uuid } })).resolves.toBeNull();
    await expect(db.atJobClaim.count({ where: { atJobUuid: job.uuid } })).resolves.toBe(0);
    await expect(db.activity.findMany({ where: { projectUuid, action: "at_job_ran", actorUuid: job.uuid } }))
      .resolves.toMatchObject([{ targetType: "project", value: { atJobName: job.name, taskUuid: tasks[0].uuid } }]);
  });

  it("skips an already-reserved claim for the same job and fire time", async () => {
    const job = await enqueue("Reserved", 0);
    await db.atJobClaim.create({ data: { companyUuid, atJobUuid: job.uuid, scheduledFor: job.runAt } });
    await expect(tick(job.uuid)).resolves.toBeNull();
    await expect(db.task.count({ where: { companyUuid, title: { startsWith: "Reserved " } } })).resolves.toBe(0);
    await db.atJob.delete({ where: { uuid: job.uuid } });
  });

  it("polls new and overdue jobs separately, ignores paused jobs, and notifies the creator once", async () => {
    const overdue = await enqueue("Overdue", -90_001);
    const timely = await enqueue("Recently due", -5000);
    const paused = await enqueue("Paused", -90_001, false);
    const future = await enqueue("Future", 1000);
    const { pollAtJobs } = await import("../at-job-runner.service");
    await pollAtJobs(now);
    await pollAtJobs(now);

    await expect(db.atJob.findUnique({ where: { uuid: timely.uuid } })).resolves.toBeNull();
    for (const job of [paused, future]) {
      await expect(db.atJob.findUnique({ where: { uuid: job.uuid } })).resolves.toMatchObject({ state: "pending" });
    }
    await expect(db.atJob.findUnique({ where: { uuid: overdue.uuid } })).resolves.toMatchObject({ state: "missed" });
    await expect(db.task.count({ where: { companyUuid, title: { startsWith: "Overdue " } } })).resolves.toBe(0);
    await expect(db.notification.findMany({ where: { entityUuid: overdue.uuid } })).resolves.toMatchObject([{
      action: "at_job_missed", recipientType: "user", recipientUuid: actor.uuid,
      entityType: "at_job", entityTitle: overdue.name,
    }]);
    await expect(manual(overdue.uuid)).resolves.toMatchObject({ outcome: "created" });
    await expect(db.atJob.findUnique({ where: { uuid: overdue.uuid } })).resolves.toBeNull();

    const { resumeAtJob } = await import("../at-job.service");
    await resumeAtJob(companyUuid, actor, paused.uuid);
    await pollAtJobs(now);
    await expect(db.atJob.findUnique({ where: { uuid: paused.uuid } })).resolves.toMatchObject({ state: "missed" });
    await db.atJob.delete({ where: { uuid: future.uuid } });
  });

  it("runs a future pending job manually", async () => {
    const job = await enqueue("Run now", 60_000);
    await expect(manual(job.uuid)).resolves.toMatchObject({ outcome: "created" });
    await expect(db.atJob.findUnique({ where: { uuid: job.uuid } })).resolves.toBeNull();
    await expect(manual(job.uuid)).rejects.toMatchObject({ status: 404 });
  });

  it("runs a paused job through the API-facing runAtJobNow and hides another company's job", async () => {
    const job = await enqueue("Run now API", 60_000, false);
    await expect(runAtJobNow(companyUuid, actor, job.uuid)).resolves.toEqual({
      outcome: "created", taskUuid: expect.any(String), taskProjectUuid: projectUuid,
    });
    await expect(db.atJob.findUnique({ where: { uuid: job.uuid } })).resolves.toBeNull();
    const again = await enqueue("Run now API foreign", 60_000);
    try {
      await expect(runAtJobNow("00000000-0000-4000-8000-000000000000", actor, again.uuid))
        .rejects.toMatchObject({ status: 404 });
    } finally {
      await db.atJob.delete({ where: { uuid: again.uuid } });
    }
  });

  it("rolls back the created task and claim if recording project activity fails", async () => {
    const job = await enqueue("Rollback", 0);
    const activity = await import("../activity.service");
    const write = vi.spyOn(activity, "createActivityInTx").mockRejectedValueOnce(new Error("Activity write failed"));
    try {
      await expect(tick(job.uuid)).resolves.toEqual({ outcome: "failed", error: "Could not create scheduled task" });
    } finally {
      write.mockRestore();
    }
    await expect(db.atJobClaim.count({ where: { atJobUuid: job.uuid } })).resolves.toBe(0);
    await expect(db.task.count({ where: { companyUuid, title: { startsWith: "Rollback " } } })).resolves.toBe(0);
    await expect(tick(job.uuid)).resolves.toMatchObject({ outcome: "created" });
  });

  it("keeps a failed job with its error, retries within the window and marks it missed after the cutoff", async () => {
    const job = await enqueue("Retry", 0);
    await db.agent.update({ where: { uuid: assigneeUuid }, data: { permissions: [] } });
    try {
      await expect(tick(job.uuid)).resolves.toMatchObject({ outcome: "failed", error: expect.stringContaining("task:write") });
      await expect(db.atJob.findUnique({ where: { uuid: job.uuid } })).resolves.toMatchObject({
        state: "pending", lastError: expect.stringContaining("task:write"),
      });
      await expect(db.atJobClaim.count({ where: { atJobUuid: job.uuid } })).resolves.toBe(0);
      await expect(tick(job.uuid, new Date(now.getTime() + 30_000))).resolves.toMatchObject({ outcome: "failed" });
      await expect(tick(job.uuid, new Date(now.getTime() + 90_001))).resolves.toEqual({ outcome: "missed" });
      await expect(manual(job.uuid)).resolves.toMatchObject({ outcome: "failed" });
      await expect(db.atJob.findUnique({ where: { uuid: job.uuid } })).resolves.toMatchObject({
        state: "missed", lastError: expect.stringContaining("task:write"),
      });
    } finally {
      await db.agent.update({ where: { uuid: assigneeUuid }, data: { permissions: ["task:write"] } });
    }
    await expect(manual(job.uuid)).resolves.toMatchObject({ outcome: "created" });
  });

  it("advances past a full page of retrying jobs that share the same fire time", async () => {
    const { pollAtJobs } = await import("../at-job-runner.service");
    const jobs = await Promise.all(Array.from({ length: 17 }, (_, index) => enqueue(`Page ${index}`, 0)));
    jobs.sort((a, b) => a.uuid.localeCompare(b.uuid));
    const healthy = jobs.pop()!;
    const firstPage = jobs.map(({ uuid }) => uuid);
    await db.atJob.updateMany({ where: { uuid: { in: firstPage } }, data: { assigneeUuid: "missing" } });

    await pollAtJobs(now);
    await expect(db.atJob.count({
      where: { uuid: { in: firstPage }, state: "pending", lastError: { not: null } },
    })).resolves.toBe(16);
    await expect(db.atJob.findUnique({ where: { uuid: healthy.uuid } })).resolves.toMatchObject({ state: "pending" });

    await pollAtJobs(new Date(now.getTime() + 30_000));
    await expect(db.atJob.findUnique({ where: { uuid: healthy.uuid } })).resolves.toBeNull();
    await expect(db.activity.count({ where: { projectUuid, action: "at_job_ran", actorUuid: healthy.uuid } }))
      .resolves.toBe(1);
  });

});
