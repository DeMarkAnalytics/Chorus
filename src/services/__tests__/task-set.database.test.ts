// Sets of tasks after approval: which set waits, what a refused start says, letting a set start, and the branch of each set.
// Runs the real services on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { createTranslator } from "next-intl";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
import en from "../../../messages/en.json";
import {
  adminAgent, callRoute, createWorld, isOperation, mcpTools, overlapCalls, startDatabase, startPostgresDatabase, type World,
} from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), getAuthContext: async () => state.auth }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
// The background read after each recording would change the host fields that these tests set.
vi.mock("@/services/idea-branches/refresh", async (original) => ({ ...(await original<object>()), startRefresh: () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getTranslations: async (namespace: "tasks") => createTranslator({ locale: "en", messages: en, namespace }) }));

import { PATCH as patchTask } from "@/app/api/tasks/[uuid]/route";
import { DELETE as deleteRecord, PATCH as patchRecord } from "@/app/api/ideas/[uuid]/branches/[branchUuid]/route";
import { POST as allowRoute } from "@/app/api/task-sets/[uuid]/allow/route";
import { forceMoveTaskToColumnAction, moveTaskToColumnAction } from "@/app/(dashboard)/projects/[uuid]/tasks/actions";
import { updateTaskStatusAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { allowSetToStartAction } from "@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/actions";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPublicTools } from "@/mcp/tools/public";
import { suggestBranchName } from "@/services/idea-branches/branch-name";
import { recordBranch } from "@/services/idea-branches/record.service";
import { getPendingActions } from "@/services/pending-actions.service";
import { getTaskDelivery, wakeDeliveries, wakeDelivery } from "@/services/task-delivery.service";
import { handoffTask, releaseInProgressTask } from "@/services/task-handoff.service";
import { allowSetToStart, evaluateSets, findWaitingSet } from "@/services/task-set.service";
import { forceUpdateTask, getUnblockedTasks, updateTask } from "@/services/task.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = "task-set";
const backends = [
  { name: "PGlite", start: startDatabase, concurrent: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "task_set", APP), concurrent: true }] : []),
];

const WEB = "acme/web";
const API = "acme/api";
const PR = (number: number, repo = WEB) => `https://github.com/${repo}/pull/${number}`;
const REASON = "The merge was not recorded";
const MISSING = "00000000-0000-4000-8000-000000000000";

