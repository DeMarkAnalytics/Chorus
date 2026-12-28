// moveIdea against calls that change its tasks, delete the idea or a project, move another idea back, or reorder projects.
// Needs several real connections, which the in-memory database cannot give.
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

import { eventBus } from "@/lib/event-bus";
import { deleteAgent } from "@/services/agent.service";
import { getIdeaFeatureBranch } from "@/services/idea-feature-branch.service";
import { deleteIdea, moveIdea } from "@/services/idea.service";
import { deleteProjectGroup, getProjectGroupMovePreview, moveProjectPosition, moveProjectToGroup } from "@/services/project-group.service";
import { deleteProject } from "@/services/project.service";
import { deleteProposal, revokeProposal } from "@/services/proposal.service";
import { claimTask, createTask, createTaskBatch, deleteTask, updateTask } from "@/services/task.service";
import {
  createWorld, isOperation, lockOf, overlapCalls, startPostgresDatabase, type PausePoint, type QueryCall, type World,
} from "../design-plugins/__tests__/design-database-kit";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `idea-move-race-${process.pid}`;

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
  beforeEach(async () => {
    state.db = db;
    w = await createWorld(db);
    source = w.projectUuid;
    target = await w.newProject("target");
    ideaUuid = await w.newIdea();
  });

  const overlap = (first: () => Promise<unknown>, at: PausePoint, second: () => Promise<unknown>) =>
    overlapCalls(db, APP, (client) => { state.db = client; }, first, at, second);
  const projectLock = lockOf("Project");

  const OK = { value: expect.anything() };
  const move = (uuid = ideaUuid, to = target) => () => moveIdea(w.companyUuid, uuid, to, w.person.actorUuid);
  const newTask = async (over: { assigneeType?: string; assigneeUuid?: string; ideaUuid?: string } = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: source, title: "Quick", createdByUuid: w.person.actorUuid, ...over,
  } })).uuid;
  const link = (taskUuid: string) => () => updateTask(taskUuid, { ideaUuid }, {
    actorType: "user", actorUuid: w.person.actorUuid, auth: w.person,
  });
  const projectOf = async (table: "idea" | "task" | "proposal", uuid: string) =>
    (await (db[table] as typeof db.task).findUnique({ where: { uuid }, select: { projectUuid: true } }))?.projectUuid;
  const input = () => ({
    companyUuid: w.companyUuid, projectUuid: source, ideaUuid, title: "Quick",
    createdByUuid: w.person.actorUuid, viewer: w.person,
  });

  describe.each([
    { how: "linked", at: { after: isOperation("Task", "update") }, run: async () => link(await newTask()) },
    { how: "created with the link", at: { before: isOperation("Task", "create") }, run: async () => () => createTask(input()) },
    { how: "created with the link in a batch", at: { before: isOperation("Task", "create") },
      run: async () => () => createTaskBatch([{ ...input(), acceptanceCriteriaItems: [{ description: "works" }] }]) },
  ])("a quick task is $how", ({ at, run }) => {
    it("before the move: it follows the idea, and its start fixes the branch choice", async () => {
      const results = await overlap(await run(), at, move());
      expect(results).toEqual([OK, OK]);
      const [task] = await db.task.findMany({ where: { companyUuid: w.companyUuid } });
      expect(task).toMatchObject({ ideaUuid, projectUuid: target });
      expect(await projectOf("idea", ideaUuid)).toBe(target);
      await updateTask(task.uuid, { status: "in_progress" }, { actorType: "user", actorUuid: w.person.actorUuid });
      expect(await getIdeaFeatureBranch(w.companyUuid, ideaUuid)).toMatchObject({ fixed: true });
    });

    it("after the move has read the tasks: the link is refused", async () => {
      const [moved, linked] = await overlap(move(), { after: isOperation("Task", "findMany") }, await run());
      expect(moved).toEqual(OK);
      expect(linked).toMatchObject({ error: { status: 400 } });
      expect(await projectOf("idea", ideaUuid)).toBe(target);
      expect(await db.task.count({ where: { ideaUuid } })).toBe(0);
    });
  });

  it("refuses the move when a task linked meanwhile has an assignee without access to the target", async () => {
    const taskUuid = await newTask({ assigneeType: "user", assigneeUuid: w.outsider.actorUuid });
    const [linked, moved] = await overlap(link(taskUuid), { after: isOperation("Task", "update") }, move());
    expect(linked).toEqual(OK);
    expect(moved).toMatchObject({ error: { status: 403, details: { blockedAssignees: [{ entities: [{ type: "task", uuid: taskUuid }] }] } } });
    expect([await projectOf("idea", ideaUuid), await projectOf("task", taskUuid)]).toEqual([source, source]);
  });

  it.each(["the claim", "the move"])("a claim of a task by someone without access to the target, %s first", async (first) => {
    await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: source, userUuid: w.outsider.actorUuid, role: "editor" } });
    const taskUuid = await newTask({ ideaUuid });
    const claim = () => claimTask({ companyUuid: w.companyUuid, taskUuid, assigneeType: "user", assigneeUuid: w.outsider.actorUuid });
    const [one, two] = first === "the claim"
      ? await overlap(claim, { after: isOperation("Task", "update") }, move())
      : await overlap(move(), { after: isOperation("Task", "findMany") }, claim);
    expect(one).toEqual(OK);
    expect(two).toMatchObject({ error: { status: 403 } });
    const { projectUuid, assigneeUuid } = await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    expect([projectUuid, assigneeUuid]).toEqual(first === "the claim" ? [source, w.outsider.actorUuid] : [target, null]);
  });

  // The access check of the event needs the project that the task is in now.
  it.each(["task", "proposal with its design task"])("refreshes a waiting task left behind when the moved %s is deleted", async (what) => {
    const { uuid: proposalUuid } = await db.proposal.create({ data: {
      companyUuid: w.companyUuid, projectUuid: source, title: "Draft", status: "draft", inputType: "idea", inputUuids: [ideaUuid],
      createdByUuid: w.person.actorUuid,
    } });
    const dependency = await newTask();
    await db.task.update({ where: { uuid: dependency }, data: { proposalUuid, isDesign: true } });
    const waiting = await newTask();
    await db.taskDependency.create({ data: { taskUuid: waiting, dependsOnUuid: dependency } });
    const emitted = vi.spyOn(eventBus, "emitDependencyChanged");
    onTestFinished(() => emitted.mockRestore());
    const remove = () => what === "task" ? deleteTask(dependency) : deleteProposal(proposalUuid, w.companyUuid).then(() => true);
    expect(await overlap(move(), { after: isOperation("Task", "findMany") }, remove)).toEqual([OK, OK]);
    expect(emitted.mock.calls).toEqual([[{
      companyUuid: w.companyUuid, projectUuid: target, waitingTasks: [{ uuid: waiting, projectUuid: source }],
    }]]);
  });

  it("refuses the move when the idea is deleted first, and unlinks its task", async () => {
    const taskUuid = await newTask({ ideaUuid });
    const [deleted, moved] = await overlap(() => deleteIdea(ideaUuid), { after: lockOf("Idea") }, move());
    expect(deleted).toEqual(OK);
    expect(moved).toMatchObject({ error: { code: "CONFLICT", status: 409 } });
    expect(await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } })).toMatchObject({ ideaUuid: null, projectUuid: source });
  });

  it.each(["move of their idea", "delete of their idea", "delete of their project", "delete of their group"])("releases the tasks of a deleted agent during a %s", async (what) => {
    const agent = await w.newAgent("Builder", ["developer_agent"]);
    const tasks: string[] = [];
    for (let i = 0; i < 2; i++) tasks.push(await newTask({ ideaUuid, assigneeType: "agent", assigneeUuid: agent.actorUuid }));
    // The task with the higher uuid comes first in the table, so an unsorted read or write would take it first.
    const [low, high] = ["00000000", "ffffffff"].map((start, i) => start + tasks[1 - i].slice(8));
    await db.task.update({ where: { uuid: tasks[0] }, data: { uuid: high, status: "assigned" } });
    await db.task.update({ where: { uuid: tasks[1] }, data: { uuid: low, status: "assigned" } });
    const { uuid: groupUuid } = await db.projectGroup.create({ data: { companyUuid: w.companyUuid, name: "group" } });
    if (what.endsWith("group")) await db.project.update({ where: { uuid: source }, data: { groupUuid } });
    const second: Record<string, () => Promise<unknown>> = {
      "move of their idea": move(),
      "delete of their idea": () => deleteIdea(ideaUuid),
      "delete of their project": () => deleteProject(w.companyUuid, source, w.person),
      "delete of their group": () => deleteProjectGroup(w.companyUuid, groupUuid, true, w.person),
    };
    const results = await overlap(() => deleteAgent(w.person, agent.actorUuid), { after: isOperation("Task", "update") }, second[what]);
    expect(results).toEqual([OK, OK]);
    const left = await db.task.findMany({ where: { companyUuid: w.companyUuid }, select: { projectUuid: true, ideaUuid: true, assigneeUuid: true } });
    const kept = { "move of their idea": { projectUuid: target, ideaUuid }, "delete of their idea": { projectUuid: source, ideaUuid: null } }[what];
    expect(left).toEqual(kept ? [1, 2].map(() => ({ ...kept, assigneeUuid: null })) : []);
  });

  it("deletes an idea while its project is deleted, with a child left in another project", async () => {
    const [child, parent] = [await w.newIdea({ projectUuid: target }), ideaUuid].sort();
    await db.idea.update({ where: { uuid: child }, data: { projectUuid: target, parentUuid: parent } });
    await db.idea.update({ where: { uuid: parent }, data: { projectUuid: source } });
    // The delete of the project holds its ideas here, and has yet to detach the child, which has the lower uuid.
    const [deleted, refused] = await overlap(() => deleteProject(w.companyUuid, source, w.person), { before: isOperation("Idea", "updateMany") }, () => deleteIdea(parent));
    expect(deleted).toEqual(OK);
    expect(refused).toMatchObject({ error: { code: "P2025" } });
    expect(await db.idea.findMany({ where: { companyUuid: w.companyUuid } })).toMatchObject([{ uuid: child, parentUuid: null }]);
  });

  it("deletes the old project while a proposal in it is revoked", async () => {
    const proposalUuid = await w.newProposal([ideaUuid], { status: "approved" });
    await db.task.create({ data: { companyUuid: w.companyUuid, projectUuid: source, proposalUuid, title: "Build", createdByUuid: w.person.actorUuid } });
    const revoke = () => revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid, "Again", w.person);
    const results = await overlap(revoke, { after: isOperation("Proposal", "update") }, () => deleteProject(w.companyUuid, source, w.person));
    expect(results).toEqual([OK, OK]);
    expect(await db.task.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
  });

  it("leaves no link to an idea that is deleted while the task is created", async () => {
    // Its branch choice is fixed already, so only the link needs the idea lock.
    await db.idea.update({ where: { uuid: ideaUuid }, data: { featureBranchAtStart: false } });
    const [created] = await overlap(() => createTask(input()), { before: isOperation("Task", "create") }, () => deleteIdea(ideaUuid));
    expect(created).toEqual(OK);
    expect(await db.task.findMany({ where: { companyUuid: w.companyUuid } })).toMatchObject([{ ideaUuid: null }]);
  });

  it("refuses a task for the project that its idea is just moving into", async () => {
    const create = () => createTask({ ...input(), projectUuid: target });
    // The idea is still in the old project here. Unlocked, it could arrive for the check and leave again before the save.
    const [created, moved] = await overlap(create, { after: lockOf("Idea") }, move());
    expect(created).toMatchObject({ error: { status: 400 } });
    expect(moved).toEqual(OK);
    expect(await db.task.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
  });

  it.each(["the task", "the delete"])("creates a linked task while its project is deleted, %s first", async (first) => {
    const create = () => createTask(input());
    const remove = () => deleteProject(w.companyUuid, source, w.person);
    const [one, two] = first === "the task"
      ? await overlap(create, { before: isOperation("Task", "create") }, remove)
      : await overlap(remove, { after: lockOf("Idea") }, create);
    expect(one).toEqual(OK);
    expect(two).toMatchObject(first === "the task" ? OK : { error: { code: "NOT_FOUND", status: 404 } });
    expect(await db.task.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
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
      ["written its ideas", isOperation("Idea", "updateMany")],
      ["written its tasks", isOperation("Task", "updateMany")],
    ])("the old one, after the move has %s", async (_step, after) => {
      expect(await overlap(move(), { after }, remove(source))).toEqual([OK, OK]);
      expect(await places()).toEqual([target, target, target]);
    });

    it.each([
      ["before", { after: projectLock }], ["after", { after: isOperation("Project", "delete") }],
    ])("the old one, with the move started %s its rows are deleted", async (_when, at) => {
      const [deleted, moved] = await overlap(remove(source), at, move());
      expect(deleted).toEqual(OK);
      expect(moved).toMatchObject({ error: { code: "CONFLICT", status: 409 } });
      expect(await places()).toEqual([undefined, undefined, undefined]);
    });

    it("the new one, after the move has written", async () => {
      expect(await overlap(move(), { after: isOperation("Idea", "updateMany") }, remove(target))).toEqual([OK, OK]);
      expect(await places()).toEqual([undefined, undefined, undefined]);
    });

    it.each(["new", "old"] as const)("the %s one, between the end of the move and its answer", async (which) => {
      const gone = which === "new" ? target : source;
      // The move has ended once its transaction is committed. The project is gone before the move does anything else.
      let ended = false;
      state.db = new Proxy(db, { get(client, key) {
        const value = Reflect.get(client, key) as unknown;
        if (key !== "$transaction" || ended) return typeof value === "function" ? value.bind(client) : value;
        return async (...args: Parameters<PrismaClient["$transaction"]>) => {
          const result = await client.$transaction(...args);
          ended = true;
          state.db = db;
          expect(await remove(gone)()).toBe(true);
          return result;
        };
      } });
      expect(await move()()).toMatchObject({
        uuid: ideaUuid, project: { uuid: target, name: "target" },
        moved: { ideas: 1, proposals: 1, documents: 0, tasks: 1, activities: 0 },
      });
      expect(ended).toBe(true);
      expect(await places()).toEqual(which === "new" ? [undefined, undefined, undefined] : [target, target, target]);
      // The record of the move is in the new project and goes with it: no row names a project that no longer exists.
      const records = await db.activity.findMany({ where: { companyUuid: w.companyUuid }, select: { projectUuid: true, action: true } });
      expect(records).toEqual(which === "new" ? [] : [{ projectUuid: target, action: "moved" }]);
    });

    it("the new one, before the move", async () => {
      const [deleted, moved] = await overlap(remove(target), { after: projectLock }, move());
      expect(deleted).toEqual(OK);
      expect(moved).toMatchObject({ error: { code: "NOT_FOUND", status: 404 } });
      expect(await places()).toEqual([source, source, source]);
    });
  });

  it.each(["there", "back"])("moves two ideas in opposite directions, the one %s first", async (first) => {
    const other = await w.newIdea({ projectUuid: target });
    const moves = [move(), move(other, source)];
    if (first === "back") moves.reverse();
    expect(await overlap(moves[0], { after: projectLock }, moves[1])).toEqual([OK, OK]);
    expect([await projectOf("idea", ideaUuid), await projectOf("idea", other)]).toEqual([target, source]);
  });

  // A renumber writes the project with the higher uuid first here, which is the opposite of the lock order.
  it.each([
    { how: "reordered in their group", sortOrders: [0, 1], writes: 1 },
    { how: "joined by another project in their group", sortOrders: [1, 0], writes: 3 },
  ])("while its two projects are $how", async ({ how, sortOrders, writes }) => {
    const { uuid: groupUuid } = await db.projectGroup.create({ data: { companyUuid: w.companyUuid, name: "group" } });
    const projects = [source, target].sort();
    for (const [index, uuid] of projects.entries()) await db.project.update({ where: { uuid }, data: { groupUuid, sortOrder: sortOrders[index] } });
    const joining = await w.newProject("joining");
    const { confirmationToken } = await getProjectGroupMovePreview(w.person, joining, groupUuid);
    const renumber = how.startsWith("reordered")
      ? () => moveProjectPosition(w.person, projects[1], null)
      : () => moveProjectToGroup(w.companyUuid, joining, groupUuid, w.person, confirmationToken, null);
    let written = 0;
    const higherWritten = (call: QueryCall) => isOperation("Project", "update")(call) && ++written === writes;
    expect(await overlap(renumber, { after: higherWritten }, move())).toEqual([OK, OK]);
    expect(await projectOf("idea", ideaUuid)).toBe(target);
  });
});
