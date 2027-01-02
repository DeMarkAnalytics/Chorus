// What the screens read about the sets of a proposal: the idea's page, the task panel and the menu that moves a task.
// Runs the real services and routes on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import { callRoute, createWorld, startDatabase, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), getAuthContext: async () => state.auth }));
// The background read after each recording would change the host fields that these tests set.
vi.mock("@/services/idea-branches/refresh", async (original) => ({ ...(await original<object>()), startRefresh: () => {} }));

import { GET as getIdeaSets } from "@/app/api/ideas/[uuid]/task-sets/route";
import { GET as getTaskSet, POST as moveRoute } from "@/app/api/tasks/[uuid]/task-set/route";
import { ApiError } from "@/lib/api-handler";
import { suggestBranchName } from "@/services/idea-branches/branch-name";
import { recordBranch } from "@/services/idea-branches/record.service";
import { allowSetToStart } from "@/services/task-set.service";
import { describeMoveRefusal, getTaskSetOfTask, listIdeaTaskSets } from "@/services/task-set-view.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const backends = [
  { name: "PGlite", start: startDatabase },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "task_set_view", "task-set-view") }] : []),
];

const WEB = "acme/web";
const PR = (number: number) => `https://github.com/${WEB}/pull/${number}`;
const HIDDEN = { hidden: true };
const ISO = /^\d{4}-\d\d-\d\dT/;

