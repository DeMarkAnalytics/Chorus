import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const inDays = (days: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + days * 86_400_000).toISOString();

describe.skipIf(!databaseUrl)("at job persistence on PostgreSQL", () => {
  let db: PrismaClient;
  let companyUuid: string;
  let projectUuid: string;
  let otherProjectUuid: string;
  let privateProjectUuid: string;
  let assigneeUuid: string;
  let actor: { type: "user"; uuid: string };
  let atJobs: typeof import("../at-job.service");

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
    state.db = db;
    atJobs = await import("../at-job.service");
    companyUuid = (await db.company.create({ data: { name: "at-jobs" } })).uuid;
    const owner = await db.user.create({
      data: { companyUuid, oidcSub: companyUuid, email: `${companyUuid}@test.local`, name: "Owner" },
    });
    actor = { type: "user", uuid: owner.uuid };
    projectUuid = (await db.project.create({ data: { companyUuid, name: "public" } })).uuid;
    otherProjectUuid = (await db.project.create({ data: { companyUuid, name: "other" } })).uuid;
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
      await db.atJobClaim.deleteMany({ where: { companyUuid } });
      await db.atJob.deleteMany({ where: { companyUuid } });
      await db.project.deleteMany({ where: { companyUuid } });
      await db.agent.deleteMany({ where: { companyUuid } });
      await db.user.deleteMany({ where: { companyUuid } });
      await db.company.delete({ where: { uuid: companyUuid } });
    }
    await db?.$disconnect();
  });

  function atJobInput(overrides: Record<string, unknown> = {}) {
    return {
      projectUuid,
      assigneeUuid,
      name: "Renew cert",
      timezone: "America/Phoenix",
      local: inDays(2),
      template: { title: "Renew cert", acceptanceCriteriaItems: [{ description: "Cert renewed" }] },
      ...overrides,
    };
  }

  it("has the claim uniqueness and the due-scan index the runner relies on", async () => {
    const indexes = await db.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('AtJob', 'AtJobClaim')
    `;
    const defs = indexes.map(({ indexdef }) => indexdef);
    expect(defs).toContainEqual(expect.stringMatching(/UNIQUE INDEX .* ON public\."AtJobClaim" USING btree \("atJobUuid", "scheduledFor"\)/));
    expect(defs).toContainEqual(expect.stringMatching(/ON public\."AtJob" USING btree \(state, enabled, "runAt"\)/));
    expect(defs).toContainEqual(expect.stringMatching(/ON public\."AtJob" USING btree \("companyUuid", "projectUuid"\)/));
  });

  it("creates, lists by project and state, and orders by run time", async () => {
    const late = await atJobs.createAtJob(companyUuid, actor, atJobInput({ name: "Late", local: inDays(5), projectUuid: otherProjectUuid }));
    const soon = await atJobs.createAtJob(companyUuid, actor, atJobInput({ name: "Soon", local: inDays(1) }));
    const paused = await atJobs.createAtJob(companyUuid, actor, atJobInput({ name: "Paused", local: inDays(3), enabled: false }));
    const missed = await atJobs.createAtJob(companyUuid, actor, atJobInput({ name: "Missed", local: inDays(4) }));
    await db.atJob.update({ where: { uuid: missed.uuid }, data: { state: "missed", lastError: "late" } });

    const names = async (filter: Parameters<typeof atJobs.listAtJobs>[2]) =>
      (await atJobs.listAtJobs(companyUuid, actor, filter)).map(({ name }) => name);
    expect(await names({})).toEqual(["Soon", "Paused", "Missed", "Late"]);
    expect(await names({ projectUuid })).toEqual(["Soon", "Paused", "Missed"]);
    expect(await names({ state: "pending" })).toEqual(["Soon", "Late"]);
    expect(await names({ state: "paused" })).toEqual(["Paused"]);
    expect(await names({ state: "missed" })).toEqual(["Missed"]);
    expect(await names({ projectUuid: otherProjectUuid, state: "pending" })).toEqual(["Late"]);
    const page = await atJobs.listAtJobPage(companyUuid, actor, { skip: 1, take: 2 });
    expect(page.total).toBe(4);
    expect(page.atJobs.map(({ name }) => name)).toEqual(["Paused", "Missed"]);
    expect(soon).toMatchObject({ state: "pending", enabled: true, timezone: "America/Phoenix", createdByUuid: actor.uuid });

    // Missed jobs cannot be paused; editing the time re-arms one and clears its error.
    await expect(atJobs.pauseAtJob(companyUuid, actor, missed.uuid)).rejects.toMatchObject({ status: 400 });
    const rearmed = await atJobs.updateAtJob(companyUuid, actor, missed.uuid, { when: "in 3 days" });
    expect(rearmed).toMatchObject({ state: "pending", lastError: null });
    expect(rearmed.runAt.getTime()).toBeGreaterThan(Date.now());
    await expect(atJobs.resumeAtJob(companyUuid, actor, paused.uuid)).resolves.toMatchObject({ enabled: true });
    await expect(atJobs.pauseAtJob(companyUuid, actor, paused.uuid)).resolves.toMatchObject({ enabled: false });
    await atJobs.deleteAtJob(companyUuid, actor, late.uuid);
    await expect(atJobs.getAtJob(companyUuid, actor, late.uuid)).rejects.toMatchObject({ status: 404 });
  });

  it("stores a DST-adjusted instant and rejects a second claim for the same fire time", async () => {
    // 2028-03-12 02:30 does not exist in New York (clocks jump 02:00 to 03:00 EDT).
    const { resolveAtTime } = await import("@/lib/at-time");
    const resolved = resolveAtTime({ local: "2028-03-12T02:30", timezone: "America/New_York", now: new Date("2028-01-01T00:00:00Z") });
    expect(resolved).toMatchObject({ adjustment: "gap-shifted", wallClock: "2028-03-12T03:30:00" });

    const job = await atJobs.createAtJob(companyUuid, actor, atJobInput({ name: "Claimed", local: inDays(1) }));
    const scheduledFor = job.runAt;
    await db.atJobClaim.create({ data: { atJobUuid: job.uuid, companyUuid, scheduledFor } });
    await expect(db.atJobClaim.create({ data: { atJobUuid: job.uuid, companyUuid, scheduledFor } }))
      .rejects.toMatchObject({ code: "P2002" });
    await db.atJobClaim.create({ data: { atJobUuid: job.uuid, companyUuid, scheduledFor: new Date(scheduledFor.getTime() + 1000) } });
  });

  it("deletes a job's claims with it, and nothing else", async () => {
    const job = await atJobs.createAtJob(companyUuid, actor, atJobInput({ name: "Cascade" }));
    const keep = await atJobs.createAtJob(companyUuid, actor, atJobInput({ name: "Keep" }));
    for (const { uuid } of [job, keep]) {
      await db.atJobClaim.create({ data: { atJobUuid: uuid, companyUuid, scheduledFor: new Date() } });
    }
    await db.atJob.update({ where: { uuid: job.uuid }, data: { state: "missed" } });
    await atJobs.dismissAtJob(companyUuid, actor, job.uuid);
    expect(await db.atJobClaim.count({ where: { atJobUuid: job.uuid } })).toBe(0);
    expect(await db.atJobClaim.count({ where: { atJobUuid: keep.uuid } })).toBe(1);
    await atJobs.deleteAtJob(companyUuid, actor, keep.uuid);
    expect(await db.atJobClaim.count({ where: { atJobUuid: keep.uuid } })).toBe(0);
  });

  it("applies the same private-project and assignee rules as schedules", async () => {
    await expect(atJobs.createAtJob(companyUuid, actor, atJobInput({ projectUuid: privateProjectUuid })))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining("editor access") });
    const owned = await db.agent.create({
      data: { companyUuid, ownerUuid: actor.uuid, name: "Private assignee", roles: ["developer"] },
    });
    const job = await atJobs.createAtJob(companyUuid, actor, atJobInput({ projectUuid: privateProjectUuid, assigneeUuid: owned.uuid }));
    const outsider = { type: "agent", uuid: assigneeUuid } as const;
    for (const uuid of [job.uuid, "absent"]) {
      await expect(atJobs.getAtJob(companyUuid, outsider, uuid)).rejects.toMatchObject({
        code: "NOT_FOUND", status: 404, message: "At job not found",
      });
    }
    await expect(atJobs.listAtJobs(companyUuid, outsider)).resolves.not.toContainEqual(expect.objectContaining({ uuid: job.uuid }));
    await expect(atJobs.deleteAtJob(companyUuid, outsider, job.uuid)).rejects.toMatchObject({ status: 404 });
    expect(await db.atJob.count({ where: { uuid: job.uuid } })).toBe(1);
  });
});
