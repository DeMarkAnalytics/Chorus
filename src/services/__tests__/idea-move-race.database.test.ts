// moveIdea against calls that link a task to the idea, delete one of the two projects, or move another idea back.
// Needs several real connections, which the in-memory database cannot give.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

import { getIdeaFeatureBranch } from "@/services/idea-feature-branch.service";
import { moveIdea } from "@/services/idea.service";
import { deleteProject } from "@/services/project.service";
import { createTask, createTaskBatch, updateTask } from "@/services/task.service";
import { countLockWaits, createWorld, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `idea-move-race-${process.pid}`;

type Call = { model?: string; operation: string; sql: string };
type Result = { value?: unknown; error?: unknown };

describe.skipIf(!databaseUrl)("an idea move while something else happens", { timeout: 30_000 }, () => {
  let backend: Awaited<ReturnType<typeof startPostgresDatabase>>;
  let db: PrismaClient;
  let w: World;
  let source: string;
  let target: string;
  let ideaUuid: string;

  beforeAll(async () => {
    backend = await startPostgresDatabase(databaseUrl!, "idea_move_race", APP);
    db = backend.db;
  }, 60_000);
  afterAll(async () => { await backend?.stop(); }, 60_000);
  afterEach(() => { state.db = db; });
  beforeEach(async () => {
    state.db = db;
    w = await createWorld(db);
    source = w.projectUuid;
    target = await w.newProject("target");
    ideaUuid = await w.newIdea();
  });

  const settle = (call: Promise<unknown>): Promise<Result> => call.then((value) => ({ value }), (error: unknown) => ({ error }));

  /** Pauses `first` at a query, starts `second`, and lets `first` go on once `second` has ended or waits for a lock. */
  const overlap = async (
    first: () => Promise<unknown>,
    at: { before?: (call: Call) => boolean; after?: (call: Call) => boolean },
    second: () => Promise<unknown>,
  ) => {
    const reached = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let paused = false;
    const pause = async () => { paused = true; reached.resolve(); await resume.promise; };
    state.db = db.$extends({ query: { $allOperations: async ({ model, operation, args, query }) => {
      const call = { model, operation, sql: model ? "" : String((args as unknown as { sql?: string }).sql ?? "") };
      if (!paused && at.before?.(call)) await pause();
      const result = await query(args);
      if (!paused && at.after?.(call)) await pause();
      return result;
    } } });
    const firstResult = settle(first());
    try {
      await Promise.race([reached.promise, firstResult.then((result) => { throw new Error("The first call did not reach its pause", { cause: result.error }); })]);
      state.db = db;
      let ended = false;
      const secondResult = settle(second()).finally(() => { ended = true; });
      await vi.waitFor(async () => expect(ended || await countLockWaits(db, APP) > 0).toBe(true), { timeout: 5_000 });
      resume.resolve();
      return await Promise.all([firstResult, secondResult]);
    } finally {
      resume.resolve();
    }
  };
  const operation = (model: string, name: string) => (call: Call) => call.model === model && call.operation === name;
  const lockOf = (table: string) => ({ sql }: Call) => new RegExp(`FROM "${table}"[\\s\\S]*FOR UPDATE`).test(sql);
  const projectLock = lockOf("Project");

  const OK = { value: expect.anything() };
  const move = (uuid = ideaUuid, to = target) => () => moveIdea(w.companyUuid, uuid, to, w.person.actorUuid);
  const newTask = async (over: { assigneeType?: string; assigneeUuid?: string; ideaUuid?: string } = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: source, title: "Quick", createdByUuid: w.person.actorUuid, ...over,
  } })).uuid;
  const link = (taskUuid: string) => () => updateTask(taskUuid, { ideaUuid }, { actorType: "user", actorUuid: w.person.actorUuid });
  const projectOf = async (table: "idea" | "task" | "proposal", uuid: string) =>
    (await (db[table] as typeof db.task).findUnique({ where: { uuid }, select: { projectUuid: true } }))?.projectUuid;
  const input = () => ({ companyUuid: w.companyUuid, projectUuid: source, ideaUuid, title: "Quick", createdByUuid: w.person.actorUuid });

  describe.each([
    { how: "linked", write: "update", run: async () => link(await newTask()) },
    { how: "created with the link", write: "create", run: async () => () => createTask(input()) },
    { how: "created with the link in a batch", write: "create",
      run: async () => () => createTaskBatch([{ ...input(), acceptanceCriteriaItems: [{ description: "works" }] }]) },
  ])("a quick task is $how", ({ how, write, run }) => {
    it("before the move: it follows the idea, and its start fixes the branch choice", async () => {
      const results = await overlap(await run(), how === "linked" ? { after: operation("Task", write) } : { before: operation("Task", write) }, move());
      expect(results).toEqual([OK, OK]);
      const [task] = await db.task.findMany({ where: { companyUuid: w.companyUuid } });
      expect(task).toMatchObject({ ideaUuid, projectUuid: target });
      expect(await projectOf("idea", ideaUuid)).toBe(target);
      await updateTask(task.uuid, { status: "in_progress" }, { actorType: "user", actorUuid: w.person.actorUuid });
      expect(await getIdeaFeatureBranch(w.companyUuid, ideaUuid)).toMatchObject({ fixed: true });
    });

    it("after the move has read the tasks: the link is refused", async () => {
      const [moved, linked] = await overlap(move(), { after: operation("Task", "findMany") }, await run());
      expect(moved).toEqual(OK);
      expect(linked).toMatchObject({ error: { status: 400 } });
      expect(await projectOf("idea", ideaUuid)).toBe(target);
      expect(await db.task.count({ where: { ideaUuid } })).toBe(0);
    });
  });

  it("refuses the move when a task linked meanwhile has an assignee without access to the target", async () => {
    const taskUuid = await newTask({ assigneeType: "user", assigneeUuid: w.outsider.actorUuid });
    const [linked, moved] = await overlap(link(taskUuid), { after: operation("Task", "update") }, move());
    expect(linked).toEqual(OK);
    expect(moved).toMatchObject({ error: { status: 403, details: { blockedAssignees: [{ entities: [{ type: "task", uuid: taskUuid }] }] } } });
    expect([await projectOf("idea", ideaUuid), await projectOf("task", taskUuid)]).toEqual([source, source]);
  });

  describe("a project is deleted", () => {
    let taskUuid: string;
    let proposalUuid: string;
    beforeEach(async () => {
      taskUuid = await newTask({ ideaUuid });
      proposalUuid = await w.newProposal([ideaUuid]);
    });
    const remove = (uuid: string) => () => deleteProject(w.companyUuid, uuid, w.person);
    const places = async () => [await projectOf("idea", ideaUuid), await projectOf("task", taskUuid), await projectOf("proposal", proposalUuid)];

    it.each([
      ["locked its proposals", lockOf("Proposal")],
      ["written its ideas", operation("Idea", "updateMany")],
      ["written its tasks", operation("Task", "updateMany")],
    ])("the old one, after the move has %s", async (_step, after) => {
      expect(await overlap(move(), { after }, remove(source))).toEqual([OK, OK]);
      expect(await places()).toEqual([target, target, target]);
    });

    it.each([
      ["before", { after: projectLock }], ["after", { after: operation("Project", "delete") }],
    ])("the old one, with the move started %s its rows are deleted", async (_when, at) => {
      const [deleted, moved] = await overlap(remove(source), at, move());
      expect(deleted).toEqual(OK);
      expect(moved).toMatchObject({ error: { code: "CONFLICT", status: 409 } });
      expect(await places()).toEqual([undefined, undefined, undefined]);
    });

    it("the new one, after the move has written", async () => {
      expect(await overlap(move(), { after: operation("Idea", "updateMany") }, remove(target))).toEqual([OK, OK]);
      expect(await places()).toEqual([undefined, undefined, undefined]);
    });

    it("the new one, before the move", async () => {
      const [deleted, moved] = await overlap(remove(target), { after: projectLock }, move());
      expect(deleted).toEqual(OK);
      expect(moved).toMatchObject({ error: { code: "NOT_FOUND", status: 404 } });
      expect(await places()).toEqual([source, source, source]);
    });
  });

  it.each(["there", "back"])("moves two ideas in opposite directions, the one %s first", async (first) => {
    const other = await w.newIdea();
    await db.idea.update({ where: { uuid: other }, data: { projectUuid: target } });
    const [there, back] = [move(), move(other, source)];
    const results = first === "there"
      ? await overlap(there, { after: projectLock }, back)
      : await overlap(back, { after: projectLock }, there);
    expect(results).toEqual([OK, OK]);
    expect([await projectOf("idea", ideaUuid), await projectOf("idea", other)]).toEqual([target, source]);
  });
});