describe.each(backends)("sets of tasks on $name", { timeout: 30_000 }, ({ start, concurrent }) => {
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
  const statusOf = async (uuid: string) => (await db.task.findUniqueOrThrow({ where: { uuid } })).status;
  const actor = (auth: AuthContext) => ({ actorType: auth.type, actorUuid: auth.actorUuid, auth });
  const startTask = async (uuid = tasks[1], auth: AuthContext = w.person, status = "in_progress") => updateTask(uuid, { status }, actor(auth), await statusOf(uuid));
  type Input = { repository?: string; branch?: string; pullRequestUrl?: string; status?: string };
  const record = (input: Input = {}, target: { taskUuid?: string; ideaUuid?: string } = { ideaUuid }, auth: AuthContext = w.person) =>
    recordBranch(auth, target, { repository: WEB, branch, ...input });
  /** What the second set waits for, by title and by pull request number. */
  const awaited = async (position = 2) => {
    const { waitingFor } = (await evaluateSets(state.db as never, proposalUuid))[position - 1];
    return { tasks: waitingFor.tasks.map(({ title }) => title), records: waitingFor.pullRequests.map(({ repository, number, status }) => [repository, number, status]) };
  };
  const states = async () => (await evaluateSets(state.db as never, proposalUuid)).map(({ state }) => state);
  const NOTHING = { tasks: [], records: [] };
  /** The model of every query that `run` sends, in order. */
  const modelsOf = async (run: (client: PrismaClient) => Promise<unknown>) => {
    const models: string[] = [];
    await run(db.$extends({ query: { $allOperations: ({ model, args, query }) => { models.push(model ?? "raw"); return query(args); } } }) as never);
    return models;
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
  const finishFirst = () => editTask(tasks[0], { status: "done" });

  describe("what a set waits for", () => {
    it("every task of every earlier set that isn't done or closed; the first set never waits", async () => {
      expect(await awaited(1)).toEqual(NOTHING);
      expect(await awaited(2)).toEqual({ tasks: ["Build Library"], records: [] });
      expect(await awaited(3)).toEqual({ tasks: ["Build Library", "Build App"], records: [] });
      expect(await states()).toEqual(["can_start", "waiting", "waiting"]);
      const other = await newTask({ title: "Second", taskSetUuid: sets[0], status: "to_verify" });
      await finishFirst();
      expect(await awaited()).toEqual({ tasks: ["Second"], records: [] });
      await editTask(other, { status: "closed" });
      expect(await awaited()).toEqual(NOTHING);
      expect(await awaited(3)).toEqual({ tasks: ["Build App"], records: [] });
      expect(await states()).toEqual(["done", "can_start", "waiting"]);
    });

    it("without any record it waits only for the tasks", async () => {
      await finishFirst();
      await db.ideaRepository.create({ data: {
        companyUuid: w.companyUuid, ideaUuid, hostId: "github", repo: API, repoKey: API, url: `https://github.com/${API}`, addedByType: "user", addedByUuid: w.person.actorUuid,
      } });
      expect(await awaited()).toEqual(NOTHING);
      await startTask();
    });

    it("the pull requests of every repository", async () => {
      await finishFirst();
      await record({ pullRequestUrl: PR(1), status: "merged" });
      await record({ repository: API, pullRequestUrl: PR(7, API), status: "approved" });
      await record({ repository: "acme/docs", pullRequestUrl: PR(3, "acme/docs"), status: "draft" });
      expect((await awaited()).records).toEqual([[API, 7, "approved"], ["acme/docs", 3, "draft"]]);
      await record({ repository: API, status: "merged" });
      expect((await awaited()).records).toEqual([["acme/docs", 3, "draft"]]);
      expect(await states()).toEqual(["in_progress", "waiting", "waiting"]);
      await record({ repository: "acme/docs", status: "merged" });
      expect(await states()).toEqual(["done", "can_start", "waiting"]);
    });

    it("a branch without a pull request, until its pull request is merged", async () => {
      await finishFirst();
      await record();
      expect((await awaited()).records).toEqual([[WEB, null, null]]);
      await record({ pullRequestUrl: PR(1), status: "open" });
      expect((await awaited()).records).toEqual([[WEB, 1, "open"]]);
      await record({ status: "merged" });
      expect(await awaited()).toEqual(NOTHING);
    });

    it("a closed pull request, until a newer one is merged", async () => {
      await finishFirst();
      await record({ pullRequestUrl: PR(5), status: "closed" });
      expect((await awaited()).records).toEqual([[WEB, 5, "closed"]]);
      await record({ pullRequestUrl: PR(6), status: "open" });
      expect((await awaited()).records).toEqual([[WEB, 6, "open"]]);
      await record({ pullRequestUrl: PR(6), status: "merged" });
      expect(await awaited()).toEqual(NOTHING);
    });

    it("a closed pull request also when an older one was merged, whatever was recorded first", async () => {
      await finishFirst();
      await record({ pullRequestUrl: PR(9), status: "closed" });
      await record({ pullRequestUrl: PR(4), status: "merged" });
      expect((await awaited()).records).toEqual([[WEB, 9, "closed"]]);
    });

    it("counts a merge in another repository for that repository only", async () => {
      await finishFirst();
      await record({ pullRequestUrl: PR(1), status: "closed" });
      await record({ repository: API, pullRequestUrl: PR(2, API), status: "merged" });
      expect((await awaited()).records).toEqual([[WEB, 1, "closed"]]);
    });

    it("counts a record by its branch or by a task of the set, and no other record", async () => {
      await finishFirst();
      await record({ branch: "fix/other", pullRequestUrl: PR(1), status: "open" });
      expect(await awaited()).toEqual(NOTHING);
      await record({ branch: "fix/replacement", pullRequestUrl: PR(2), status: "open" }, { taskUuid: tasks[0] });
      expect((await awaited()).records).toEqual([[WEB, 2, "open"]]);
      await record({ branch: "fix/replacement", status: "merged" });
      await record({ branch: `${branch}-set-2`, pullRequestUrl: PR(3), status: "open" });
      expect(await awaited(2)).toEqual(NOTHING);
      expect(await awaited(3)).toEqual({ tasks: ["Build App"], records: [[WEB, 3, "open"]] });
    });

    it("the host's status counts while there is a connection, and a report when it can't be read", async () => {
      await finishFirst();
      await db.gitHostConnection.create({ data: { companyUuid: w.companyUuid, hostId: "github", secret: "x", updatedByUuid: w.person.actorUuid } });
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "merged" });
      const host = (data: object) => db.ideaBranch.update({ where: { uuid }, data });
      await host({ hostStatus: null, hostError: null });
      expect((await awaited()).records).toEqual([[WEB, 1, "unknown"]]);
      await host({ hostStatus: "open", hostReadAt: new Date(0), hostError: "upstream" });
      expect((await awaited()).records).toEqual([[WEB, 1, "open"]]);
      await host({ hostError: "no_access" });
      expect(await awaited()).toEqual(NOTHING);
      await host({ hostReadAt: new Date(Date.now() + 60_000) });
      expect((await awaited()).records).toEqual([[WEB, 1, "open"]]);
      await host({ hostStatus: "merged", hostError: null });
      expect(await awaited()).toEqual(NOTHING);
    });

    it.each<[string, () => Promise<unknown>]>([
      ["doesn't use its own branch", () => db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: false } })],
      ["is in another project", async () => db.idea.update({ where: { uuid: ideaUuid }, data: { projectUuid: await w.newProject("other") } })],
    ])("nothing when the idea %s", async (_name, change) => {
      await change();
      expect(await states()).toEqual(["can_start", "can_start", "can_start"]);
      await startTask(tasks[2]);
    });

    it("is worked out every time: a reopened task makes the next set wait again, and started tasks go on", async () => {
      await finishFirst();
      await startTask(tasks[1]);
      const fresh = await newTask({ title: "Fresh", taskSetUuid: sets[1] });
      expect(await states()).toEqual(["done", "in_progress", "waiting"]);
      await updateTask(tasks[0], { status: "in_progress" }, actor(w.person), "done");
      expect(await states()).toEqual(["in_progress", "waiting", "waiting"]);
      await expect(startTask(fresh)).rejects.toMatchObject({ code: "TASK_SET_WAITING" });
      await startTask(tasks[1], w.person, "to_verify");
      await startTask(tasks[1]);
      expect(await statusOf(tasks[1])).toBe("in_progress");
    });

    it("reads the history only for a set without a running task", async () => {
      const read = () => modelsOf((client) => evaluateSets(client as never, proposalUuid));
      expect(await read()).toContain("Activity");
      await newTask({ title: "Also Library", taskSetUuid: sets[0] });
      await editTask(tasks[0], { status: "in_progress" });
      expect(await read()).not.toContain("Activity");
      expect(await states()).toEqual(["in_progress", "waiting", "waiting"]);
    });

    it("shows a set as in progress while its only started task is back in To Do", async () => {
      await startTask(tasks[0]);
      await releaseInProgressTask({ companyUuid: w.companyUuid, taskUuid: tasks[0], reason: "Later", actor: { type: "user", uuid: w.person.actorUuid }, auth: w.person });
      expect(await statusOf(tasks[0])).toBe("open");
      expect((await states())[0]).toBe("in_progress");
    });
  });

  describe("a refused start", () => {
    const refusal = async (uuid = tasks[1], auth: AuthContext = w.person) => {
      const error = await startTask(uuid, auth).then(() => null, (caught) => caught);
      expect(error).toMatchObject({ status: 409, code: "TASK_SET_WAITING" });
      return error;
    };

    it("lists the tasks, the pull requests and the task's other dependencies, each task once", async () => {
      const quick = await newTask({ title: "Quick", proposalUuid: null });
      for (const dependsOnUuid of [tasks[0], quick]) await db.taskDependency.create({ data: { taskUuid: tasks[1], dependsOnUuid } });
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "open" });
      const error = await refusal();
      expect(error.details).toEqual({
        set: { uuid: sets[1], position: 2, title: "App" },
        tasks: [{ uuid: tasks[0], title: "Build Library", status: "assigned", assignee: expect.objectContaining({ name: "Homer" }), sessionCheckin: null }],
        pullRequests: [{ uuid, repository: WEB, branch, number: 1, url: PR(1), status: "open" }],
        blockers: [expect.objectContaining({ uuid: quick, title: "Quick" })],
      });
      expect(await statusOf(tasks[1])).toBe("assigned");
      expect(await db.activity.count({ where: { targetUuid: tasks[1] } })).toBe(0);
    });

    it("loads the proposal's sets only for a task whose set can wait", async () => {
      const read = async (uuid: string) => {
        const task = await db.task.findUniqueOrThrow({ where: { uuid } });
        let found: Awaited<ReturnType<typeof findWaitingSet>> = null;
        const models = await modelsOf(async (client) => { found = await findWaitingSet(client as never, task); });
        return { models, waits: found !== null };
      };
      expect(await read(tasks[0])).toEqual({ models: ["Activity", "TaskSet"], waits: false });
      const waiting = await read(tasks[1]);
      expect(waiting.waits).toBe(true);
      expect(waiting.models).toContain("Proposal");
      await allowSetToStart(w.person, sets[1], REASON);
      expect(await read(tasks[1])).toEqual({ models: ["Activity", "TaskSet"], waits: false });
      await db.taskSet.update({ where: { uuid: sets[2] }, data: { status: "proposed" } });
      expect(await read(tasks[2])).toEqual({ models: ["Activity", "TaskSet"], waits: false });
    });

    it("names a manual block too", async () => {
      await editTask(tasks[1], { blockedAt: new Date(), blockedReason: "Waits for legal" });
      expect((await refusal()).details).toMatchObject({ block: { reason: "Waits for legal" }, tasks: [{ title: "Build Library" }] });
    });

    it("keeps titles out of the message and out of a logged error", async () => {
      await record({ pullRequestUrl: PR(1), status: "open" });
      const error = await refusal();
      expect(`${error.message}${JSON.stringify(error)}${Object.values(error).join()}`).not.toMatch(/Build Library|App|acme/);
    });

    it("hides the tasks and pull requests in a project the caller can't see", async () => {
      await record({ pullRequestUrl: PR(1), status: "open" });
      const elsewhere = await w.newProject("elsewhere");
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: elsewhere, userUuid: w.outsider.actorUuid, role: "editor" } });
      await editTask(tasks[1], { projectUuid: elsewhere });
      expect((await refusal(tasks[1], w.outsider)).details).toMatchObject({ tasks: [{ hidden: true }], pullRequests: [{ hidden: true }] });
      expect((await refusal(tasks[1], w.person)).details).toMatchObject({ tasks: [{ title: "Build Library" }], pullRequests: [{ number: 1 }] });
    });

    it.each(["in_progress", "to_verify", "done"])("covers a move to %s, with and without force", async (status) => {
      await expect(startTask(tasks[1], w.person, status)).rejects.toMatchObject({ code: "TASK_SET_WAITING" });
      await expect(forceUpdateTask(tasks[1], { status }, actor(w.person), "assigned")).rejects.toMatchObject({ code: "TASK_SET_WAITING", details: { tasks: [{ title: "Build Library" }] } });
      expect(await statusOf(tasks[1])).toBe("assigned");
    });

    it("reaches the Kanban and the task's page, also for a forced move", async () => {
      const text = "This task can't start yet. Set 2 waits for earlier tasks or pull requests.";
      // With the set as the screens show it, so that the dialog names what the set waits for.
      const refused = {
        success: false, error: text, blocked: true, blockers: [],
        setWaiting: {
          idea: { uuid: expect.any(String), projectUuid: w.projectUuid }, hasStarted: false, waits: true,
          set: expect.objectContaining({ uuid: sets[1], position: 2, title: "App", state: "waiting", waitingFor: {
            tasks: [{ uuid: tasks[0], title: "Build Library", status: "assigned", setPosition: 1 }], pullRequests: [],
          } }),
          sets: [1, 2, 3].map((position) => expect.objectContaining({ position })),
        },
      };
      for (const column of ["in_progress", "to_verify", "done"]) {
        expect(await moveTaskToColumnAction(tasks[1], column, w.projectUuid)).toEqual(refused);
      }
      // A forced move gets the text only: the dialog offers no forced move for a set that waits.
      expect(await forceMoveTaskToColumnAction(tasks[1], "in_progress")).toEqual({ success: false, error: text });
      expect(await updateTaskStatusAction(tasks[1], "in_progress")).toEqual(refused);
      expect(await statusOf(tasks[1])).toBe("assigned");
    });

    it("reaches REST, also with force", async () => {
      for (const body of [{ status: "in_progress" }, { status: "in_progress", force: true }]) {
        expect(await callRoute(patchTask, { uuid: tasks[1] }, body, "PATCH")).toEqual({ status: 409, body: { success: false, error: {
          code: "TASK_SET_WAITING", message: expect.stringContaining("Set 2 has to wait"), details: expect.objectContaining({ tasks: [expect.objectContaining({ title: "Build Library" })] }),
        } } });
      }
      expect(await statusOf(tasks[1])).toBe("assigned");
    });

    it("reaches MCP: chorus_update_task and chorus_report_work, which still saves the report", async () => {
      const tools = mcpTools((server) => { registerDeveloperTools(server, homer); registerPublicTools(server, homer); });
      const updated = await tools.call("chorus_update_task", { taskUuid: tasks[1], status: "in_progress" });
      expect(updated.isError).toBe(true);
      expect(JSON.parse(updated.text)).toMatchObject({ error: { code: "TASK_SET_WAITING", set: { position: 2 }, tasks: [{ title: "Build Library" }], pullRequests: [], blockers: [] } });
      const reported = await tools.call("chorus_report_work", { taskUuid: tasks[1], report: "Started", status: "in_progress" });
      expect(JSON.parse(reported.text)).toMatchObject({ reportSaved: true, error: { code: "TASK_SET_WAITING", tasks: [{ title: "Build Library" }] } });
      expect(await db.comment.count({ where: { targetUuid: tasks[1] } })).toBe(1);
      expect(await statusOf(tasks[1])).toBe("assigned");
    });

    it("isn't got around by a report that asks for a status the task can't take", async () => {
      const tools = mcpTools((server) => registerDeveloperTools(server, homer));
      await tools.call("chorus_report_work", { taskUuid: tasks[1], report: "Finished", status: "to_verify" });
      expect(await db.activity.findMany({ where: { targetUuid: tasks[1] } })).toMatchObject([{ action: "comment_added", value: { report: "Finished", statusUpdated: null } }]);
      await expect(startTask(tasks[1], homer)).rejects.toMatchObject({ code: "TASK_SET_WAITING" });
      await tools.call("chorus_report_work", { taskUuid: tasks[0], report: "Started", status: "in_progress" });
      await tools.call("chorus_report_work", { taskUuid: tasks[0], report: "Going on", status: "in_progress" });
      const reports = await db.activity.findMany({ where: { targetUuid: tasks[0], action: "comment_added" } });
      expect(reports).toMatchObject([{ value: { statusUpdated: "in_progress" } }, { value: { statusUpdated: "in_progress" } }]);
    });

    it("leaves closing, assigning and editing a waiting task alone", async () => {
      await updateTask(tasks[1], { title: "New title" }, actor(w.person));
      await updateTask(tasks[1], { status: "open" }, actor(w.person), "assigned");
      await updateTask(tasks[1], { status: "closed" }, actor(w.person), "open");
      expect(await db.task.findUnique({ where: { uuid: tasks[1] } })).toMatchObject({ title: "New title", status: "closed" });
    });

    it("never stops a task that has started, also after a hand-off and after a release", async () => {
      await finishFirst();
      await startTask(tasks[1]);
      await editTask(tasks[0], { status: "in_progress" });
      const lisa = await w.newAgent("Lisa", ["developer_agent"]);
      const by = { companyUuid: w.companyUuid, taskUuid: tasks[1], reason: "Take over", actor: { type: "user" as const, uuid: w.person.actorUuid }, auth: w.person };
      await handoffTask({ ...by, agentUuid: lisa.actorUuid });
      expect(await statusOf(tasks[1])).toBe("assigned");
      await startTask(tasks[1]);
      await releaseInProgressTask(by);
      expect(await statusOf(tasks[1])).toBe("open");
      await startTask(tasks[1]);
      expect(await statusOf(tasks[1])).toBe("in_progress");
    });

    // The start waits for the project's lock, so it sees the task of the first set as reopened.
    it.runIf(concurrent)("sees a task that is reopened at the same moment", async () => {
      await finishFirst();
      const [reopened, started] = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => updateTask(tasks[0], { status: "in_progress" }, actor(w.person), "done"),
        { after: isOperation("Task", "update") }, () => updateTask(tasks[1], { status: "in_progress" }, actor(w.person), "assigned"),
      ).finally(() => { state.db = db; });
      expect(reopened.error).toBeUndefined();
      expect(started.error).toMatchObject({ code: "TASK_SET_WAITING" });
    });
  });

  describe("letting a set start", () => {
    it("lets this set start, and saves who, when and why", async () => {
      const before = Date.now();
      const allowed = await allowSetToStart(w.person, sets[1], `  ${REASON} `);
      expect(allowed).toMatchObject({ state: "can_start", waitingFor: { tasks: [], pullRequests: [] }, allowed: { byUuid: w.person.actorUuid, reason: REASON } });
      const row = await db.taskSet.findUniqueOrThrow({ where: { uuid: sets[1] } });
      expect(row).toMatchObject({ allowedByUuid: w.person.actorUuid, allowedReason: REASON });
      expect(row.allowedAt!.getTime()).toBeGreaterThanOrEqual(before);
      expect(await db.activity.findMany({ where: { action: "task_set_allowed", companyUuid: w.companyUuid } })).toMatchObject([{
        targetType: "idea", targetUuid: ideaUuid, actorType: "user", actorUuid: w.person.actorUuid, value: { setUuid: sets[1], position: 2, title: "App", reason: REASON },
      }]);
      for (const [entityType, entityUuid] of [["idea", ideaUuid], ["task", tasks[1]]]) {
        expect(bus.emitChange).toHaveBeenCalledWith(expect.objectContaining({ entityType, entityUuid, action: "updated" }));
      }
      expect((await awaited(3)).tasks).toEqual(["Build Library", "Build App"]);
      await startTask(tasks[1]);
    });

    it("works over REST and as a server action", async () => {
      expect(await callRoute(allowRoute, { uuid: sets[1] }, { reason: REASON })).toMatchObject({ status: 200, body: { data: { set: { uuid: sets[1] }, state: "can_start" } } });
      expect(await allowSetToStartAction(sets[2], REASON)).toMatchObject({ success: true, set: { set: { uuid: sets[2] }, state: "can_start" } });
    });

    it("is refused for an agent, whatever its permissions", async () => {
      state.auth = await adminAgent(w);
      expect(await callRoute(allowRoute, { uuid: sets[1] }, { reason: REASON })).toMatchObject({ status: 403, body: { error: { code: "FORBIDDEN" } } });
      expect(await allowSetToStartAction(sets[1], REASON)).toMatchObject({ success: false });
      expect(await states()).toEqual(["can_start", "waiting", "waiting"]);
    });

    it("needs editor access, and a set the person can't see reads like a missing one", async () => {
      await expect(allowSetToStart(w.outsider, sets[1], REASON)).rejects.toMatchObject({ status: 404, message: "Set not found" });
      await expect(allowSetToStart(w.person, MISSING, REASON)).rejects.toMatchObject({ status: 404, message: "Set not found" });
      await expect(allowSetToStart((await createWorld(db)).person, sets[1], REASON)).rejects.toMatchObject({ status: 404 });
      await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role: "viewer" } });
      // A new object: what a caller can access is remembered per auth object.
      await expect(allowSetToStart({ ...w.outsider }, sets[1], REASON)).rejects.toMatchObject({ status: 403 });
    });

    it.each([[""], ["   "], [undefined], [7], ["r".repeat(501)]])("refuses the reason %j", async (reason) => {
      await expect(allowSetToStart(w.person, sets[1], reason)).rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });
      expect(await db.taskSet.count({ where: { allowedAt: { not: null }, proposalUuid } })).toBe(0);
    });

    it("takes a reason of 500 characters, and refuses a set that doesn't wait", async () => {
      await expect(allowSetToStart(w.person, sets[0], REASON)).rejects.toMatchObject({ status: 409 });
      await allowSetToStart(w.person, sets[1], "r".repeat(500));
      await expect(allowSetToStart(w.person, sets[1], REASON)).rejects.toMatchObject({ status: 409 });
      expect(await db.activity.count({ where: { action: "task_set_allowed", companyUuid: w.companyUuid } })).toBe(1);
    });
  });

  describe("the records of an earlier set", () => {
    const inUse = expect.objectContaining({ status: 409, code: "TASK_SET_RECORD_IN_USE" });

    it("can't be removed or re-pointed by an agent while a later set isn't finished, over MCP and REST", async () => {
      const { uuid } = await record({ pullRequestUrl: PR(1), status: "closed" }, { taskUuid: tasks[0] }, homer);
      const tools = mcpTools((server) => registerDeveloperTools(server, homer));
      state.auth = homer;
      expect(await tools.call("chorus_remove_branch_record", { ideaUuid, branchUuid: uuid })).toEqual({ isError: true, text: expect.stringContaining("TASK_SET_RECORD_IN_USE") });
      expect(await tools.call("chorus_record_branch", { taskUuid: tasks[0], repository: WEB, branch: "elsewhere", pullRequestUrl: PR(1), status: "closed" }))
        .toEqual({ isError: true, text: expect.stringContaining("TASK_SET_RECORD_IN_USE") });
      const params = { uuid: ideaUuid, branchUuid: uuid };
      expect(await callRoute(deleteRecord, params, undefined, "DELETE")).toMatchObject({ status: 409, body: { error: { code: "TASK_SET_RECORD_IN_USE" } } });
      for (const body of [{ branch: "elsewhere" }, { pullRequestUrl: null }, { pullRequestUrl: PR(2), status: "merged" }]) {
        expect(await callRoute(patchRecord, params, body, "PATCH")).toMatchObject({ status: 409, body: { error: { code: "TASK_SET_RECORD_IN_USE" } } });
      }
      expect(await db.ideaBranch.findUnique({ where: { uuid } })).toMatchObject({ branch, prNumber: 1, reportedStatus: "closed" });
    });

    it("an agent can still report a status, add the first pull request of a branch, and record the one that replaces it", async () => {
      const { uuid } = await record({}, { taskUuid: tasks[0] }, homer);
      state.auth = homer;
      expect(await callRoute(patchRecord, { uuid: ideaUuid, branchUuid: uuid }, { pullRequestUrl: PR(1), status: "open" }, "PATCH")).toMatchObject({ status: 200 });
      await record({ status: "closed" }, { taskUuid: tasks[0] }, homer);
      await record({ branch: "fix/again", pullRequestUrl: PR(2), status: "merged" }, { taskUuid: tasks[0] }, homer);
      await finishFirst();
      expect(await awaited()).toEqual(NOTHING);
    });

    it("a person can remove one, and so can an agent once every later set is finished or when no set uses it", async () => {
      const { removeBranchRecord } = await import("@/services/idea-branches/record.service");
      const remove = async (auth: AuthContext, input: Input) => removeBranchRecord(auth, ideaUuid, (await record(input)).uuid);
      await remove(w.person, { pullRequestUrl: PR(1), status: "closed" });
      await remove(homer, { branch: "fix/other" });
      await remove(homer, { branch: `${branch}-set-3` });
      await expect(remove(homer, { branch: `${branch}-set-2` })).rejects.toEqual(inUse);
      await db.task.updateMany({ where: { uuid: { in: tasks } }, data: { status: "done" } });
      await expect(remove(homer, { pullRequestUrl: PR(2), status: "merged" })).rejects.toEqual(inUse);
      await record({ branch: `${branch}-set-2`, pullRequestUrl: PR(3), status: "merged" });
      await remove(homer, { pullRequestUrl: PR(2), status: "merged" });
    });
  });

  describe("tasks that are ready to start", () => {
    const ready = async (paging: object = {}) => {
      const { tasks: found, total } = await getUnblockedTasks({ companyUuid: w.companyUuid, projectUuid: w.projectUuid, viewer: w.person, ...paging });
      return { titles: found.map(({ title }) => title).sort(), total };
    };

    it("leaves out waiting tasks, keeps started ones and tasks without a set, and counts and pages the rest", async () => {
      await newTask({ title: "Quick", proposalUuid: null });
      const begun = await newTask({ title: "Begun", taskSetUuid: sets[1] });
      await db.activity.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, targetType: "task", targetUuid: begun, action: "execution_started", actorType: "system", actorUuid: "", value: {},
      } });
      expect(await ready()).toEqual({ titles: ["Begun", "Build Library", "Quick"], total: 3 });
      const pages = [await ready({ skip: 0, take: 2 }), await ready({ skip: 2, take: 2 })];
      expect(pages.map(({ total }) => total)).toEqual([3, 3]);
      expect(pages.flatMap(({ titles }) => titles).sort()).toEqual(["Begun", "Build Library", "Quick"]);
      await finishFirst();
      expect((await ready()).titles).toEqual(["Begun", "Build App", "Quick"]);
    });

    it("asks nothing about sets in a project without them, and the same number of queries for one waiting task as for many", async () => {
      const queries = async () => {
        const models: string[] = [];
        state.db = db.$extends({ query: { $allOperations: ({ model, args, query }) => { models.push(model ?? "raw"); return query(args); } } });
        try { await ready(); } finally { state.db = db; }
        return models;
      };
      const few = await queries();
      for (let index = 0; index < 5; index++) await newTask({ title: `More ${index}`, taskSetUuid: sets[1 + (index % 2)] });
      expect(await queries()).toEqual(few);
      expect(few).toContain("TaskSet");
      await db.task.updateMany({ where: { proposalUuid }, data: { taskSetUuid: null } });
      const without = await queries();
      expect(without).not.toContain("TaskSet");
      // The tasks a person holds back, the count by set, and the page.
      expect(without.filter((model) => model === "Task")).toHaveLength(3);
    });

    it("the count on the pending page leaves out dependents whose set waits", async () => {
      const quick = await newTask({ title: "Quick", proposalUuid: null });
      for (const taskUuid of [tasks[1], quick]) await db.taskDependency.create({ data: { taskUuid, dependsOnUuid: tasks[0] } });
      await editTask(tasks[0], { status: "to_verify" });
      const impact = async () => (await getPendingActions(w.person as never)).items.find(({ entity }) => entity.uuid === tasks[0])?.impact;
      expect(await impact()).toEqual({ unblockedTasks: 1 });
      await allowSetToStart(w.person, sets[1], REASON);
      expect(await impact()).toEqual({ unblockedTasks: 2 });
    });
  });

  describe("the branch of each set", () => {
    const delivery = (uuid: string) => getTaskDelivery(w.companyUuid, uuid);

    it("is the idea's branch for the first set and one of its own for each later set", async () => {
      expect(await delivery(tasks[0])).toEqual({
        mode: "idea_branch", branch, taskBranch: `chorus-task/${tasks[0]}`, repositories: [], taskSet: { position: 1, title: "Library", waiting: false },
      });
      expect(await delivery(tasks[1])).toMatchObject({ branch: `${branch}-set-2`, taskSet: { position: 2, title: "App", waiting: true } });
      expect(await delivery(tasks[2])).toMatchObject({ branch: `${branch}-set-3`, taskSet: { position: 3, title: "Docs", waiting: true } });
      await finishFirst();
      expect(await delivery(tasks[1])).toMatchObject({ taskSet: { waiting: false } });
    });

    it("shows a set only its own pull requests, and a merged branch isn't used again within that set only", async () => {
      await record({ pullRequestUrl: PR(1), status: "merged" });
      expect(await delivery(tasks[0])).toMatchObject({ repositories: [{ repository: WEB, target: "own_pr", pullRequestUrl: PR(1) }] });
      expect(await delivery(tasks[1])).toMatchObject({ repositories: [{ repository: WEB, target: "idea_branch", pullRequestUrl: null, status: null }] });
      await record({ branch: `${branch}-set-2`, pullRequestUrl: PR(2), status: "open" }, { taskUuid: tasks[1] });
      expect(await delivery(tasks[1])).toMatchObject({ repositories: [{ target: "idea_branch", pullRequestUrl: PR(2), status: "open" }] });
      expect(await delivery(tasks[2])).toMatchObject({ repositories: [{ target: "idea_branch", pullRequestUrl: null }] });
    });

    it("leaves a task without a set and an idea without its own branch as they were", async () => {
      expect(await delivery(await newTask({ taskSetUuid: null }))).toEqual({
        mode: "idea_branch", branch, taskBranch: expect.any(String), repositories: [],
      });
      await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: false } });
      expect(await delivery(tasks[1])).toEqual({ mode: "own_pr" });
    });

    it("reaches chorus_get_task and the wake", async () => {
      const taskSet = { position: 2, title: "App", waiting: true };
      const { text } = await mcpTools((server) => registerPublicTools(server, homer)).call("chorus_get_task", { taskUuid: tasks[1] });
      expect(JSON.parse(text).delivery).toMatchObject({ branch: `${branch}-set-2`, taskSet });
      const wake = { action: "task_assigned", entityType: "task", entityUuid: tasks[1], projectUuid: w.projectUuid };
      expect(await wakeDelivery(w.companyUuid, homer.actorUuid, wake)).toMatchObject({ branch: `${branch}-set-2`, taskSet });
    });

    it("tells the tasks of two sets apart when their wakes are worked out together", async () => {
      await record({ pullRequestUrl: PR(1), status: "merged" });
      await record({ branch: `${branch}-set-2`, pullRequestUrl: PR(2), status: "open" }, { taskUuid: tasks[1] });
      const wakes = [tasks[0], tasks[1], tasks[2]].map((entityUuid) => ({ key: entityUuid, action: "task_assigned", entityType: "task", entityUuid, projectUuid: w.projectUuid }));
      const found = await wakeDeliveries(w.companyUuid, homer.actorUuid, wakes);
      for (const uuid of [tasks[0], tasks[1], tasks[2]]) expect(found.get(uuid)).toEqual(await delivery(uuid));
      expect(found.get(tasks[0])).toMatchObject({ branch, taskSet: { position: 1, waiting: false }, repositories: [{ target: "own_pr", pullRequestUrl: PR(1) }] });
      expect(found.get(tasks[1])).toMatchObject({
        branch: `${branch}-set-2`, taskSet: { position: 2, title: "App", waiting: true }, repositories: [{ target: "idea_branch", pullRequestUrl: PR(2), status: "open" }],
      });
      expect(found.get(tasks[2])).toMatchObject({ branch: `${branch}-set-3`, taskSet: { position: 3, waiting: true }, repositories: [{ target: "idea_branch", pullRequestUrl: null }] });
    });

    it("cuts the name of an idea's branch that is too long for the set's branch to be recorded", async () => {
      const featureBranchName = "b".repeat(200);
      await db.idea.update({ where: { uuid: ideaUuid }, data: { featureBranchName } });
      const found = await delivery(tasks[1]);
      expect(found).toMatchObject({ branch: `${"b".repeat(194)}-set-2` });
      await record({ branch: (found as { branch: string }).branch, pullRequestUrl: PR(1), status: "open" });
      expect((await awaited(3)).records).toEqual([[WEB, 1, "open"]]);
    });
  });
});
