// A new task is saved together with its criteria, and criteria evidence has a length limit.
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { markCriteriaAction, selfCheckCriteriaAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/criteria-actions";
import { createTaskAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { MAX_CRITERION_EVIDENCE_LENGTH } from "@/lib/acceptance-criteria";
import { registerAdminTools } from "@/mcp/tools/admin";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPublicTools } from "@/mcp/tools/public";
import { adminAgent, createWorld, mcpTools, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { createTaskBatch, getAcceptanceStatus, markAcceptanceCriteria, reportCriteriaSelfCheck } from "@/services/task.service";
import type { AgentAuthContext } from "@/types/auth";

const url = process.env.RESEARCH_DATABASE_URL;

// A rollback and a held lock need the real database.
describe.skipIf(!url)("new tasks and their criteria", () => {
  let pool: pg.Pool;
  let db: PrismaClient;
  let world: World;
  let admin: AgentAuthContext;
  let tools: ReturnType<typeof mcpTools>;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 5 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    world = await createWorld(db);
    admin = await adminAgent(world);
    state.auth = world.person;
    tools = mcpTools((server) => {
      for (const register of [registerAdminTools, registerDeveloperTools, registerPublicTools]) register(server, admin);
    });
  });
  afterAll(async () => {
    const where = { companyUuid: world.companyUuid };
    for (const table of ["referenceArtifact", "activity", "task", "projectMember", "project", "designPluginConfig", "agent", "user"] as const) {
      await (db[table] as typeof db.task).deleteMany({ where });
    }
    await db.company.deleteMany({ where: { uuid: world.companyUuid } });
    await db.$disconnect();
    await pool.end();
  });
  beforeEach(async () => {
    state.db = db;
    await db.task.deleteMany({ where: { companyUuid: world.companyUuid } });
  });

  const savedTasks = () => db.task.findMany({
    where: { companyUuid: world.companyUuid },
    orderBy: { title: "asc" },
    select: {
      uuid: true, title: true,
      acceptanceCriteriaItems: { orderBy: { sortOrder: "asc" }, select: { description: true, required: true } },
      dependsOn: { select: { dependsOnUuid: true } },
    },
  });

  /** The database client, failing when the criteria are saved. */
  const failingCriteria = () => db.$extends({ query: { acceptanceCriterion: { createMany: async () => {
    throw new Error("criteria could not be saved");
  } } } });

  describe("chorus_create_tasks without a proposal", () => {
    it("saves a batch with its criteria, dependencies and references", async () => {
      const existing = await db.task.create({
        data: { companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "0 existing", createdByUuid: world.person.actorUuid },
      });

      const { isError, text } = await tools.call("chorus_create_tasks", {
        projectUuid: world.projectUuid,
        tasks: [
          { title: "1 first", draftUuid: "first", acceptanceCriteriaItems: [{ description: "builds" }, { description: "nice to have", required: false }] },
          {
            title: "2 second", acceptanceCriteriaItems: [{ description: " works " }, { description: "  " }],
            dependsOnDraftUuids: ["first"], dependsOnTaskUuids: [existing.uuid],
            references: [{ type: "docs", url: "https://example.com/spec", title: "Spec" }],
          },
        ],
      });

      expect(isError).toBe(false);
      const result = JSON.parse(text);
      expect(result).toEqual({ tasks: [{ uuid: expect.any(String), title: "1 first" }, { uuid: expect.any(String), title: "2 second" }] });
      const [, first, second] = await savedTasks();
      expect(first).toMatchObject({
        uuid: result.tasks[0].uuid,
        acceptanceCriteriaItems: [{ description: "builds", required: true }, { description: "nice to have", required: false }],
        dependsOn: [],
      });
      expect(second.acceptanceCriteriaItems).toEqual([{ description: "works", required: true }]);
      expect(second.dependsOn.map((dependency) => dependency.dependsOnUuid).sort()).toEqual([existing.uuid, first.uuid].sort());
      expect(await db.referenceArtifact.findMany({ where: { targetUuid: second.uuid }, select: { url: true, title: true } }))
        .toEqual([{ url: "https://example.com/spec", title: "Spec" }]);
      expect(await db.activity.count({ where: { targetUuid: { in: [first.uuid, second.uuid] }, action: "created" } })).toBe(2);
    });

    it("saves no task of the batch when a criterion can't be saved, and reports the error", async () => {
      state.db = failingCriteria();

      await expect(tools.call("chorus_create_tasks", {
        projectUuid: world.projectUuid,
        tasks: [
          { title: "1 first", acceptanceCriteriaItems: [{ description: "builds" }] },
          { title: "2 second", acceptanceCriteriaItems: [{ description: "works" }] },
        ],
      })).rejects.toThrow("criteria could not be saved");

      expect(await savedTasks()).toEqual([]);
      expect(await db.acceptanceCriterion.count({ where: { task: { companyUuid: world.companyUuid } } })).toBe(0);
    });
  });

  describe("the New task form", () => {
    const form = () => ({ projectUuid: world.projectUuid, title: "From the form", acceptanceCriteriaItems: [{ description: "works" }, { description: " " }] });

    it("saves the criteria that were entered with the task", async () => {
      const result = await createTaskAction(form());

      const [saved] = await savedTasks();
      expect(result).toEqual({ success: true, taskUuid: saved.uuid });
      expect(saved.acceptanceCriteriaItems).toEqual([{ description: "works", required: true }]);
    });

    it("saves no task when its criteria can't be saved", async () => {
      state.db = failingCriteria();

      expect(await createTaskAction(form())).toEqual({ success: false, error: "Failed to create task" });
      expect(await savedTasks()).toEqual([]);
    });
  });

  it("the service saves no task of a batch in which one has no criterion with a description", async () => {
    const task = { companyUuid: world.companyUuid, projectUuid: world.projectUuid, createdByUuid: world.person.actorUuid };

    await expect(createTaskBatch([
      { ...task, title: "1 first", acceptanceCriteriaItems: [{ description: "builds" }] },
      { ...task, title: "2 second", acceptanceCriteriaItems: [{ description: "  " }] },
    ])).rejects.toMatchObject({ status: 400, message: "At least one acceptance criterion with a non-empty description is required." });

    expect(await savedTasks()).toEqual([]);
  });

  describe("criteria evidence", () => {
    const atLimit = "e".repeat(MAX_CRITERION_EVIDENCE_LENGTH);
    const tooLong = `${atLimit}e`;
    let task: string;
    let criterion: string;

    beforeEach(async () => {
      const created = await db.task.create({
        data: {
          companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "Task", status: "to_verify", createdByUuid: world.person.actorUuid,
          assigneeType: "agent", assigneeUuid: admin.actorUuid,
          acceptanceCriteriaItems: { create: { description: "works" } },
        },
        include: { acceptanceCriteriaItems: true },
      });
      task = created.uuid;
      criterion = created.acceptanceCriteriaItems[0].uuid;
    });

    const stored = () => db.acceptanceCriterion.findUniqueOrThrow({
      where: { uuid: criterion }, select: { devStatus: true, devEvidence: true, status: true, evidence: true },
    });

    it("accepts evidence at the limit in a self-check and in a mark", async () => {
      const checked = await tools.call("chorus_report_criteria_self_check", { taskUuid: task, criteria: [{ uuid: criterion, devStatus: "passed", devEvidence: atLimit }] });
      const marked = await tools.call("chorus_mark_acceptance_criteria", { taskUuid: task, criteria: [{ uuid: criterion, status: "passed", evidence: atLimit }] });

      expect([checked.isError, marked.isError]).toEqual([false, false]);
      expect(await stored()).toEqual({ devStatus: "passed", devEvidence: atLimit, status: "passed", evidence: atLimit });
    });

    it.each([
      ["chorus_report_criteria_self_check", { devStatus: "passed", devEvidence: tooLong }],
      ["chorus_mark_acceptance_criteria", { status: "passed", evidence: tooLong }],
    ])("%s refuses evidence over the limit", async (tool, mark) => {
      await expect(tools.call(tool, { taskUuid: task, criteria: [{ uuid: criterion, ...mark }] })).rejects.toThrow(/too_big|10000/);
      expect(await stored()).toEqual({ devStatus: "pending", devEvidence: null, status: "pending", evidence: null });
    });

    it.each([
      ["a self-check", () => reportCriteriaSelfCheck(world.companyUuid, task, [{ uuid: criterion, devStatus: "passed", devEvidence: tooLong }], world.person)],
      ["a mark", () => markAcceptanceCriteria(world.companyUuid, task, [{ uuid: criterion, status: "passed", evidence: tooLong }], world.person)],
    ])("%s with evidence over the limit is refused without waiting for the project lock", async (_label, write) => {
      // Another connection holds the lock every criteria write takes first. A write that reached it would wait until the test timed out.
      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Project" WHERE "uuid" = ${world.projectUuid} FOR UPDATE`;
        await expect(write()).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400, message: "Evidence for one criterion must be text of at most 10000 characters." });
      });
      expect(await stored()).toEqual({ devStatus: "pending", devEvidence: null, status: "pending", evidence: null });
    }, 5_000);

    // The panel's actions pass their arguments on as they arrive, so a value that is not text must be refused as well.
    it.each([
      ["a self-check", (evidence: string) => selfCheckCriteriaAction(task, [{ uuid: criterion, devStatus: "passed", devEvidence: evidence }])],
      ["a mark", (evidence: string) => markCriteriaAction(task, [{ uuid: criterion, status: "passed", evidence }])],
    ])("%s from the task panel is refused with evidence over the limit, as text or wrapped in an object", async (_label, write) => {
      expect(await write(tooLong)).toMatchObject({ success: false });
      expect(await write({ set: tooLong } as never)).toMatchObject({ success: false });
      expect(await stored()).toEqual({ devStatus: "pending", devEvidence: null, status: "pending", evidence: null });
    });

    it("still loads longer evidence that was stored before the limit", async () => {
      const long = "e".repeat(MAX_CRITERION_EVIDENCE_LENGTH * 2);
      await db.acceptanceCriterion.update({ where: { uuid: criterion }, data: { devStatus: "passed", devEvidence: long, status: "passed", evidence: long } });
      const other = await db.acceptanceCriterion.create({ data: { taskUuid: task, description: "second", sortOrder: 1 } });

      // A write to another criterion of the task leaves it alone.
      await markAcceptanceCriteria(world.companyUuid, task, [{ uuid: other.uuid, status: "passed", evidence: "ok" }], world.person);

      const { items } = await getAcceptanceStatus(world.companyUuid, task);
      expect(items[0]).toMatchObject({ devEvidence: long, evidence: long });
      const shown = JSON.parse((await tools.call("chorus_get_task", { taskUuid: task })).text);
      expect(shown.acceptanceCriteriaItems[0]).toMatchObject({ devEvidence: long, evidence: long });
    });
  });
});
