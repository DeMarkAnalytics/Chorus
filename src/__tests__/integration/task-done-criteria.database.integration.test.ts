// A criteria change and a verify at the same time never leave a task done with an unmet required criterion.
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createTranslator } from "next-intl";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";
import en from "../../../messages/en.json";
import zh from "../../../messages/zh.json";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, locale: "en" as "en" | "zh" }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "acceptanceCriteria") =>
    createTranslator({ locale: state.locale, messages: state.locale === "en" ? en : zh, namespace }),
}));

import { markCriteriaAction, resetCriterionAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/criteria-actions";
import { verifyTaskFromPending } from "@/app/(dashboard)/pending/actions";
import { updateTaskFieldsAction, verifyTaskAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { moveTaskToColumnAction } from "@/app/(dashboard)/projects/[uuid]/tasks/actions";
import { PATCH } from "@/app/api/tasks/[uuid]/route";
import { createMcpServer } from "@/mcp/server";
import { registerAdminTools } from "@/mcp/tools/admin";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPublicTools } from "@/mcp/tools/public";
import { adminAgent, callRoute, countLockWaits, createWorld, mcpTools, overlapOnLock, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { deleteProject } from "@/services/project.service";
import { markAcceptanceCriteria, reportCriteriaSelfCheck, resetAcceptanceCriterion, updateTask } from "@/services/task.service";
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
  let developer: AgentAuthContext;
  let taskAdmin: AgentAuthContext;
  let task: string;
  let criterion: string;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 5, application_name: APP });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    world = await createWorld(db);
    admin = await adminAgent(world);
    taskAdmin = await world.newAgent("Task admin", ["developer_agent"], ["task:admin"]);
    developer = await world.newAgent("Developer", ["developer_agent"]);
    state.auth = world.person;
  });
  afterAll(async () => {
    const where = { companyUuid: world.companyUuid };
    for (const table of ["activity", "task", "proposal", "projectMember", "project", "designPluginConfig", "agent", "user"] as const) {
      await (db[table] as typeof db.task).deleteMany({ where });
    }
    await db.company.deleteMany({ where: { uuid: world.companyUuid } });
    await db.$disconnect();
    await pool.end();
  });
  beforeEach(async () => {
    state.db = db;
    state.locale = "en";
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

  const stored = async () => {
    const row = await db.task.findUniqueOrThrow({ where: { uuid: task }, include: { acceptanceCriteriaItems: true } });
    return { status: row.status, criteria: row.acceptanceCriteriaItems.map((item) => item.status) };
  };

  /** Pauses `first` just before the write it makes after its checks, and lets `second` run into its lock. */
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
    return overlapOnLock(() => countLockWaits(db, APP), reached.promise, resume.resolve, first(), () => {
      state.db = db;
      return second();
    });
  };

  const user = () => ({ type: "user", actorUuid: world.person.actorUuid });
  const failCriterion = () => markCriteriaAction(task, [{ uuid: criterion, status: "failed" }]);
  const verify = () => verifyTaskAction(task);
  const replaceCriteria = (criteria: { description: string }[]) => updateTask(task, {}, undefined, "to_verify", { criteria });

  it.each([
    ["en", "At least one acceptance criterion with a non-empty description is required."],
    ["zh", "至少需要一条非空的验收标准。"],
  ] as const)("asks for a criterion on every path to Done (%s UI)", async (locale, localizedMessage) => {
    state.locale = locale;
    const proposalUuid = await world.newProposal([], { status: "approved" });
    await db.acceptanceCriterion.deleteMany({ where: { taskUuid: task } });
    const row = await db.task.update({ where: { uuid: task }, data: { proposalUuid } });
    const message = "Add at least one acceptance criterion before marking this proposal task as Done.";

    await expect(verify()).resolves.toMatchObject({ success: false, error: localizedMessage });
    await expect(moveTaskToColumnAction(task, "done", world.projectUuid))
      .resolves.toEqual({ success: false, error: localizedMessage });
    await expect(verifyTaskFromPending(task, row.updatedAt.toISOString()))
      .resolves.toMatchObject({ success: false, error: localizedMessage });
    await expect(callRoute(PATCH, { uuid: task }, { status: "done" }, "PATCH"))
      .resolves.toMatchObject({ status: 400, body: { success: false, error: { message } } });

    const server = createMcpServer(admin);
    const client = new Client({ name: "test", version: "1" });
    const [near, far] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(far), client.connect(near)]);
    try {
      await expect(client.callTool({ name: "chorus_admin_verify_task", arguments: { taskUuid: task } }))
        .resolves.toMatchObject({ isError: true, content: [{ type: "text", text: message }] });
    } finally {
      await client.close();
    }
    expect(await stored()).toEqual({ status: "to_verify", criteria: [] });
  });

  it.each([
    { label: "a proposal task with passed criteria", proposal: true, criterion: { required: true, status: "passed" } },
    { label: "a proposal task with only an optional criterion", proposal: true, criterion: { required: false, status: "pending" } },
    { label: "a Quick Task with passed criteria", proposal: false, criterion: { required: true, status: "passed" } },
    { label: "a Quick Task with no criteria", proposal: false, criterion: null },
  ])("still verifies $label", async ({ proposal, criterion: criterionState }) => {
    if (proposal) {
      const proposalUuid = await world.newProposal([], { status: "approved" });
      await db.task.update({ where: { uuid: task }, data: { proposalUuid } });
    }
    if (criterionState) {
      await db.acceptanceCriterion.update({ where: { uuid: criterion }, data: criterionState });
    } else {
      await db.acceptanceCriterion.delete({ where: { uuid: criterion } });
    }
    await expect(verify()).resolves.toEqual({ success: true });
    expect(await stored()).toMatchObject({ status: "done" });
  });

  const editCriteria = (actor: AgentAuthContext, items: { description: string; required?: boolean }[], fields = {}) =>
    mcpTools((server) => registerPublicTools(server, actor)).call("chorus_update_task", {
      taskUuid: task, acceptanceCriteriaItems: items, ...fields,
    });

  const assignToDeveloper = (status: string) => db.task.update({
    where: { uuid: task }, data: { status, assigneeType: "agent", assigneeUuid: developer.actorUuid },
  });

  const criteriaHistory = () => db.activity.findMany({
    where: { targetUuid: task, action: "acceptance_criteria_replaced" },
    select: { actorType: true, actorUuid: true, value: true },
  });

  it.each([
    ["omitted", [{ description: "notes", required: false }]],
    ["reworded", [{ description: "works sometimes" }]],
    ["optional", [{ description: "works", required: false }]],
  ])("refuses an update with a required criterion %s", async (_label, criteria) => {
    await assignToDeveloper("in_progress");
    expect(await editCriteria(developer, criteria, { title: "New title", status: "to_verify" }))
      .toMatchObject({ isError: true, text: expect.stringContaining("Keep every existing required") });
    expect(await db.task.findUniqueOrThrow({ where: { uuid: task } }))
      .toMatchObject({ title: "Task", status: "in_progress" });
    expect(await db.acceptanceCriterion.findUniqueOrThrow({ where: { uuid: criterion } }))
      .toMatchObject({ description: "works", required: true, status: "passed" });
    expect(await db.activity.count({ where: { targetUuid: task } })).toBe(0);
  });

  it("preserves duplicate required criteria and records the prior list on replacement", async () => {
    await assignToDeveloper("in_progress");
    await db.acceptanceCriterion.create({ data: { taskUuid: task, description: " works ", required: true, sortOrder: 1 } });
    const replacement = [{ description: "works" }, { description: "notes", required: false }];
    expect(await editCriteria(developer, replacement)).toMatchObject({ isError: true });
    expect(await criteriaHistory()).toEqual([]);

    expect(await editCriteria(developer, [...replacement, { description: "works" }]))
      .toMatchObject({ isError: false });
    expect(await criteriaHistory()).toEqual([{
      actorType: "agent", actorUuid: developer.actorUuid,
      value: { previousCriteria: [{ description: "works", required: true }, { description: " works ", required: true }] },
    }]);
    expect(await db.acceptanceCriterion.findMany({
      where: { taskUuid: task }, select: { description: true, required: true },
    })).toEqual(expect.arrayContaining([
      { description: "works", required: true }, { description: " works ", required: true }, { description: "notes", required: false },
    ]));
  });

  it("permits pre-start edits and preserves the criteria when the edit starts work", async () => {
    await assignToDeveloper("assigned");
    expect(await editCriteria(developer, [{ description: "new" }], { status: "in_progress" }))
      .toMatchObject({ isError: true });
    expect(await stored()).toEqual({ status: "assigned", criteria: ["passed"] });
    expect(await editCriteria(developer, [{ description: "new" }])).toMatchObject({ isError: false });
  });

  it("permits a human and an agent with a custom task:admin grant to edit after work starts", async () => {
    expect(await editCriteria(taskAdmin, [{ description: "admin change" }])).toMatchObject({ isError: false });
    expect(await updateTaskFieldsAction({
      taskUuid: task, projectUuid: world.projectUuid, title: "Task",
      acceptanceCriteriaItems: [{ description: "human change" }],
    })).toMatchObject({ success: true });
    expect(await criteriaHistory()).toEqual(expect.arrayContaining([
      { actorType: "agent", actorUuid: taskAdmin.actorUuid, value: { previousCriteria: [{ description: "works", required: true }] } },
      { actorType: "user", actorUuid: world.person.actorUuid, value: { previousCriteria: [{ description: "admin change", required: true }] } },
    ]));
  });

  it("uses the committed status when work starts concurrently with a criteria edit", async () => {
    await assignToDeveloper("assigned");
    const [started, refused] = await overlap("Activity",
      () => updateTask(task, { status: "in_progress" }, undefined, "assigned"),
      () => updateTask(task, { title: "New title" }, {
        actorType: "agent", actorUuid: developer.actorUuid, auth: developer,
      }, undefined, { criteria: [{ description: "new" }] }));
    expect(started).toMatchObject({ value: { status: "in_progress" } });
    expect(refused).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(await stored()).toEqual({ status: "in_progress", criteria: ["passed"] });
    expect(await criteriaHistory()).toEqual([]);
  });

  it.each([
    ["the task panel", verify],
    ["the board", () => moveTaskToColumnAction(task, "done", world.projectUuid)],
    ["REST", () => callRoute(PATCH, { uuid: task }, { status: "done" }, "PATCH")],
    ["MCP", () => mcpTools((server) => registerAdminTools(server, admin)).call("chorus_admin_verify_task", { taskUuid: task })],
  ])("a verify from %s waits for a criterion being marked failed, then is refused", async (_label, finish) => {
    const [marked, refused] = await overlap("AcceptanceCriterion", failCriterion, finish);
    expect(marked).toMatchObject({ value: { success: true } });
    expect(JSON.stringify(refused)).toContain("Not all required acceptance criteria are passed");
    expect(await stored()).toEqual({ status: "to_verify", criteria: ["failed"] });
  });

  it.each([
    ["reset", () => resetCriterionAction(task, criterion)],
    ["replaced", () => replaceCriteria([{ description: "new" }])],
  ])("a verify waits for a criterion being %s, then is refused", async (_label, change) => {
    const [, refused] = await overlap("AcceptanceCriterion", change, verify);
    expect(refused).toMatchObject({ value: { success: false } });
    expect(await stored()).toEqual({ status: "to_verify", criteria: ["pending"] });
  });

  it.each([
    ["marking", () => markAcceptanceCriteria(world.companyUuid, task, [{ uuid: criterion, status: "failed" }], user()), { error: { code: "CONFLICT", status: 409 } }],
    ["marking in the panel", failCriterion, { value: { success: false, reason: "statusChanged" } }],
    ["resetting in the panel", () => resetCriterionAction(task, criterion), { value: { success: false, reason: "statusChanged" } }],
    ["replacing", () => replaceCriteria([{ description: "new" }]), { error: { code: "CONFLICT", status: 409 } }],
  ])("%s a criterion waits for a verify, then is refused", async (_label, change, refusal) => {
    const [verified, refused] = await overlap("Activity", verify, change);
    expect(verified).toEqual({ value: { success: true } });
    expect(refused).toMatchObject(refusal);
    expect(await stored()).toEqual({ status: "done", criteria: ["passed"] });
  });

  it("keeps a self-check that waited for a verify", async () => {
    const [verified] = await overlap("Activity", verify, () =>
      reportCriteriaSelfCheck(world.companyUuid, task, [{ uuid: criterion, devStatus: "passed" }], user()));
    expect(verified).toEqual({ value: { success: true } });
    expect(await stored()).toEqual({ status: "done", criteria: ["passed"] });
    expect((await db.acceptanceCriterion.findUniqueOrThrow({ where: { uuid: criterion } })).devStatus).toBe("passed");
  });

  it.each([
    ["marking", () => markCriteriaAction(task, [{ uuid: criterion, status: "failed" }], "to_verify"), { success: false, reason: "statusChanged" }],
    ["resetting", () => resetCriterionAction(task, criterion, "to_verify"), { success: false, reason: "statusChanged" }],
  ])("%s a criterion from a page that missed a verify is refused", async (_label, change, refusal) => {
    expect(await verify()).toEqual({ success: true });
    expect(await change()).toMatchObject(refusal);
    expect(await stored()).toEqual({ status: "done", criteria: ["passed"] });
  });

  it.each([
    ["marking", failCriterion],
    ["resetting", () => resetCriterionAction(task, criterion)],
    ["replacing", () => updateTaskFieldsAction({ taskUuid: task, projectUuid: world.projectUuid, title: "Task", acceptanceCriteriaItems: [{ description: "new" }] })],
  ])("%s a criterion is refused when a verify commits after the action read the task", async (_label, change) => {
    // The second task read is the service's own, after the action has read the status.
    let reads = 0;
    const verifyCommits = async () => {
      if (reads++ === 0) await db.task.update({ where: { uuid: task }, data: { status: "done" } });
    };
    state.db = db.$extends({ query: { task: {
      findFirst: async ({ args, query }) => {
        if (args.select && "status" in args.select && "projectUuid" in args.select) await verifyCommits();
        return query(args);
      },
      // A save from the edit form reads the task in its transaction, before it locks it.
      findUnique: async ({ args, query }) => {
        if (args.select && "proposalUuid" in args.select) await verifyCommits();
        return query(args);
      },
    } } });
    expect(await change()).toMatchObject({ success: false });
    expect(reads).toBeGreaterThan(0);
    expect(await stored()).toEqual({ status: "done", criteria: ["passed"] });
  });

  it("a criteria write waits for whoever holds the task row", async () => {
    let marking: Promise<unknown> | undefined;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "uuid" FROM "Task" WHERE "uuid" = ${task} FOR UPDATE`;
      marking = failCriterion();
      await vi.waitFor(async () => expect(await countLockWaits(db, APP)).toBe(1), { timeout: 2_000 });
    }, { timeout: 15_000 });
    expect(await marking).toMatchObject({ success: true });
  });

  it("a project delete waits for a criteria write instead of deadlocking", async () => {
    const projectUuid = await world.newProject("doomed");
    await db.task.update({ where: { uuid: task }, data: { projectUuid } });
    const [reset, deleted] = await overlap("AcceptanceCriterion",
      () => resetAcceptanceCriterion(world.companyUuid, task, criterion), () => deleteProject(world.companyUuid, projectUuid));
    expect(reset).toEqual({ value: undefined });
    expect(deleted).toEqual({ value: true });
    expect(await db.acceptanceCriterion.count({ where: { taskUuid: task } })).toBe(0);
  });

  it("writes a criterion once however often a call repeats it, and the last entry wins", async () => {
    let writes = 0;
    state.db = db.$extends({ query: { acceptanceCriterion: { update: ({ args, query }) => { writes++; return query(args); } } } });
    const repeated = [...Array(199).fill({ uuid: criterion, status: "failed" }), { uuid: criterion, status: "passed" }];
    await markAcceptanceCriteria(world.companyUuid, task, repeated, user());
    expect(writes).toBe(1);
    expect(await stored()).toEqual({ status: "to_verify", criteria: ["passed"] });
  });

  it("refuses more than 200 criteria in one call before it takes a lock", async () => {
    const many = Array.from({ length: 201 }, (_, i) => ({ uuid: `c${i}`, description: `AC ${i}` }));
    const locks = vi.spyOn(db, "$transaction");
    const refusal = { status: 400, message: "Send at most 200 acceptance criteria in one call." };
    await expect(markAcceptanceCriteria(world.companyUuid, task, many.map((c) => ({ ...c, status: "failed" as const })), user())).rejects.toMatchObject(refusal);
    await expect(reportCriteriaSelfCheck(world.companyUuid, task, many.map((c) => ({ ...c, devStatus: "failed" as const })), user())).rejects.toMatchObject(refusal);
    await expect(replaceCriteria(many)).rejects.toMatchObject(refusal);
    expect(locks).not.toHaveBeenCalled();
    locks.mockRestore();
    expect(await stored()).toEqual({ status: "to_verify", criteria: ["passed"] });
    await replaceCriteria(many.slice(1));
    expect((await stored()).criteria).toHaveLength(200);
  });

  it.each([
    ["chorus_mark_acceptance_criteria", "criteria", { uuid: "c", status: "failed" }],
    ["chorus_report_criteria_self_check", "criteria", { uuid: "c", devStatus: "failed" }],
    ["chorus_update_task", "acceptanceCriteriaItems", { description: "AC" }],
  ])("%s refuses more than 200 criteria in its input", async (tool, field, item) => {
    const tools = mcpTools((server) => {
      for (const register of [registerAdminTools, registerDeveloperTools, registerPublicTools]) register(server, admin);
    });
    await expect(tools.call(tool, { taskUuid: task, [field]: Array(201).fill(item) })).rejects.toThrow("too_big");
    expect(await stored()).toEqual({ status: "to_verify", criteria: ["passed"] });
  });

  it.each([undefined, { not: "" }, { startsWith: "" }])("refuses a criterion id of %j", async (uuid) => {
    expect(await markCriteriaAction(task, [{ uuid: uuid as unknown as string, status: "failed" }])).toMatchObject({ success: false });
    expect(await stored()).toEqual({ status: "to_verify", criteria: ["passed"] });
  });

  it("still marks a criterion of a task that was already done", async () => {
    await db.task.update({ where: { uuid: task }, data: { status: "done" } });
    expect(await failCriterion()).toMatchObject({ success: true });
    expect(await stored()).toEqual({ status: "done", criteria: ["failed"] });
  });
});
