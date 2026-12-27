// A new task is saved together with its criteria, and criteria evidence has a length limit.
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getAuthContext: async () => state.auth,
}));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { POST as postTask } from "@/app/api/projects/[uuid]/tasks/route";
import { PATCH as patchTask } from "@/app/api/tasks/[uuid]/route";
import { markCriteriaAction, selfCheckCriteriaAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/criteria-actions";
import { createTaskAction, updateTaskFieldsAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import {
  MAX_CRITERIA_PER_CREATE,
  MAX_CRITERIA_PER_WRITE,
  MAX_CRITERION_DESCRIPTION_LENGTH,
  MAX_CRITERION_EVIDENCE_LENGTH,
  MAX_TASKS_PER_CREATE,
} from "@/lib/acceptance-criteria";
import { createMcpServer } from "@/mcp/server";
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
    for (const table of ["referenceArtifact", "activity", "task", "proposal", "idea", "projectMember", "project", "designPluginConfig", "agent", "user"] as const) {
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

  it("rejects a blank task priority and defaults an omitted priority", async () => {
    const create = (body: object) => postTask(
      new NextRequest("http://localhost/api/projects/tasks", { method: "POST", body: JSON.stringify(body) }),
      { params: Promise.resolve({ uuid: world.projectUuid }) },
    );
    const invalid = await create({ title: "New task", priority: "" });
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({
      success: false, error: { details: { priority: "Priority must be low, medium, or high" } },
    });
    expect(await savedTasks()).toEqual([]);

    const valid = await create({ title: "New task" });
    expect(valid.ok).toBe(true);
    expect(await valid.json()).toMatchObject({ success: true, data: { priority: "medium" } });
  });

  describe("task idea link viewer check", () => {
    let localIdea: string;
    let otherIdea: string;
    let limitedIdea: string;
    let taskUuid: string;

    beforeAll(async () => {
      localIdea = await world.newIdea();
      const newProjectIdea = async (name: string, canView: boolean) => {
        const { uuid: projectUuid } = await db.project.create({
          data: { companyUuid: world.companyUuid, name, visibility: "private", createdByUuid: world.outsider.actorUuid },
        });
        const member = { companyUuid: world.companyUuid, projectUuid };
        await db.projectMember.createMany({ data: [
          { ...member, userUuid: world.outsider.actorUuid, role: "admin" },
          ...(canView ? [{ ...member, userUuid: world.person.actorUuid, role: "viewer" }] : []),
        ] });
        return world.newIdea({ projectUuid });
      };
      otherIdea = await newProjectIdea("Other project", true);
      limitedIdea = await newProjectIdea("Separate project", false);
    });

    beforeEach(async () => {
      const { uuid } = await db.task.create({
        data: {
          companyUuid: world.companyUuid, projectUuid: world.projectUuid,
          title: "Existing task", createdByUuid: world.person.actorUuid,
        },
      });
      taskUuid = uuid;
    });

    const actionInput = (ideaUuid: string) => ({ projectUuid: world.projectUuid, title: "New task", ideaUuid });
    const criteria = [{ description: "works" }];
    const request = (method: string, path: string, body: object) =>
      new NextRequest(`http://localhost/api/${path}`, { method, body: JSON.stringify(body) });
    const httpResult = async (response: Promise<Response>) => {
      const res = await response;
      const body = await res.json();
      return { ok: res.ok, status: res.status, message: body.error?.message };
    };
    const actionResult = async (result: Promise<{ success: boolean; error?: string }>) => {
      const value = await result;
      return { ok: value.success, message: value.error };
    };
    const toolResult = async (name: string, params: Record<string, unknown>) => {
      const server = createMcpServer(admin);
      const client = new Client({ name: "test", version: "1" });
      const [near, far] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(far), client.connect(near)]);
      try {
        const res = await client.callTool({ name, arguments: params });
        const [content] = res.content as { text: string }[];
        return { ok: !res.isError, message: res.isError ? content.text : undefined };
      } finally {
        await client.close();
      }
    };

    it.each([
      ["create action", (ideaUuid: string) => actionResult(createTaskAction(actionInput(ideaUuid))), false],
      ["create action with criteria", (ideaUuid: string) => actionResult(createTaskAction({
        ...actionInput(ideaUuid), acceptanceCriteriaItems: criteria,
      })), false],
      ["edit action", (ideaUuid: string) => actionResult(updateTaskFieldsAction({
        projectUuid: world.projectUuid, taskUuid, ideaUuid,
      })), false],
      ["create route", (ideaUuid: string) => httpResult(postTask(
        request("POST", `projects/${world.projectUuid}/tasks`, actionInput(ideaUuid)),
        { params: Promise.resolve({ uuid: world.projectUuid }) },
      )), true],
      ["edit route", (ideaUuid: string) => httpResult(patchTask(
        request("PATCH", `tasks/${taskUuid}`, { ideaUuid }),
        { params: Promise.resolve({ uuid: taskUuid }) },
      )), true],
      ["create tool", (ideaUuid: string) => toolResult("chorus_create_tasks", {
        projectUuid: world.projectUuid, ideaUuid, tasks: [{ title: "New task", acceptanceCriteriaItems: criteria }],
      }), false],
      ["edit tool", (ideaUuid: string) => toolResult("chorus_update_task", { taskUuid, ideaUuid }), false],
    ] as const)("uses the viewer check for the %s", async (_label, save, isHttp) => {
      const missing = await save(randomUUID());
      expect(missing).toMatchObject({ ok: false, message: "Idea not found", ...(isHttp && { status: 404 }) });
      expect(await save(limitedIdea)).toEqual(missing);
      expect(await save(otherIdea)).toMatchObject({
        ok: false, message: "Idea must be in the same project as the task", ...(isHttp && { status: 400 }),
      });
      expect(await db.task.findMany({ where: { companyUuid: world.companyUuid }, select: { uuid: true, ideaUuid: true } }))
        .toEqual([{ uuid: taskUuid, ideaUuid: null }]);

      expect(await save(localIdea)).toMatchObject({ ok: true });
      expect(await db.task.count({ where: { companyUuid: world.companyUuid, ideaUuid: localIdea } })).toBe(1);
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

  describe("size limits when tasks are created", () => {
    const longest = "d".repeat(MAX_CRITERION_DESCRIPTION_LENGTH);
    const criteria = (count: number, description = "works") => Array.from({ length: count }, () => ({ description }));
    const tasks = (...criteriaCounts: number[]) => criteriaCounts.map((count, index) => ({ title: `Task ${index}`, acceptanceCriteriaItems: criteria(count) }));
    const create = (list: { title: string; acceptanceCriteriaItems: { description: string }[] }[]) =>
      tools.call("chorus_create_tasks", { projectUuid: world.projectUuid, tasks: list });
    const ones = (count: number) => Array.from({ length: count }, () => 1);

    it.each([
      ["without a proposal", async () => undefined],
      ["linked to a proposal", async () => world.newProposal([await world.newIdea()], { status: "approved" })],
    ])("saves a call that is at every limit at once, %s", async (_label, newProposal) => {
      // 50 tasks and 500 criteria: two tasks with 200 each, and every description at its longest.
      const counts = [MAX_CRITERIA_PER_WRITE, MAX_CRITERIA_PER_WRITE, 53, ...ones(MAX_TASKS_PER_CREATE - 3)];
      expect(counts.reduce((total, count) => total + count, 0)).toBe(MAX_CRITERIA_PER_CREATE);
      const proposalUuid = await newProposal();

      const { isError } = await tools.call("chorus_create_tasks", {
        projectUuid: world.projectUuid, ...(proposalUuid && { proposalUuid }),
        // The spaces around a description are not part of its length.
        tasks: counts.map((count, index) => ({ title: `Task ${index}`, acceptanceCriteriaItems: criteria(count, ` ${longest}\n`) })),
      });

      expect(isError).toBe(false);
      const saved = await db.task.findMany({ where: { companyUuid: world.companyUuid }, select: { _count: { select: { acceptanceCriteriaItems: true } } } });
      expect(saved.map((task) => task._count.acceptanceCriteriaItems).sort((a, b) => b - a)).toEqual(counts);
      const [{ shortest }] = await db.$queryRaw<{ shortest: number }[]>`SELECT min(length(c."description"))::int AS shortest
        FROM "AcceptanceCriterion" c JOIN "Task" t ON t."uuid" = c."taskUuid" WHERE t."companyUuid" = ${world.companyUuid}`;
      expect(shortest).toBe(MAX_CRITERION_DESCRIPTION_LENGTH);
    }, 30_000);

    it.each([
      ["one task more than the limit", () => tasks(...ones(MAX_TASKS_PER_CREATE + 1)), /too_big/],
      ["a task with one criterion more than the limit", () => tasks(MAX_CRITERIA_PER_WRITE + 1), /too_big/],
      ["one criterion more than the limit for the call", () => tasks(MAX_CRITERIA_PER_WRITE, MAX_CRITERIA_PER_WRITE, 101), "Create at most 500 acceptance criteria in one call."],
      ["a description one character over the limit", () => [{ title: "Task", acceptanceCriteriaItems: criteria(1, `${longest}d`) }], /too_big/],
    ])("refuses a call with %s and saves none of it", async (_label, list, refusal) => {
      await expect(create(list())).rejects.toThrow(refusal);
      expect(await savedTasks()).toEqual([]);
    });

    it("the New task form saves a task with 200 criteria of the longest description, and refuses one over either limit", async () => {
      const form = (items: { description: string }[]) => createTaskAction({ projectUuid: world.projectUuid, title: "From the form", acceptanceCriteriaItems: items });

      expect(await form(criteria(MAX_CRITERIA_PER_WRITE + 1))).toEqual({ success: false, error: "A task can be created with at most 200 acceptance criteria." });
      expect(await form(criteria(1, `${longest}d`))).toEqual({ success: false, error: "An acceptance criterion's description can be at most 10000 characters." });
      expect(await savedTasks()).toEqual([]);

      expect(await form(criteria(MAX_CRITERIA_PER_WRITE, longest))).toMatchObject({ success: true });
      const [saved] = await savedTasks();
      expect(saved.acceptanceCriteriaItems).toHaveLength(MAX_CRITERIA_PER_WRITE);
      expect(saved.acceptanceCriteriaItems.every((item) => item.description === longest)).toBe(true);
    }, 30_000);
  });

  describe("description length when a task's criteria are replaced", () => {
    const longest = "d".repeat(MAX_CRITERION_DESCRIPTION_LENGTH);
    const stored = "s".repeat(MAX_CRITERION_DESCRIPTION_LENGTH * 2);
    let task: string;

    beforeEach(async () => {
      // The longer description was saved before the limit existed.
      const created = await db.task.create({
        data: {
          companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "Before", createdByUuid: world.person.actorUuid,
          acceptanceCriteriaItems: { create: [{ description: stored, sortOrder: 0 }, { description: "short", sortOrder: 1 }] },
        },
      });
      task = created.uuid;
    });

    const saved = async () => {
      const row = await db.task.findUniqueOrThrow({
        where: { uuid: task },
        select: { title: true, acceptanceCriteriaItems: { orderBy: { sortOrder: "asc" }, select: { description: true } } },
      });
      return { title: row.title, descriptions: row.acceptanceCriteriaItems.map((item) => item.description) };
    };
    const writers: [string, (items: { description: string }[]) => Promise<{ refused: boolean; message: string | undefined }>][] = [
      ["chorus_update_task", async (items) => {
        const { isError, text } = await tools.call("chorus_update_task", { taskUuid: task, title: "After", acceptanceCriteriaItems: items });
        return { refused: isError, message: isError ? text : undefined };
      }],
      ["the task form", async (items) => {
        const result = await updateTaskFieldsAction({ taskUuid: task, projectUuid: world.projectUuid, title: "After", acceptanceCriteriaItems: items });
        return { refused: !result.success, message: "error" in result ? result.error : undefined };
      }],
    ];

    it.each(writers)("%s saves a description at the limit", async (_label, write) => {
      expect(await write([{ description: longest }])).toEqual({ refused: false, message: undefined });
      expect(await saved()).toEqual({ title: "After", descriptions: [longest] });
    });

    it.each(writers)("%s refuses a new description over the limit and changes nothing", async (_label, write) => {
      const refusal = { refused: true, message: "An acceptance criterion's description can be at most 10000 characters." };

      expect(await write([{ description: `${longest}d` }])).toEqual(refusal);
      // The stored description with one character added is a new description.
      expect(await write([{ description: `${stored}s` }, { description: "short" }])).toEqual(refusal);
      // The task stores it once, so a second copy is new as well.
      expect(await write([{ description: stored }, { description: stored }])).toEqual(refusal);

      expect(await saved()).toEqual({ title: "Before", descriptions: [stored, "short"] });
    });

    it("the task form saves no field when the set has no description or one criterion too many", async () => {
      const [, form] = writers[1];

      expect(await form([{ description: "  " }])).toEqual({ refused: true, message: "At least one acceptance criterion with a non-empty description is required." });
      expect(await form(Array.from({ length: MAX_CRITERIA_PER_WRITE + 1 }, () => ({ description: "works" }))))
        .toEqual({ refused: true, message: "Send at most 200 acceptance criteria in one call." });

      expect(await saved()).toEqual({ title: "Before", descriptions: [stored, "short"] });
    });

    it.each(writers)("%s saves a longer description that is already stored and is sent back unchanged", async (_label, write) => {
      expect(await write([{ description: "new first" }, { description: stored }])).toEqual({ refused: false, message: undefined });
      expect(await saved()).toEqual({ title: "After", descriptions: ["new first", stored] });
    });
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

    // The service checks types as well as length.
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
