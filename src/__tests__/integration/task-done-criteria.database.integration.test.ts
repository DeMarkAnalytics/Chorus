// A criteria change and a verify at the same time never leave a task done with an unmet required criterion.
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { markCriteriaAction, resetCriterionAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/criteria-actions";
import { verifyTaskAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { moveTaskToColumnAction } from "@/app/(dashboard)/projects/[uuid]/tasks/actions";
import { PATCH } from "@/app/api/tasks/[uuid]/route";
import { registerAdminTools } from "@/mcp/tools/admin";
import { adminAgent, callRoute, createWorld, mcpTools, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { markAcceptanceCriteria, replaceAcceptanceCriteria, reportCriteriaSelfCheck } from "@/services/task.service";
import type { AgentAuthContext } from "@/types/auth";

const url = process.env.RESEARCH_DATABASE_URL;
// Per process, so lock waits of a parallel run are not counted.
const APP = `task-done-criteria-${process.pid}`;

// Needs two real connections, which the in-memory database cannot give.
describe.skipIf(!url)("criteria changes during a verify", () => {
  let pool: pg.Pool;
  let db: PrismaClient;
  let world: World;
  let admin: AgentAuthContext;
  let task: string;
  let criterion: string;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 5, application_name: APP });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    world = await createWorld(db);
    admin = await adminAgent(world);
    state.auth = world.person;
  });
  afterAll(async () => {
    const where = { companyUuid: world.companyUuid };
    for (const table of ["activity", "task", "projectMember", "project", "designPluginConfig", "agent", "user"] as const) {
      await (db[table] as typeof db.task).deleteMany({ where });
    }
    await db.company.deleteMany({ where: { uuid: world.companyUuid } });
    await db.$disconnect();
    await pool.end();
  });
  beforeEach(async () => {
    state.db = db;
    const created = await db.task.create({
      data: {
        companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "Task", status: "to_verify", createdByUuid: world.person.actorUuid,
        acceptanceCriteriaItems: { create: { description: "works", status: "passed" } },
      },
      include: { acceptanceCriteriaItems: true },
    });
    task = created.uuid;
    criterion = created.acceptanceCriteriaItems[0].uuid;
  });

  const waitingOnLock = async () =>
    (await db.$queryRaw<unknown[]>`SELECT pid FROM pg_stat_activity WHERE application_name = ${APP} AND wait_event_type = 'Lock'`).length;
  const stored = async () => {
    const row = await db.task.findUniqueOrThrow({ where: { uuid: task }, include: { acceptanceCriteriaItems: true } });
    return { status: row.status, criteria: row.acceptanceCriteriaItems.map((item) => item.status) };
  };

  /** Pauses `first` just before the write it makes after its checks, starts `second`, then lets both finish. */
  const overlap = async (model: "Activity" | "AcceptanceCriterion", first: () => Promise<unknown>, second: () => Promise<unknown>) => {
    const reached = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    state.db = db.$extends({ query: { $allModels: { $allOperations: async ({ model: target, operation, args, query }) => {
      if (target === model && !operation.startsWith("find")) {
        reached.resolve();
        await resume.promise;
      }
      return query(args);
    } } } });
    const settle = (run: () => Promise<unknown>) => run().catch((error: unknown) => error);
    const firstResult = settle(first);
    await reached.promise;
    state.db = db;
    let ended = false;
    const secondResult = settle(second).finally(() => { ended = true; });
    try {
      await vi.waitFor(async () => expect(ended || await waitingOnLock() === 1).toBe(true), { timeout: 5_000 });
    } finally {
      resume.resolve();
    }
    return Promise.all([firstResult, secondResult]);
  };

  const user = () => ({ type: "user", actorUuid: world.person.actorUuid });
  const failCriterion = () => markCriteriaAction(task, [{ uuid: criterion, status: "failed" }]);
  const verify = () => verifyTaskAction(task);

  it.each([
    ["the task panel", verify],
    ["the board", () => moveTaskToColumnAction(task, "done", world.projectUuid)],
    ["REST", () => callRoute(PATCH, { uuid: task }, { status: "done" }, "PATCH")],
    ["MCP", () => mcpTools((server) => registerAdminTools(server, admin)).call("chorus_admin_verify_task", { taskUuid: task })],
  ])("a verify from %s waits for a criterion being marked failed, then is refused", async (_label, finish) => {
    const [marked, refused] = await overlap("AcceptanceCriterion", failCriterion, finish);
    expect(marked).toMatchObject({ success: true });
    expect(JSON.stringify(refused)).toContain("Not all required acceptance criteria are passed");
    expect(await stored()).toEqual({ status: "to_verify", criteria: ["failed"] });
  });

  it.each([
    ["reset", () => resetCriterionAction(task, criterion)],
    ["replaced", () => replaceAcceptanceCriteria(world.companyUuid, task, [{ description: "new" }])],
  ])("a verify waits for a criterion being %s, then is refused", async (_label, change) => {
    const [, refused] = await overlap("AcceptanceCriterion", change, verify);
    expect(refused).toMatchObject({ success: false });
    expect(await stored()).toEqual({ status: "to_verify", criteria: ["pending"] });
  });

  it.each([
    ["marking", () => markAcceptanceCriteria(world.companyUuid, task, [{ uuid: criterion, status: "failed" }], user()), { code: "CONFLICT", status: 409 }],
    ["marking in the panel", failCriterion, { success: false, reason: "statusChanged" }],
    ["resetting in the panel", () => resetCriterionAction(task, criterion), { success: false, reason: "statusChanged" }],
    ["replacing", () => replaceAcceptanceCriteria(world.companyUuid, task, [{ description: "new" }]), { code: "CONFLICT", status: 409 }],
  ])("%s a criterion waits for a verify, then is refused", async (_label, change, refusal) => {
    const [verified, refused] = await overlap("Activity", verify, change);
    expect(verified).toEqual({ success: true });
    expect(refused).toMatchObject(refusal);
    expect(await stored()).toEqual({ status: "done", criteria: ["passed"] });
  });

  it("keeps a self-check that waited for a verify", async () => {
    const [verified] = await overlap("Activity", verify, () =>
      reportCriteriaSelfCheck(world.companyUuid, task, [{ uuid: criterion, devStatus: "passed" }], user()));
    expect(verified).toEqual({ success: true });
    expect(await stored()).toEqual({ status: "done", criteria: ["passed"] });
    expect((await db.acceptanceCriterion.findUniqueOrThrow({ where: { uuid: criterion } })).devStatus).toBe("passed");
  });

  it("still marks a criterion of a task that was already done", async () => {
    await db.task.update({ where: { uuid: task }, data: { status: "done" } });
    expect(await failCriterion()).toMatchObject({ success: true });
    expect(await stored()).toEqual({ status: "done", criteria: ["failed"] });
  });
});