describe.each(backends)("the sets as the screens read them, on $name", { timeout: 30_000 }, ({ start }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let ideaUuid: string;
  let proposalUuid: string;
  let branch: string;
  let homer: AgentAuthContext;
  /** Three sets with one task each, in order. */
  let sets: string[];
  let tasks: string[];

  beforeAll(async () => {
    backend = start();
    ({ db } = await backend);
    state.db = db;
  }, 60_000);
  afterAll(async () => { await (await backend?.catch(() => undefined))?.stop(); }, 60_000);

  type TaskData = Partial<Parameters<PrismaClient["task"]["create"]>[0]["data"]>;
  const newTask = async (over: TaskData = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, proposalUuid, title: "Task", status: "assigned", createdByUuid: w.person.actorUuid,
    assigneeType: "agent", assigneeUuid: homer.actorUuid, assignedAt: new Date(), ...over,
  } as never })).uuid;
  const editTask = (uuid: string, data: TaskData) => db.task.update({ where: { uuid }, data: data as never });
  type Input = { repository?: string; branch?: string; pullRequestUrl?: string; status?: string };
  const record = (input: Input = {}, auth: AuthContext = w.person) => recordBranch(auth, { ideaUuid }, { repository: WEB, branch, ...input });
  const listed = async (auth: AuthContext = w.person) => (await listIdeaTaskSets(auth, ideaUuid)).sets;
  /** A second project that only the outsider can open, with the second task in it. */
  const moveSecondTaskElsewhere = async () => {
    const elsewhere = await w.newProject("elsewhere");
    await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: elsewhere, userUuid: w.outsider.actorUuid, role: "editor" } });
    await editTask(tasks[1], { projectUuid: elsewhere });
    return elsewhere;
  };

  beforeEach(async () => {
    w = await createWorld(db);
    homer = await w.newAgent("Homer", ["developer_agent"]);
    ideaUuid = await w.newIdea({ title: "CSV export" });
    await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: true } });
    branch = suggestBranchName(ideaUuid, "CSV export");
    proposalUuid = await w.newProposal([ideaUuid], { status: "approved" });
    sets = [];
    tasks = [];
    for (const [index, title] of ["Library", "App", "Docs"].entries()) {
      sets.push((await db.taskSet.create({ data: { companyUuid: w.companyUuid, proposalUuid, position: index + 1, title, reason: index ? "Needs the package" : null } })).uuid);
      tasks.push(await newTask({ title: `Build ${title}`, taskSetUuid: sets[index] }));
    }
    state.auth = w.person;
    vi.clearAllMocks();
  });

  describe("the sets of an idea", () => {
    it("lists every set in order with its title, reason, state, count of tasks and what it waits for", async () => {
      await newTask({ title: "Closed one", taskSetUuid: sets[0], status: "closed" });
      expect(await listIdeaTaskSets(w.person, ideaUuid)).toEqual({ proposalUuid, sets: [
        {
          uuid: sets[0], position: 1, title: "Library", reason: null, state: "can_start", taskCount: { finished: 1, total: 2 },
          waitingFor: { tasks: [], pullRequests: [] }, allowed: null, earlierFinished: false, isMerged: false,
        },
        {
          uuid: sets[1], position: 2, title: "App", reason: "Needs the package", state: "waiting", taskCount: { finished: 0, total: 1 },
          waitingFor: { tasks: [{ uuid: tasks[0], title: "Build Library", status: "assigned", setPosition: 1 }], pullRequests: [] },
          allowed: null, earlierFinished: false, isMerged: false,
        },
        {
          uuid: sets[2], position: 3, title: "Docs", reason: "Needs the package", state: "waiting", taskCount: { finished: 0, total: 1 },
          waitingFor: { tasks: [
            { uuid: tasks[0], title: "Build Library", status: "assigned", setPosition: 1 },
            { uuid: tasks[1], title: "Build App", status: "assigned", setPosition: 2 },
          ], pullRequests: [] },
          allowed: null, earlierFinished: false, isMerged: false,
        },
      ] });
    });

    it("shows a pull request that an agent reported with who reported it and when", async () => {
      await editTask(tasks[0], { status: "done" });
      const { uuid } = await record({ pullRequestUrl: PR(7), status: "open" }, homer);
      expect((await listed())[1].waitingFor).toEqual({ tasks: [], pullRequests: [{
        uuid, hostId: "github", repository: WEB, branch, setPosition: 1, pullRequest: { number: 7, url: PR(7) }, closed: false, label: null,
        status: expect.objectContaining({ status: "open", source: "report", at: expect.stringMatching(ISO), by: { type: "agent", uuid: homer.actorUuid, name: "Homer" } }),
      }] });
    });

    it("labels a pull request of one task as Branches and PRs does", async () => {
      const shown = async () => (await listed())[1].waitingFor.pullRequests.map((one) => ("branch" in one ? [one.branch, one.label] : one));
      await record({ pullRequestUrl: PR(7), status: "open" });
      expect(await shown()).toEqual([[branch, null]]);
      // Once the shared one is merged, a task's next pull request is its own.
      await record({ pullRequestUrl: PR(7), status: "merged" });
      await recordBranch(homer, { taskUuid: tasks[0] }, { repository: WEB, branch: "feat/own", pullRequestUrl: PR(8), status: "open" });
      expect(await shown()).toEqual([["feat/own", "waiting_for_review"]]);
    });

    it("tells a branch without a pull request and a pull request closed without merging apart", async () => {
      await editTask(tasks[0], { status: "done" });
      await record();
      expect((await listed())[1].waitingFor.pullRequests).toEqual([expect.objectContaining({ branch, pullRequest: null, closed: false, status: expect.objectContaining({ status: null }) })]);
      await record({ pullRequestUrl: PR(7), status: "closed" });
      expect((await listed())[1]).toMatchObject({ state: "waiting", waitingFor: { pullRequests: [{ pullRequest: { number: 7 }, closed: true, status: { status: "closed" } }] } });
    });

    it("says that a set can start because the earlier work is finished and merged, and marks the merged set", async () => {
      await editTask(tasks[0], { status: "done" });
      await record({ pullRequestUrl: PR(7), status: "merged" });
      expect(await listed()).toMatchObject([
        { state: "done", isMerged: true, earlierFinished: false, taskCount: { finished: 1, total: 1 } },
        { state: "can_start", isMerged: false, earlierFinished: true, waitingFor: { tasks: [], pullRequests: [] } },
        { state: "waiting", earlierFinished: false },
      ]);
    });

    it("shows who let a set start, when and why, without a list of what it waited for", async () => {
      await allowSetToStart(w.person, sets[1], "The merge was not recorded");
      const [, second, third] = await listed();
      expect(second).toMatchObject({ state: "can_start", earlierFinished: false, waitingFor: { tasks: [], pullRequests: [] } });
      expect(third).toMatchObject({ state: "waiting", allowed: null, waitingFor: { tasks: [{ title: "Build Library" }, { title: "Build App" }] } });
      expect(second.allowed).toEqual({ by: { uuid: w.person.actorUuid, name: expect.any(String) }, reason: "The merge was not recorded", at: expect.stringMatching(ISO) });
      // The account is gone: the reason stays, without a name.
      await db.user.deleteMany({ where: { uuid: w.person.actorUuid } });
      expect((await listed(w.outsider))[1].allowed).toMatchObject({ by: { uuid: w.person.actorUuid, name: null }, reason: "The merge was not recorded" });
    });

    it("hides a task and a record in a project that the viewer can't open", async () => {
      await record({ pullRequestUrl: PR(7), status: "open" });
      const elsewhere = await moveSecondTaskElsewhere();
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      expect((await listed())[2].waitingFor).toMatchObject({ tasks: [{ title: "Build Library" }, { title: "Build App" }], pullRequests: [{ repository: WEB }] });
      await db.projectMember.deleteMany({ where: { projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid } });
      // The task panel of the second task, for a person who can open only that task's project.
      const forOutsider = await getTaskSetOfTask(w.outsider, tasks[1]);
      expect(forOutsider).toMatchObject({ idea: null, waits: true, set: { position: 2, waitingFor: { tasks: [HIDDEN], pullRequests: [HIDDEN] } } });
      expect(elsewhere).not.toBe(w.projectUuid);
    });

    it("gives no sets to a viewer who can't open the project of the proposal", async () => {
      // A proposal can be in another project than the idea it is for.
      const elsewhere = await w.newProject("elsewhere");
      await db.proposal.update({ where: { uuid: proposalUuid }, data: { projectUuid: elsewhere } });
      await db.task.updateMany({ where: { proposalUuid }, data: { projectUuid: elsewhere } });
      // The outsider can open the idea's project only.
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      expect(await listIdeaTaskSets(w.outsider, ideaUuid)).toEqual({ proposalUuid: null, sets: [] });
      // With access to the proposal's project too, the sets are there, as for the person who can open every project.
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: elsewhere, userUuid: w.outsider.actorUuid, role: "viewer" } });
      expect((await listIdeaTaskSets(w.outsider, ideaUuid)).sets.map(({ title }) => title)).toEqual(["Library", "App", "Docs"]);
      expect((await listIdeaTaskSets(w.person, ideaUuid)).sets).toHaveLength(3);
    });

    it("gives nothing for an idea without sets, and for an idea that is not the first of its proposal", async () => {
      const plain = await w.newIdea({ title: "Plain" });
      await w.newProposal([plain], { status: "approved" });
      expect(await listIdeaTaskSets(w.person, plain)).toEqual({ proposalUuid: null, sets: [] });
      const second = await w.newIdea({ title: "Second input" });
      await db.proposal.update({ where: { uuid: proposalUuid }, data: { inputUuids: [ideaUuid, second] } });
      expect(await listIdeaTaskSets(w.person, second)).toEqual({ proposalUuid: null, sets: [] });
      expect((await listIdeaTaskSets(w.person, ideaUuid)).sets).toHaveLength(3);
    });

    it("leaves out the sets that were removed", async () => {
      await db.taskSet.updateMany({ where: { proposalUuid }, data: { status: "removed" } });
      expect(await listIdeaTaskSets(w.person, ideaUuid)).toEqual({ proposalUuid: null, sets: [] });
    });
  });

  describe("the set of a task", () => {
    it("gives the set, what it waits for, every set for the menu and the idea to open", async () => {
      expect(await getTaskSetOfTask(w.person, tasks[1])).toEqual({
        idea: { uuid: ideaUuid, projectUuid: w.projectUuid }, hasStarted: false, waits: true,
        set: expect.objectContaining({ uuid: sets[1], position: 2, state: "waiting", waitingFor: { tasks: [expect.objectContaining({ title: "Build Library" })], pullRequests: [] } }),
        sets: [
          { uuid: sets[0], position: 1, title: "Library", isMerged: false },
          { uuid: sets[1], position: 2, title: "App", isMerged: false },
          { uuid: sets[2], position: 3, title: "Docs", isMerged: false },
        ],
      });
      expect(await getTaskSetOfTask(w.person, tasks[0])).toMatchObject({ waits: false, hasStarted: false, set: { position: 1, state: "can_start" } });
    });

    it("does not wait once it has started, also while its set still waits", async () => {
      await editTask(tasks[1], { status: "in_progress" });
      expect(await getTaskSetOfTask(w.person, tasks[1])).toMatchObject({ hasStarted: true, waits: false, set: { waitingFor: { tasks: [{ title: "Build Library" }] } } });
    });

    it("links to the idea in the idea's own project, and only for a viewer who can open it", async () => {
      // The proposal and its tasks are in another project than the idea.
      const elsewhere = await w.newProject("elsewhere");
      await db.proposal.update({ where: { uuid: proposalUuid }, data: { projectUuid: elsewhere } });
      await db.task.updateMany({ where: { proposalUuid }, data: { projectUuid: elsewhere } });
      expect(await getTaskSetOfTask(w.person, tasks[1])).toMatchObject({ idea: { uuid: ideaUuid, projectUuid: w.projectUuid } });
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: elsewhere, userUuid: w.outsider.actorUuid, role: "viewer" } });
      expect(await getTaskSetOfTask(w.outsider, tasks[1])).toMatchObject({ idea: null, set: { title: "App" } });
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      expect(await getTaskSetOfTask(w.outsider, tasks[1])).toMatchObject({ idea: { uuid: ideaUuid, projectUuid: w.projectUuid } });
      // The idea's page gives no sets to a viewer who can't open the proposal's project, so there is no link to it either.
      await db.projectMember.deleteMany({ where: { projectUuid: elsewhere, userUuid: w.outsider.actorUuid } });
      await db.task.update({ where: { uuid: tasks[1] }, data: { projectUuid: w.projectUuid } });
      expect(await getTaskSetOfTask(w.outsider, tasks[1])).toMatchObject({ idea: null, set: { title: "App" } });
    });

    it("gives nothing for a task without a set, a task whose set was removed, and a task of another company", async () => {
      const quick = await newTask({ title: "Quick", proposalUuid: null });
      expect(await getTaskSetOfTask(w.person, quick)).toBeNull();
      await db.taskSet.update({ where: { uuid: sets[2] }, data: { status: "removed" } });
      expect(await getTaskSetOfTask(w.person, tasks[2])).toBeNull();
      expect(await getTaskSetOfTask({ ...w.person, companyUuid: "00000000-0000-4000-8000-000000000001" }, tasks[1])).toBeNull();
    });
  });

  describe("a refused move", () => {
    const order = (dependencies: { taskUuid: string; dependsOnUuid: string }[]) => new ApiError("TASK_SET_ORDER", "No", 409, { dependencies });

    it("names the task on the other side of each dependency that the move would break, with its set", async () => {
      await db.taskDependency.create({ data: { taskUuid: tasks[1], dependsOnUuid: tasks[0] } });
      await db.taskDependency.create({ data: { taskUuid: tasks[2], dependsOnUuid: tasks[1] } });
      expect(await callRoute(moveRoute, { uuid: tasks[0] }, { taskSetUuid: sets[2] })).toEqual({ status: 409, body: { success: false, error: {
        code: "TASK_SET_ORDER", message: expect.stringContaining("later set"),
        details: { dependencies: [{ taskUuid: tasks[1], dependsOnUuid: tasks[0] }], breaks: [{ kind: "dependent", title: "Build App", position: 2 }] },
      } } });
      expect(await callRoute(moveRoute, { uuid: tasks[2] }, { taskSetUuid: sets[0] })).toMatchObject({ status: 409, body: { error: {
        code: "TASK_SET_ORDER", details: { breaks: [{ kind: "dependency", title: "Build App", position: 2 }] },
      } } });
      expect((await db.task.findUniqueOrThrow({ where: { uuid: tasks[0] } })).taskSetUuid).toBe(sets[0]);
    });

    it("keeps titles out of a logged error, and still returns them to the caller", async () => {
      await db.taskDependency.create({ data: { taskUuid: tasks[1], dependsOnUuid: tasks[0] } });
      const described = await describeMoveRefusal(w.person, tasks[0], order([{ taskUuid: tasks[1], dependsOnUuid: tasks[0] }])) as ApiError;
      expect(described.details).toMatchObject({ breaks: [{ title: "Build App" }] });
      expect(`${described.message}${JSON.stringify(described)}${Object.values(described).join()}`).not.toMatch(/Build App/);
    });

    it("keeps the title of a task that the viewer can't open, and of a task that is gone, to itself", async () => {
      // The outsider can open only the project of the second task, which depends on the first.
      await moveSecondTaskElsewhere();
      const pairs = [{ taskUuid: tasks[1], dependsOnUuid: tasks[0] }, { taskUuid: "00000000-0000-4000-8000-000000000002", dependsOnUuid: tasks[1] }];
      expect(await describeMoveRefusal(w.outsider, tasks[1], order(pairs))).toMatchObject({ code: "TASK_SET_ORDER", status: 409, details: { dependencies: pairs, breaks: [
        { kind: "dependency", title: null, position: 1 }, { kind: "dependent", title: null, position: null },
      ] } });
      expect(await describeMoveRefusal(w.person, tasks[1], order(pairs))).toMatchObject({ details: { breaks: [{ title: "Build Library", position: 1 }, { title: null }] } });
    });

    it("leaves every other error, and an order error without details, as it is", async () => {
      const started = new ApiError("TASK_STARTED", "Started", 409);
      expect(await describeMoveRefusal(w.person, tasks[0], started)).toBe(started);
      const plain = new Error("Plain");
      expect(await describeMoveRefusal(w.person, tasks[0], plain)).toBe(plain);
      expect(await describeMoveRefusal(w.person, tasks[0], new ApiError("TASK_SET_ORDER", "No", 409))).toMatchObject({ details: { dependencies: [], breaks: [] } });
    });
  });

  describe("the routes", () => {
    it("GET /api/ideas/:uuid/task-sets answers a person who can open the idea, and an agent with idea:read", async () => {
      expect(await callRoute(getIdeaSets, { uuid: ideaUuid }, undefined, "GET")).toMatchObject({ status: 200, body: { success: true, data: { proposalUuid, sets: [{ position: 1 }, { position: 2 }, { position: 3 }] } } });
      state.auth = homer;
      expect(await callRoute(getIdeaSets, { uuid: ideaUuid }, undefined, "GET")).toMatchObject({ status: 200, body: { data: { sets: [{ title: "Library" }, { title: "App" }, { title: "Docs" }] } } });
    });

    it("GET /api/tasks/:uuid/task-set answers the set, and null for a task without one", async () => {
      expect(await callRoute(getTaskSet, { uuid: tasks[1] }, undefined, "GET")).toMatchObject({ status: 200, body: { success: true, data: { taskSet: { waits: true, set: { position: 2 } } } } });
      const quick = await newTask({ title: "Quick", proposalUuid: null });
      expect(await callRoute(getTaskSet, { uuid: quick }, undefined, "GET")).toEqual({ status: 200, body: { success: true, data: { taskSet: null } } });
    });

    it("refuses a caller who is not signed in, who can't open the project, or whose agent lacks the permission", async () => {
      const calls: [unknown, string, string, unknown?][] = [
        [getIdeaSets, ideaUuid, "GET"], [getTaskSet, tasks[1], "GET"], [moveRoute, tasks[1], "POST", { taskSetUuid: sets[2] }],
      ];
      for (const [handler, uuid, method, body] of calls) {
        state.auth = null;
        expect((await callRoute(handler, { uuid }, body, method)).status).toBe(401);
        state.auth = w.outsider;
        expect((await callRoute(handler, { uuid }, body, method)).status).toBe(404);
        state.auth = await w.newAgent(`None ${method} ${uuid.slice(0, 4)}`, [], []);
        expect((await callRoute(handler, { uuid }, body, method)).status).toBe(403);
      }
      expect((await db.task.findUniqueOrThrow({ where: { uuid: tasks[1] } })).taskSetUuid).toBe(sets[1]);
    });

    it("POST /api/tasks/:uuid/task-set moves a task for a person who can edit the project", async () => {
      // A set needs a task, so the second set gets another one first.
      await newTask({ title: "Stays", taskSetUuid: sets[1] });
      expect(await callRoute(moveRoute, { uuid: tasks[1] }, { taskSetUuid: sets[2] })).toMatchObject({ status: 200, body: { success: true, data: { moved: true, to: { position: 3 } } } });
      expect((await db.task.findUniqueOrThrow({ where: { uuid: tasks[1] } })).taskSetUuid).toBe(sets[2]);
    });

    it("POST refuses a move without a set, by a viewer, by an agent the idea is not assigned to, and of a task that has started", async () => {
      for (const body of [{}, { taskSetUuid: "" }, { taskSetUuid: 7 }]) {
        expect(await callRoute(moveRoute, { uuid: tasks[1] }, body)).toMatchObject({ status: 422, body: { success: false, error: { code: "VALIDATION_ERROR" } } });
      }
      state.auth = homer;
      expect(await callRoute(moveRoute, { uuid: tasks[1] }, { taskSetUuid: sets[2] })).toMatchObject({ status: 403, body: { error: { code: "FORBIDDEN" } } });
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      state.auth = w.outsider;
      expect((await callRoute(moveRoute, { uuid: tasks[1] }, { taskSetUuid: sets[2] })).status).toBe(403);
      state.auth = w.person;
      await editTask(tasks[1], { status: "in_progress" });
      expect(await callRoute(moveRoute, { uuid: tasks[1] }, { taskSetUuid: sets[2] })).toMatchObject({ status: 409, body: { error: { code: "TASK_STARTED" } } });
      expect((await db.task.findUniqueOrThrow({ where: { uuid: tasks[1] } })).taskSetUuid).toBe(sets[1]);
    });
  });
});
