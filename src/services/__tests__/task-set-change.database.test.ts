// Changing sets after approval: moving a task, the set of a new task and of a new dependency, and a new set that a person approves.
// Runs the real services on PGlite, and on PostgreSQL when RESEARCH_DATABASE_URL is set.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../generated/prisma/client";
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
const reviews = vi.hoisted(() => ({ refresh: vi.fn() }));
// Its messages have tests of their own, and here its reads would be counted at a random time.
vi.mock("@/services/pull-request-review-notice.service", async (original) => ({ ...(await original<object>()), startReviewRefresh: reviews.refresh, startReviewRefreshOfTasks: () => {} }));
// A test that counts the reads of one call holds the background refresh of the sets back: it reads the same tables at its own time.
const refresh = vi.hoisted(() => ({ held: null as string[] | null }));
vi.mock("@/services/task-set-notice.service", async (original) => {
  const real = await original<typeof import("@/services/task-set-notice.service")>();
  return { ...real, startSetRefresh: (proposalUuid: string) => { if (refresh.held) refresh.held.push(proposalUuid); else real.startSetRefresh(proposalUuid); } };
});

import { POST as moveTaskRoute } from "@/app/api/tasks/[uuid]/task-set/route";
import { DELETE as deleteTaskRoute } from "@/app/api/tasks/[uuid]/route";
import { prisma } from "@/lib/prisma";
import { registerAdminTools } from "@/mcp/tools/admin";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import * as activityService from "@/services/activity.service";
import { deleteAgent } from "@/services/agent.service";
import { answerRequest, createRequest, withdrawRequest } from "@/services/approval-request.service";
import { setBranchName, suggestBranchName } from "@/services/idea-branches/branch-name";
import { recordBranch } from "@/services/idea-branches/record.service";
import { moveIdea } from "@/services/idea.service";
import { getPendingActions } from "@/services/pending-actions.service";
import { revokeProposal } from "@/services/proposal.service";
import { getTaskDelivery } from "@/services/task-delivery.service";
import { listTaskSets, moveTaskToSet, requestTaskSet, TASK_SET_REFERENCE } from "@/services/task-set-change.service";
import { evaluateSets } from "@/services/task-set.service";
import { addTaskDependency, deleteTask, updateTask } from "@/services/task.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = "task-set-change";
const backends = [
  { name: "PGlite", start: startDatabase, concurrent: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "task_set_change", APP), concurrent: true }] : []),
];

const WEB = "acme/web";
const PR = (number: number) => `https://github.com/${WEB}/pull/${number}`;
const MISSING = "00000000-0000-4000-8000-000000000000";
const WHY = "Needs the published package";

describe.each(backends)("changing sets after approval on $name", { timeout: 30_000 }, ({ start, concurrent }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let ideaUuid: string;
  let proposalUuid: string;
  let branch: string;
  /** The agent that the idea is assigned to. */
  let pam: AgentAuthContext;
  /** Another agent, which works on the tasks. */
  let homer: AgentAuthContext;
  /** Three sets in order: Library, App, Docs. */
  let sets: string[];
  /** The first task of each set. */
  let tasks: string[];
  /** A second task of the last set. */
  let extra: string;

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
  const taskRow = (uuid: string) => db.task.findUniqueOrThrow({ where: { uuid } });
  const setOf = async (uuid: string) => (await taskRow(uuid)).taskSetUuid;
  const actor = (auth: AuthContext) => ({ actorType: auth.type, actorUuid: auth.actorUuid, auth });
  const moves = (taskUuid: string) => db.activity.findMany({ where: { targetUuid: taskUuid, action: "task_set_changed" }, orderBy: { id: "asc" } });
  const states = async (proposal = proposalUuid) => (await evaluateSets(state.db as never, proposal)).map(({ state }) => state);
  const ownedBy = (idea: string, type: string | null, uuid: string | null) => db.idea.update({ where: { uuid: idea }, data: { assigneeType: type, assigneeUuid: uuid } });
  const member = async (role: string) => {
    await db.projectMember.create({ data: { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.outsider.actorUuid, role } });
    return w.outsider;
  };
  const tools = (auth: AgentAuthContext) => mcpTools((server) => { registerPublicTools(server, auth); registerPmTools(server, auth); });
  const requests = () => db.approvalRequest.findMany({ where: { companyUuid: w.companyUuid }, orderBy: { id: "asc" } });
  const requestedSets = (proposal = proposalUuid) => db.taskSet.findMany({ where: { proposalUuid: proposal, status: { not: "active" } }, orderBy: { createdAt: "asc" } });
  const ask = (over: Partial<Parameters<typeof requestTaskSet>[1]> = {}, auth: AuthContext = pam) =>
    requestTaskSet(auth, { proposalUuid, title: "Charts", reason: WHY, taskUuids: [extra], ...over });
  const answer = (requestUuid: string, optionId = "approve") => answerRequest({ auth: w.person, requestUuid, optionId });

  beforeEach(async () => {
    w = await createWorld(db);
    pam = await w.newAgent("Pam", ["pm_agent"]);
    homer = await w.newAgent("Homer", ["developer_agent"]);
    ideaUuid = await w.newIdea({ title: "CSV export" });
    await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: true, assigneeType: "agent", assigneeUuid: pam.actorUuid } });
    branch = suggestBranchName(ideaUuid, "CSV export");
    proposalUuid = await w.newProposal([ideaUuid], { status: "approved", title: "CSV export in three steps" });
    sets = [];
    tasks = [];
    for (const [index, title] of ["Library", "App", "Docs"].entries()) {
      sets.push((await db.taskSet.create({ data: { companyUuid: w.companyUuid, proposalUuid, position: index + 1, title, reason: index ? WHY : null } })).uuid);
      tasks.push(await newTask({ title: `Build ${title}`, taskSetUuid: sets[index] }));
    }
    extra = await newTask({ title: "Write the guide", taskSetUuid: sets[2] });
    state.auth = w.person;
    vi.clearAllMocks();
  });
  afterEach(() => {
    state.db = db;
    vi.restoreAllMocks();
  });

  describe("removing a task's pull request from a set", () => {
    async function linkPullRequest(taskUuid: string, from = "replacement-branch", status = "open") {
      await recordBranch(w.person, { taskUuid }, { repository: WEB, branch: from, pullRequestUrl: PR(1), status });
    }

    const agentDelete = (auth: AgentAuthContext, taskUuid: string) =>
      mcpTools((server) => registerAdminTools(server, auth)).call("chorus_admin_delete_task", { taskUuid });

    it.runIf(concurrent)("refuses deletion when the task changes projects before its project is locked", async () => {
      const taskUuid = tasks[0];
      const other = await newTask({ taskSetUuid: sets[0] });
      await linkPullRequest(taskUuid);
      await linkPullRequest(other);
      const agent = await adminAgent(w);
      const target = await w.newProject("target");
      const [deletion, move] = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => deleteTask(taskUuid, agent),
        { after: isOperation("Task", "findUnique") },
        () => moveIdea(w.companyUuid, ideaUuid, target, w.person.actorUuid),
      ).finally(() => { state.db = db; });
      expect(move.error).toBeUndefined();
      expect(deletion.error).toMatchObject({ code: "CONFLICT", status: 409 });
      expect(await taskRow(taskUuid)).toMatchObject({ projectUuid: target, taskSetUuid: sets[0] });
    });

    it("refuses an agent deletion that drops the only link to an awaited pull request", async () => {
      const taskUuid = tasks[0];
      await linkPullRequest(taskUuid);
      const result = await agentDelete(await adminAgent(w), taskUuid);
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.text)).toMatchObject({ error: { code: "TASK_SET_RECORD_IN_USE" } });
      expect(await setOf(taskUuid)).toBe(sets[0]);

      expect(await callRoute(deleteTaskRoute, { uuid: taskUuid }, undefined, "DELETE")).toMatchObject({ status: 200 });
      expect(await db.task.findUnique({ where: { uuid: taskUuid } })).toBeNull();
      expect((await evaluateSets(prisma, proposalUuid))[1].waitingFor.pullRequests).toEqual([]);
    });

    it("refuses an agent move that drops the only link to an awaited pull request", async () => {
      const taskUuid = await newTask({ taskSetUuid: sets[0] });
      await linkPullRequest(taskUuid);
      state.auth = pam;
      const result = await tools(pam).call("chorus_update_task", { taskUuid, taskSetUuid: sets[1] });
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.text)).toMatchObject({ error: { code: "TASK_SET_RECORD_IN_USE" } });
      expect(await callRoute(moveTaskRoute, { uuid: taskUuid }, { taskSetUuid: sets[1] })).toMatchObject({
        status: 409, body: { error: { code: "TASK_SET_RECORD_IN_USE" } },
      });
      expect(await setOf(taskUuid)).toBe(sets[0]);

      state.auth = w.person;
      expect(await callRoute(moveTaskRoute, { uuid: taskUuid }, { taskSetUuid: sets[1] })).toMatchObject({ status: 200 });
      expect(await setOf(taskUuid)).toBe(sets[1]);
      expect((await evaluateSets(prisma, proposalUuid))[1].waitingFor.pullRequests).toEqual([]);
    });

    it.each(["delete", "move"] as const)("refuses an agent %s of the only link to an awaited branch without a pull request", async (operation) => {
      const taskUuid = await newTask({ taskSetUuid: sets[0] });
      await recordBranch(w.person, { taskUuid }, { repository: WEB, branch: "replacement-branch" });
      expect((await evaluateSets(prisma, proposalUuid))[1].waitingFor.pullRequests).toMatchObject([{ number: null }]);

      const result = operation === "delete"
        ? await agentDelete(await adminAgent(w), taskUuid)
        : await tools(pam).call("chorus_update_task", { taskUuid, taskSetUuid: sets[1] });
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.text)).toMatchObject({ error: { code: "TASK_SET_RECORD_IN_USE" } });
      expect(await setOf(taskUuid)).toBe(sets[0]);
    });

    describe.each(["delete", "move"] as const)("agent %s", (operation) => {
      it.each(["own branch", "another task in the set", "merged pull request", "finished later sets", "later sets allowed to start"])(
        "is allowed with %s",
        async (scenario) => {
          const taskUuid = await newTask({ taskSetUuid: sets[0] });
          await linkPullRequest(taskUuid, scenario === "own branch" ? branch : undefined, scenario === "merged pull request" ? "merged" : "open");
          if (scenario === "another task in the set") await linkPullRequest(tasks[0]);
          if (scenario === "finished later sets") {
            for (const uuid of [...tasks.slice(1), extra]) await editTask(uuid, { status: "done" });
          }
          if (scenario === "later sets allowed to start") {
            await db.taskSet.updateMany({
              where: { uuid: { in: sets.slice(1) } },
              data: { allowedAt: new Date(), allowedByUuid: w.person.actorUuid, allowedReason: WHY },
            });
          }

          if (operation === "delete") {
            expect(await agentDelete(await adminAgent(w), taskUuid)).toMatchObject({ isError: false });
            expect(await db.task.findUnique({ where: { uuid: taskUuid } })).toBeNull();
          } else {
            expect(await moveTaskToSet(pam, taskUuid, sets[1])).toMatchObject({ moved: true });
            expect(await setOf(taskUuid)).toBe(sets[1]);
          }
        },
      );
    });

    it("allows an earlier destination that keeps the pull request in the later set's wait", async () => {
      const taskUuid = await newTask({ taskSetUuid: sets[1] });
      await linkPullRequest(taskUuid);
      expect(await moveTaskToSet(pam, taskUuid, sets[0])).toMatchObject({ moved: true });
      expect((await evaluateSets(prisma, proposalUuid))[2].waitingFor.pullRequests).toMatchObject([{ number: 1, setPosition: 1 }]);
    });
  });

  describe("moving a task", () => {
    it("the agent that the idea is assigned to moves a task that hasn't started, and the task's activity shows the old and the new set", async () => {
      const move = await moveTaskToSet(pam, extra, sets[1]);
      expect(move).toEqual({
        taskUuid: extra, moved: true,
        from: { uuid: sets[2], position: 3, title: "Docs" }, to: { uuid: sets[1], position: 2, title: "App" },
      });
      expect(await setOf(extra)).toBe(sets[1]);
      expect(await moves(extra)).toMatchObject([{
        actorType: "agent", actorUuid: pam.actorUuid, projectUuid: w.projectUuid,
        value: { from: { uuid: sets[2], position: 3, title: "Docs" }, to: { uuid: sets[1], position: 2, title: "App" } },
      }]);
      expect(bus.emitChange).toHaveBeenCalledWith(expect.objectContaining({ entityType: "task", entityUuid: extra, action: "updated" }));
      // The same set again changes nothing and records nothing.
      expect(await moveTaskToSet(pam, extra, sets[1])).toMatchObject({ moved: false, to: { position: 2 } });
      expect(await moves(extra)).toHaveLength(1);
    });

    it("refreshes the review state of the proposal's idea, and of none when the proposal has no idea", async () => {
      reviews.refresh.mockClear();
      await moveTaskToSet(w.person, extra, sets[1]);
      expect(reviews.refresh.mock.calls).toEqual([[ideaUuid, expect.objectContaining({ tasks: [{ uuid: extra, taskSetUuid: sets[2] }] })]]);
      reviews.refresh.mockClear();
      await db.proposal.update({ where: { uuid: proposalUuid }, data: { inputType: "document" } });
      expect(await moveTaskToSet(w.person, extra, sets[2])).toMatchObject({ moved: true });
      expect(reviews.refresh).not.toHaveBeenCalled();
    });

    it("an agent that is pinned to one of its instances owns the idea as that agent", async () => {
      const instance = await db.agentInstance.create({ data: { companyUuid: w.companyUuid, agentUuid: pam.actorUuid, host: "host", cwd: "/work" } });
      await ownedBy(ideaUuid, "agent_instance", instance.uuid);
      expect(await moveTaskToSet(pam, extra, sets[1])).toMatchObject({ moved: true });
    });

    it("a person with editor access moves it, and a person who can only view the project can't", async () => {
      expect(await moveTaskToSet(w.person, extra, sets[1])).toMatchObject({ moved: true });
      expect(await moves(extra)).toMatchObject([{ actorType: "user", actorUuid: w.person.actorUuid }]);
      const viewer = await member("viewer");
      await expect(moveTaskToSet(viewer, extra, sets[2])).rejects.toMatchObject({ name: "ProjectAccessDeniedError" });
      await db.projectMember.updateMany({ where: { userUuid: viewer.actorUuid }, data: { role: "editor" } });
      // A new request of the same person: access is remembered for the length of one request.
      expect(await moveTaskToSet({ ...viewer }, extra, sets[2])).toMatchObject({ moved: true });
    });

    it("the agent that the idea is assigned to needs editor access too", async () => {
      const viewer = await member("viewer");
      const { uuid } = await db.agent.create({ data: { companyUuid: w.companyUuid, ownerUuid: viewer.actorUuid, name: "Lisa", roles: pam.roles, permissions: pam.permissions } });
      const lisa: AgentAuthContext = { ...pam, actorUuid: uuid, ownerUuid: viewer.actorUuid, agentName: "Lisa" };
      await ownedBy(ideaUuid, "agent", lisa.actorUuid);
      await expect(moveTaskToSet(lisa, extra, sets[1])).rejects.toMatchObject({ name: "ProjectAccessDeniedError" });
      expect(await setOf(extra)).toBe(sets[2]);
      await db.projectMember.updateMany({ where: { userUuid: viewer.actorUuid }, data: { role: "editor" } });
      expect(await moveTaskToSet({ ...lisa }, extra, sets[1])).toMatchObject({ moved: true });
    });

    it("no other agent can, whatever its permissions, also one that works for the person the idea is assigned to", async () => {
      const admin = await adminAgent(w);
      for (const agent of [homer, admin]) {
        await expect(moveTaskToSet(agent, extra, sets[1])).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
      }
      await ownedBy(ideaUuid, "user", w.person.actorUuid);
      for (const agent of [pam, homer, admin]) {
        await expect(moveTaskToSet(agent, extra, sets[1])).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      await ownedBy(ideaUuid, null, null);
      await expect(moveTaskToSet(pam, extra, sets[1])).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await setOf(extra)).toBe(sets[2]);
      expect(await moves(extra)).toEqual([]);
    });

    it("refuses a task that has started, also after it went back to assigned", async () => {
      await editTask(extra, { status: "in_progress" });
      await expect(moveTaskToSet(pam, extra, sets[1])).rejects.toMatchObject({ code: "TASK_STARTED", status: 409, details: { taskUuids: [extra] } });
      await editTask(extra, { status: "assigned" });
      await db.activity.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, targetType: "task", targetUuid: extra, actorType: "agent", actorUuid: homer.actorUuid, action: "execution_started",
      } });
      await expect(moveTaskToSet(w.person, extra, sets[1])).rejects.toMatchObject({ code: "TASK_STARTED" });
      expect(await setOf(extra)).toBe(sets[2]);
    });

    it("refuses a move that would make a task depend on a task in a later set", async () => {
      // The guide needs the docs task of its own set: it can't go before it.
      await db.taskDependency.create({ data: { taskUuid: extra, dependsOnUuid: tasks[2] } });
      await expect(moveTaskToSet(pam, extra, sets[1])).rejects.toMatchObject({
        code: "TASK_SET_ORDER", status: 409, details: { dependencies: [{ taskUuid: extra, dependsOnUuid: tasks[2] }] },
      });
      // And a task that another one needs can't go behind that one.
      const early = await newTask({ title: "Schema", taskSetUuid: sets[0] });
      await db.taskDependency.create({ data: { taskUuid: tasks[1], dependsOnUuid: early } });
      await expect(moveTaskToSet(pam, early, sets[2])).rejects.toMatchObject({ code: "TASK_SET_ORDER", details: { dependencies: [{ taskUuid: tasks[1], dependsOnUuid: early }] } });
      expect(await moveTaskToSet(pam, early, sets[1])).toMatchObject({ moved: true });
      expect(await setOf(extra)).toBe(sets[2]);
    });

    it("refuses a move that leaves a set without tasks", async () => {
      await expect(moveTaskToSet(pam, tasks[1], sets[2])).rejects.toMatchObject({ code: "TASK_SET_EMPTY", status: 409, details: { position: 2 } });
      expect(await setOf(tasks[1])).toBe(sets[1]);
    });

    it("refuses a move into a set that is finished and merged, and allows one into an earlier set that is still open", async () => {
      // The owner changes the plan: the task ships in the first set's pull request.
      expect(await moveTaskToSet(pam, extra, sets[0])).toMatchObject({ moved: true, to: { position: 1 } });
      await moveTaskToSet(pam, extra, sets[2]);
      await editTask(tasks[0], { status: "done" });
      await recordBranch(w.person, { ideaUuid }, { repository: WEB, branch, pullRequestUrl: PR(1), status: "merged" });
      expect(await states()).toEqual(["done", "can_start", "waiting"]);
      await expect(moveTaskToSet(pam, extra, sets[0])).rejects.toMatchObject({ code: "TASK_SET_MERGED", status: 409, details: { position: 1 } });
      expect(await setOf(extra)).toBe(sets[2]);
    });

    it("refuses a set of another proposal, a set that isn't active, and a task that is in no set", async () => {
      const otherIdea = await w.newIdea();
      const otherProposal = await w.newProposal([otherIdea], { status: "approved" });
      const foreign = await db.taskSet.create({ data: { companyUuid: w.companyUuid, proposalUuid: otherProposal, position: 1, title: "Other" } });
      const requested = await db.taskSet.create({ data: { companyUuid: w.companyUuid, proposalUuid, position: 0, title: "Requested", status: "proposed" } });
      for (const uuid of [foreign.uuid, requested.uuid, MISSING]) {
        await expect(moveTaskToSet(pam, extra, uuid)).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 422 });
      }
      const design = await newTask({ title: "Draw it", isDesign: true });
      await expect(moveTaskToSet(pam, design, sets[1])).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      await expect(moveTaskToSet(pam, MISSING, sets[1])).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("chorus_update_task moves the task, returns a refusal with its code, and doesn't take a status in the same call", async () => {
      const moved = await tools(pam).call("chorus_update_task", { taskUuid: extra, taskSetUuid: sets[1], priority: "high" });
      expect(moved.isError).toBe(false);
      expect(JSON.parse(moved.text)).toMatchObject({ uuid: extra, taskSet: { moved: true, from: { position: 3 }, to: { position: 2, title: "App" } } });
      expect(await taskRow(extra)).toMatchObject({ taskSetUuid: sets[1], priority: "high" });

      const refused = await tools(homer).call("chorus_update_task", { taskUuid: extra, taskSetUuid: sets[2], priority: "low" });
      expect(refused.isError).toBe(true);
      expect(JSON.parse(refused.text)).toMatchObject({ error: { code: "FORBIDDEN" } });
      const emptied = await tools(pam).call("chorus_update_task", { taskUuid: tasks[0], taskSetUuid: sets[1] });
      expect(JSON.parse(emptied.text)).toMatchObject({ error: { code: "TASK_SET_EMPTY", position: 1 } });
      const withStatus = await tools(homer).call("chorus_update_task", { taskUuid: tasks[0], taskSetUuid: sets[1], status: "in_progress" });
      expect(withStatus).toEqual({ isError: true, text: expect.stringContaining("without status") });
      // A refusal changes nothing else of the call.
      expect(await taskRow(extra)).toMatchObject({ taskSetUuid: sets[1], priority: "high" });
      expect(await taskRow(tasks[0])).toMatchObject({ taskSetUuid: sets[0], status: "assigned" });
    });

    it("chorus_update_task says that the task was moved when another field of the same call is refused", async () => {
      const refused = await tools(pam).call("chorus_update_task", { taskUuid: extra, taskSetUuid: sets[1], ideaUuid: MISSING, priority: "high" });
      expect(refused).toEqual({ isError: true, text: expect.stringContaining('The task was moved to set 2 "App" before this; the other changes of this call were not saved.') });
      expect(await taskRow(extra)).toMatchObject({ taskSetUuid: sets[1], priority: "medium" });
      // Without a move the text is the refusal alone.
      const plain = await tools(pam).call("chorus_update_task", { taskUuid: extra, taskSetUuid: sets[1], ideaUuid: MISSING });
      expect(plain.isError).toBe(true);
      expect(plain.text).not.toContain("was moved");
    });

    it.runIf(concurrent)("doesn't move a task that starts at the same moment", async () => {
      const second = await newTask({ title: "Second", taskSetUuid: sets[0] });
      const [startedTask, move] = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => updateTask(second, { status: "in_progress" }, actor(w.person), "assigned"),
        { after: isOperation("Task", "update") }, () => moveTaskToSet(pam, second, sets[1]),
      ).finally(() => { state.db = db; });
      expect(startedTask.error).toBeUndefined();
      expect(move.error).toMatchObject({ code: "TASK_STARTED" });
      expect(await taskRow(second)).toMatchObject({ status: "in_progress", taskSetUuid: sets[0] });
    });
  });

  describe("a new dependency", () => {
    const links = () => db.taskDependency.findMany({ where: { taskUuid: { in: [...tasks, extra] } }, select: { taskUuid: true, dependsOnUuid: true } });

    it("on a task in a later set is refused; on the same set and on an earlier set it is saved", async () => {
      await expect(addTaskDependency(w.companyUuid, tasks[0], tasks[1])).rejects.toMatchObject({
        code: "TASK_SET_ORDER", status: 409, details: { dependencies: [{ taskUuid: tasks[0], dependsOnUuid: tasks[1] }] },
      });
      expect(await links()).toEqual([]);
      await addTaskDependency(w.companyUuid, extra, tasks[2]);
      await addTaskDependency(w.companyUuid, tasks[2], tasks[0]);
      expect(await links()).toHaveLength(2);
    });

    it("follows the task when it was moved", async () => {
      await moveTaskToSet(pam, extra, sets[0]);
      await expect(addTaskDependency(w.companyUuid, extra, tasks[1])).rejects.toMatchObject({ code: "TASK_SET_ORDER" });
      await addTaskDependency(w.companyUuid, tasks[1], extra);
      expect(await links()).toEqual([{ taskUuid: tasks[1], dependsOnUuid: extra }]);
    });

    it("on a task without a set, of another proposal or in a set that was only requested is saved as before", async () => {
      const design = await newTask({ title: "Draw it", isDesign: true });
      const quick = await newTask({ title: "Quick fix", proposalUuid: null });
      const otherIdea = await w.newIdea();
      const otherProposal = await w.newProposal([otherIdea], { status: "approved" });
      const other = await db.taskSet.create({ data: { companyUuid: w.companyUuid, proposalUuid: otherProposal, position: 5, title: "Other" } });
      const foreign = await newTask({ title: "Elsewhere", proposalUuid: otherProposal, taskSetUuid: other.uuid });
      for (const uuid of [design, quick, foreign]) await addTaskDependency(w.companyUuid, tasks[0], uuid);
      expect(await links()).toHaveLength(3);
    });

    it("chorus_update_task and chorus_create_tasks report the refusal and save no dependency", async () => {
      const updated = await tools(pam).call("chorus_update_task", { taskUuid: tasks[0], addDependsOn: [tasks[2]] });
      expect(JSON.parse(updated.text).warnings).toEqual([expect.stringContaining("later set")]);
      const created = await tools(pam).call("chorus_create_tasks", { projectUuid: w.projectUuid, proposalUuid, tasks: [{
        title: "Early", taskSetUuid: sets[0], acceptanceCriteriaItems: [{ description: "Works" }], dependsOnTaskUuids: [tasks[1]],
      }] });
      expect(JSON.parse(created.text).warnings).toEqual([expect.stringContaining("later set")]);
      expect(await db.taskDependency.count({ where: { dependsOnUuid: { in: tasks } } })).toBe(0);
    });
  });

  describe("a new task", () => {
    const create = (task: Record<string, unknown>, proposal = proposalUuid, auth = pam) => tools(auth).call("chorus_create_tasks", {
      projectUuid: w.projectUuid, proposalUuid: proposal, tasks: [{ title: "New", acceptanceCriteriaItems: [{ description: "Works" }], ...task }],
    });
    const count = (proposal = proposalUuid) => db.task.count({ where: { proposalUuid: proposal } });

    it("in a proposal with sets must name its set, and the whole batch is refused without it", async () => {
      const before = await count();
      const batch = await tools(pam).call("chorus_create_tasks", { projectUuid: w.projectUuid, proposalUuid, tasks: [
        { title: "With", taskSetUuid: sets[1], acceptanceCriteriaItems: [{ description: "Works" }] },
        { title: "Without", acceptanceCriteriaItems: [{ description: "Works" }] },
      ] });
      expect(batch.isError).toBe(true);
      expect(JSON.parse(batch.text)).toMatchObject({ error: { code: "TASK_SET_REQUIRED" } });
      expect(await count()).toBe(before);

      const created = await create({ taskSetUuid: sets[1] });
      expect(created.isError).toBe(false);
      const [{ uuid }] = JSON.parse(created.text).tasks;
      expect(await setOf(uuid)).toBe(sets[1]);
    });

    it("a batch loads the proposal's sets once, and a second task of the batch is still checked", async () => {
      const item = (title: string, taskSetUuid = sets[1]) => ({ title, taskSetUuid, acceptanceCriteriaItems: [{ description: "Works" }] });
      /**
       * How often the call reads the records of the idea's branches, which only loading the sets does here. The refresh that
       * the call starts for the proposal's sets reads them too, at its own time, so it is held back and only counted.
       */
      const recordReads = async (items: object[]) => {
        const models: string[] = [];
        state.db = db.$extends({ query: { $allOperations: ({ model, args, query }) => { models.push(model ?? "raw"); return query(args); } } });
        refresh.held = [];
        try {
          expect((await tools(pam).call("chorus_create_tasks", { projectUuid: w.projectUuid, proposalUuid, tasks: items })).isError).toBe(false);
          expect(refresh.held).toEqual([proposalUuid]);
        } finally { state.db = db; refresh.held = null; }
        return models.filter((model) => model === "IdeaBranch").length;
      };
      const one = await recordReads([item("One")]);
      expect(one).toBeGreaterThan(0);
      expect(await recordReads([item("Two"), item("Three", sets[2]), item("Four")])).toBe(one);

      const refused = await tools(pam).call("chorus_create_tasks", { projectUuid: w.projectUuid, proposalUuid, tasks: [item("Five"), item("Six", MISSING)] });
      expect(JSON.parse(refused.text)).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
      expect(await db.task.count({ where: { proposalUuid, title: { in: ["Five", "Six"] } } })).toBe(0);
    });

    it("a design task names no set and is in none", async () => {
      const created = await create({ isDesign: true });
      const [{ uuid }] = JSON.parse(created.text).tasks;
      expect(await taskRow(uuid)).toMatchObject({ isDesign: true, taskSetUuid: null });
      expect(JSON.parse((await create({ isDesign: true, taskSetUuid: sets[0] })).text)).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    });

    it("can't name a set of another proposal, a set that is finished and merged, or a set in a proposal without sets", async () => {
      const otherIdea = await w.newIdea();
      const plain = await w.newProposal([otherIdea], { status: "approved" });
      expect(JSON.parse((await create({ taskSetUuid: sets[0] }, plain)).text)).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
      expect((await create({}, plain)).isError).toBe(false);
      expect(JSON.parse((await create({ taskSetUuid: MISSING })).text)).toMatchObject({ error: { code: "VALIDATION_ERROR" } });

      await editTask(tasks[0], { status: "done" });
      await recordBranch(w.person, { ideaUuid }, { repository: WEB, branch, pullRequestUrl: PR(1), status: "merged" });
      expect(JSON.parse((await create({ taskSetUuid: sets[0] })).text)).toMatchObject({ error: { code: "TASK_SET_MERGED", position: 1 } });
      expect(await count(plain)).toBe(1);
    });

    it("the last set takes a new task also when it is finished and merged, with a pull request of its own; an earlier merged set still refuses", async () => {
      for (const uuid of [...tasks, extra]) await editTask(uuid, { status: "done" });
      for (const position of [1, 2, 3]) {
        await recordBranch(w.person, { ideaUuid }, { repository: WEB, branch: setBranchName(branch, position), pullRequestUrl: PR(position), status: "merged" });
      }
      expect(await states()).toEqual(["done", "done", "done"]);
      const before = await count();
      for (const position of [1, 2]) {
        expect(JSON.parse((await create({ taskSetUuid: sets[position - 1] })).text)).toMatchObject({ error: { code: "TASK_SET_MERGED", position } });
      }
      expect(await count()).toBe(before);

      const created = await create({ taskSetUuid: sets[2] });
      expect(created.isError).toBe(false);
      const [{ uuid }] = JSON.parse(created.text).tasks;
      expect(await setOf(uuid)).toBe(sets[2]);
      // Open again: its other tasks have started, so it is in progress and waits for nothing.
      expect(await states()).toEqual(["done", "done", "in_progress"]);
      // The set's branch is merged, so the task doesn't go there: it gets a pull request of its own, as in a proposal without sets.
      expect(await getTaskDelivery(w.companyUuid, uuid)).toMatchObject({
        mode: "idea_branch",
        repositories: [{ repository: WEB, target: "own_pr", pullRequestUrl: PR(3), status: "merged" }],
        taskSet: { position: 3, waiting: false },
      });
      // The set is open again, so a second follow-up task goes there too, and the earlier sets still refuse.
      expect((await create({ taskSetUuid: sets[2] })).isError).toBe(false);
      expect(JSON.parse((await create({ taskSetUuid: sets[1] })).text)).toMatchObject({ error: { code: "TASK_SET_MERGED", position: 2 } });
    });

    it("a quick task is created as before", async () => {
      const created = await tools(homer).call("chorus_create_tasks", { projectUuid: w.projectUuid, tasks: [{ title: "Quick", acceptanceCriteriaItems: [{ description: "Works" }] }] });
      expect(created.isError).toBe(false);
    });
  });

  describe("asking for a new set", () => {
    const pendingRequests = async () => (await getPendingActions(w.person as never)).items.filter(({ type }) => type === "approval_requested");

    it("saves the requested set together with one approval request in the Pending list, and changes no task", async () => {
      const allTasks = () => db.task.findMany({ where: { proposalUuid }, orderBy: { id: "asc" } });
      const before = await allTasks();
      const { taskSet, request, existing } = await ask();
      expect(existing).toBe(false);
      expect(taskSet).toEqual({
        uuid: expect.any(String), status: "proposed", position: null, title: "Charts", reason: WHY, taskUuids: [extra], approvalRequestUuid: request.uuid,
      });
      expect(request).toMatchObject({
        targetType: "idea", targetUuid: ideaUuid, status: "open", createdByUuid: pam.actorUuid,
        question: 'Add the set "Charts" to the proposal "CSV export in three steps"?',
        options: [{ id: "approve", label: "Approve" }, { id: "decline", label: "Decline" }],
        addressees: [{ type: "user", uuid: w.person.actorUuid }], reference: TASK_SET_REFERENCE,
      });
      expect(request.details).toContain(WHY);
      expect(request.details).toContain("- Write the guide");
      expect(await requests()).toHaveLength(1);
      expect(await pendingRequests()).toMatchObject([{ entity: { type: "idea", uuid: ideaUuid }, request: { uuid: request.uuid } }]);

      // Every field of every task, with the time of its last change.
      expect(await allTasks()).toEqual(before);
      expect(await setOf(extra)).toBe(sets[2]);
      expect(await states()).toEqual(["can_start", "waiting", "waiting"]);
      expect(await moves(extra)).toEqual([]);
      // The agent reads what it asked for.
      expect((await listTaskSets(w.companyUuid, proposalUuid)).map(({ status, position, taskUuids }) => [status, position, taskUuids])).toEqual([
        ["active", 1, [tasks[0]]], ["active", 2, [tasks[1]]], ["active", 3, [tasks[2], extra]], ["proposed", null, [extra]],
      ]);
    });

    it("asking the same again returns the open request and its set", async () => {
      const first = await ask();
      const again = await ask({ taskUuids: [tasks[2]] });
      expect(again).toMatchObject({ existing: true, request: { uuid: first.request.uuid }, taskSet: { uuid: first.taskSet.uuid, taskUuids: [extra] } });
      expect(await requests()).toHaveLength(1);
      expect(await requestedSets()).toHaveLength(1);
    });

    it("saves neither when the set is refused", async () => {
      const started = await newTask({ title: "Started", taskSetUuid: sets[2], status: "in_progress" });
      const design = await newTask({ title: "Draw it", isDesign: true });
      const foreign = await newTask({ title: "Elsewhere", proposalUuid: null });
      await db.taskDependency.create({ data: { taskUuid: tasks[2], dependsOnUuid: extra } });
      const refusals: [Partial<Parameters<typeof requestTaskSet>[1]>, string][] = [
        [{ taskUuids: [started] }, "TASK_STARTED"],
        [{ taskUuids: [design] }, "VALIDATION_ERROR"],
        [{ taskUuids: [foreign] }, "VALIDATION_ERROR"],
        [{ taskUuids: [MISSING] }, "VALIDATION_ERROR"],
        // The docs task stays in set 3 and needs the guide.
        [{ taskUuids: [extra] }, "TASK_SET_ORDER"],
        [{ taskUuids: [tasks[1]] }, "TASK_SET_EMPTY"],
        [{ taskUuids: [] }, "VALIDATION_ERROR"],
        [{ title: " " }, "VALIDATION_ERROR"],
        [{ title: "x".repeat(81) }, "VALIDATION_ERROR"],
        [{ reason: "" }, "VALIDATION_ERROR"],
        [{ reason: "x".repeat(201) }, "VALIDATION_ERROR"],
        [{ proposalUuid: MISSING }, "NOT_FOUND"],
      ];
      for (const [over, code] of refusals) await expect(ask(over), JSON.stringify(over)).rejects.toMatchObject({ code });
      expect(await requests()).toEqual([]);
      expect(await requestedSets()).toEqual([]);
    });

    it("saves no set when the approval request can't be raised", async () => {
      for (let index = 0; index < 10; index++) {
        await createRequest({
          companyUuid: w.companyUuid, actor: { type: "agent", uuid: homer.actorUuid }, targetType: "idea", targetUuid: ideaUuid,
          question: `Question ${index}`, options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
        });
      }
      await expect(ask()).rejects.toMatchObject({ code: "TOO_MANY_OPEN" });
      expect(await requestedSets()).toEqual([]);
    });

    it("refuses an open request with the same question that asks for no set", async () => {
      await createRequest({
        companyUuid: w.companyUuid, actor: { type: "agent", uuid: pam.actorUuid }, targetType: "idea", targetUuid: ideaUuid,
        question: 'Add the set "Charts" to the proposal "CSV export in three steps"?', options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
      });
      await expect(ask()).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
      expect(await requests()).toHaveLength(1);
      expect(await requestedSets()).toEqual([]);
    });

    it("revoking the proposal withdraws the open request with the set, so nobody answers a request that changes nothing", async () => {
      const { request } = await ask();
      const answered = await ask({ title: "Reports", taskUuids: [tasks[2]] });
      await answer(answered.request.uuid, "decline");
      bus.emitChange.mockClear();
      await revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid, "Plan again", w.person);

      expect(await db.taskSet.count({ where: { proposalUuid } })).toBe(0);
      expect(await requests()).toMatchObject([
        { uuid: request.uuid, status: "withdrawn", withdrawnAt: expect.any(Date) },
        // A request that was answered keeps its answer.
        { uuid: answered.request.uuid, status: "answered", answeredByUuid: w.person.actorUuid, withdrawnAt: null },
      ]);
      expect(await pendingRequests()).toEqual([]);
      await expect(answer(request.uuid)).rejects.toMatchObject({ code: "ALREADY_CLOSED" });
      // The idea's page reads the requests again.
      expect(bus.emitChange).toHaveBeenCalledWith(expect.objectContaining({ entityType: "idea", entityUuid: ideaUuid, action: "updated" }));
    });

    it("revoking a proposal that asked for no set tells the idea's page nothing", async () => {
      await revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid, "Plan again", w.person);
      expect(await db.taskSet.count({ where: { proposalUuid } })).toBe(0);
      expect(bus.emitChange).not.toHaveBeenCalledWith(expect.objectContaining({ entityType: "idea" }));
    });

    it("deleting the agent that asked withdraws its request and declines the set", async () => {
      const { request, taskSet } = await ask();
      const before = await taskRow(extra);
      expect(await deleteAgent(w.person as never, pam.actorUuid)).not.toBeNull();
      expect(await requests()).toMatchObject([{ uuid: request.uuid, status: "withdrawn" }]);
      expect(await db.taskSet.findUniqueOrThrow({ where: { uuid: taskSet.uuid } })).toMatchObject({ status: "declined" });
      // The sets that are in use stay.
      expect(await db.taskSet.count({ where: { proposalUuid, status: "active" } })).toBe(3);
      expect(await taskRow(extra)).toEqual(before);
    });

    it("only the agent that the idea is assigned to can ask", async () => {
      for (const auth of [homer, await adminAgent(w), w.person]) await expect(ask({}, auth)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
      await ownedBy(ideaUuid, "user", w.person.actorUuid);
      await expect(ask()).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await requests()).toEqual([]);
    });

    it("is refused when the idea is in another project than the proposal, where no set waits", async () => {
      await db.idea.update({ where: { uuid: ideaUuid }, data: { projectUuid: await w.newProject("elsewhere") } });
      await expect(ask()).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("feature branch") });
      expect(await requests()).toEqual([]);
      expect(await requestedSets()).toEqual([]);
    });

    it("is refused for an idea without its own branch, a proposal that isn't approved, another proposal with sets, and an eleventh set", async () => {
      const second = await w.newProposal([ideaUuid], { status: "approved" });
      const task = await newTask({ proposalUuid: second });
      await newTask({ proposalUuid: second });
      await expect(ask({ proposalUuid: second, taskUuids: [task] })).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("Another proposal") });

      await db.proposal.update({ where: { uuid: proposalUuid }, data: { status: "pending" } });
      await expect(ask()).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("approved") });
      await db.proposal.update({ where: { uuid: proposalUuid }, data: { status: "approved" } });

      await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: false } });
      await expect(ask()).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("feature branch") });
      await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: true } });

      for (let position = 4; position <= 10; position++) {
        const { uuid } = await db.taskSet.create({ data: { companyUuid: w.companyUuid, proposalUuid, position, title: `Set ${position}`, reason: WHY } });
        await newTask({ taskSetUuid: uuid });
      }
      await expect(ask()).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("10 sets") });
      expect(await requests()).toEqual([]);
    });

    it("chorus_pm_request_task_set asks and returns a refusal with its code; an agent without proposal:write has no such tool", async () => {
      expect(tools(homer).names).not.toContain("chorus_pm_request_task_set");
      const input = { proposalUuid, title: "Charts", reason: WHY, taskUuids: [extra] };
      const asked = await tools(pam).call("chorus_pm_request_task_set", input);
      expect(asked.isError).toBe(false);
      expect(JSON.parse(asked.text)).toMatchObject({ existing: false, taskSet: { status: "proposed", taskUuids: [extra] }, request: { status: "open", reference: TASK_SET_REFERENCE } });
      const refused = await tools(pam).call("chorus_pm_request_task_set", { ...input, title: "Everything", taskUuids: [tasks[1]] });
      expect(refused.isError).toBe(true);
      expect(JSON.parse(refused.text)).toMatchObject({ error: { code: "TASK_SET_EMPTY", position: 2 } });
    });
  });

  describe("the answer", () => {
    const proposalView = async () => JSON.parse((await tools(pam).call("chorus_get_proposal", { proposalUuid })).text);

    it("approving makes the set active as the last one and moves its tasks, and the agent reads the result with chorus_get_proposal", async () => {
      const { request, taskSet } = await ask();
      await answer(request.uuid);
      expect(await db.taskSet.findUniqueOrThrow({ where: { uuid: taskSet.uuid } })).toMatchObject({ status: "active", position: 4, title: "Charts", reason: WHY, plannedTaskUuids: null });
      expect(await setOf(extra)).toBe(taskSet.uuid);
      expect(await moves(extra)).toMatchObject([{
        actorType: "user", actorUuid: w.person.actorUuid,
        value: { from: { uuid: sets[2], position: 3, title: "Docs" }, to: { uuid: taskSet.uuid, position: 4, title: "Charts" } },
      }]);
      expect(await states()).toEqual(["can_start", "waiting", "waiting", "waiting"]);
      expect(bus.emitChange).toHaveBeenCalledWith(expect.objectContaining({ entityType: "task", entityUuid: extra, action: "updated" }));

      expect((await proposalView()).taskSets).toEqual([
        expect.objectContaining({ status: "active", position: 1 }), expect.objectContaining({ status: "active", position: 2 }),
        expect.objectContaining({ status: "active", position: 3, taskUuids: [tasks[2]] }),
        { uuid: taskSet.uuid, status: "active", position: 4, title: "Charts", reason: WHY, taskUuids: [extra], approvalRequestUuid: request.uuid },
      ]);
      // The message that wakes the agent says where the result is.
      const [notice] = await db.notification.findMany({ where: { companyUuid: w.companyUuid, recipientUuid: pam.actorUuid } });
      expect(notice.message).toContain(`Reference: ${TASK_SET_REFERENCE}`);
    });

    it("a task that started in the meantime stays where it was", async () => {
      const third = await newTask({ title: "Translate", taskSetUuid: sets[2] });
      const { request, taskSet } = await ask({ taskUuids: [extra, third] });
      await editTask(third, { status: "in_progress" });
      await answer(request.uuid);
      expect(await setOf(extra)).toBe(taskSet.uuid);
      expect(await setOf(third)).toBe(sets[2]);
      expect(await moves(third)).toEqual([]);
      expect((await proposalView()).taskSets[3]).toMatchObject({ status: "active", taskUuids: [extra] });
    });

    it("declines the set when every task has started, or when the rules no longer hold", async () => {
      const first = await ask();
      await editTask(extra, { status: "in_progress" });
      await answer(first.request.uuid);
      expect(await requestedSets()).toMatchObject([{ uuid: first.taskSet.uuid, status: "declined", plannedTaskUuids: [extra] }]);
      expect(await requests()).toMatchObject([{ status: "answered", selectedOptionId: "approve" }]);

      await editTask(extra, { status: "assigned" });
      const second = await ask({ title: "Guides" });
      // Allowed today, inside one set. With the guide in a later set it would point forward.
      await addTaskDependency(w.companyUuid, tasks[2], extra);
      await answer(second.request.uuid);
      expect((await requestedSets()).map(({ status }) => status)).toEqual(["declined", "declined"]);
      expect(await setOf(extra)).toBe(sets[2]);
      expect(await states()).toHaveLength(3);
      expect((await proposalView()).taskSets[4]).toMatchObject({ status: "declined", position: null, title: "Guides", taskUuids: [extra] });
    });

    it("declining and withdrawing leave every task where it was", async () => {
      const first = await ask();
      await answer(first.request.uuid, "decline");
      const second = await ask({ title: "Guides" });
      await withdrawRequest({ companyUuid: w.companyUuid, actor: { type: "agent", uuid: pam.actorUuid }, requestUuid: second.request.uuid });
      expect((await requestedSets()).map(({ status }) => status)).toEqual(["declined", "declined"]);
      expect((await requests()).map(({ status }) => status)).toEqual(["answered", "withdrawn"]);
      expect(await setOf(extra)).toBe(sets[2]);
      expect(await moves(extra)).toEqual([]);
      expect(await states()).toEqual(["can_start", "waiting", "waiting"]);
      // A closed request can't be answered again, so a declined set stays declined.
      await expect(answer(first.request.uuid)).rejects.toMatchObject({ code: "ALREADY_CLOSED" });
    });

    it("two requested sets are each given the next position when they are approved", async () => {
      const third = await newTask({ title: "Translate", taskSetUuid: sets[2] });
      const first = await ask();
      const second = await ask({ title: "Languages", taskUuids: [third] });
      await answer(second.request.uuid);
      await answer(first.request.uuid);
      expect((await listTaskSets(w.companyUuid, proposalUuid)).map(({ title, position, taskUuids }) => [title, position, taskUuids]).slice(3))
        .toEqual([["Languages", 4, [third]], ["Charts", 5, [extra]]]);
    });

    it("an answer that can't be saved changes neither the request, the set nor the tasks", async () => {
      const { request, taskSet } = await ask();
      const real = activityService.createActivityInTx;
      vi.spyOn(activityService, "createActivityInTx").mockImplementation(async (tx, params) => {
        if (params.action === "task_set_changed") throw new Error("Unwritable");
        return real(tx, params);
      });
      await expect(answer(request.uuid)).rejects.toThrow("Unwritable");
      expect(await requests()).toMatchObject([{ status: "open" }]);
      expect(await db.taskSet.findUniqueOrThrow({ where: { uuid: taskSet.uuid } })).toMatchObject({ status: "proposed", position: 0 });
      expect(await setOf(extra)).toBe(sets[2]);
      vi.restoreAllMocks();
      await answer(request.uuid);
      expect(await setOf(extra)).toBe(taskSet.uuid);
    });

    it("answering any other approval request changes no set", async () => {
      const { taskSet } = await ask();
      const { request: other } = await createRequest({
        companyUuid: w.companyUuid, actor: { type: "agent", uuid: pam.actorUuid }, targetType: "idea", targetUuid: ideaUuid,
        question: "Merge the first pull request?", options: [{ id: "approve", label: "Approve" }, { id: "decline", label: "Decline" }],
      });
      await answer(other.uuid);
      expect(await db.taskSet.findUniqueOrThrow({ where: { uuid: taskSet.uuid } })).toMatchObject({ status: "proposed" });
      expect(await setOf(extra)).toBe(sets[2]);
      expect(await states()).toHaveLength(3);
      expect(await db.activity.count({ where: { companyUuid: w.companyUuid, action: "task_set_changed" } })).toBe(0);
    });

    it.runIf(concurrent)("leaves a task that starts at the same moment in its set", async () => {
      const first = await newTask({ title: "Second", taskSetUuid: sets[0] });
      const { request, taskSet } = await ask({ taskUuids: [first] });
      const [startedTask, answered] = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => updateTask(first, { status: "in_progress" }, actor(w.person), "assigned"),
        { after: isOperation("Task", "update") }, () => answer(request.uuid),
      ).finally(() => { state.db = db; });
      expect(startedTask.error).toBeUndefined();
      expect(answered.error).toBeUndefined();
      expect(await taskRow(first)).toMatchObject({ status: "in_progress", taskSetUuid: sets[0] });
      expect(await db.taskSet.findUniqueOrThrow({ where: { uuid: taskSet.uuid } })).toMatchObject({ status: "declined" });
    });
  });

  describe("a proposal that had no sets", () => {
    let otherIdea: string;
    let plain: string;
    /** Two tasks that stay, one that moves and a design task. */
    let stay: string[];
    let move: string;
    let design: string;

    beforeEach(async () => {
      otherIdea = await w.newIdea({ title: "Import" });
      await db.idea.update({ where: { uuid: otherIdea }, data: { useFeatureBranch: true, assigneeType: "agent", assigneeUuid: pam.actorUuid } });
      plain = await w.newProposal([otherIdea], { status: "approved", title: "Import files" });
      stay = [await newTask({ title: "Parser", proposalUuid: plain, status: "done" }), await newTask({ title: "Screen", proposalUuid: plain })];
      move = await newTask({ title: "Publish", proposalUuid: plain });
      design = await newTask({ title: "Draw it", proposalUuid: plain, isDesign: true });
    });
    const askPlain = (taskUuids = [move]) => ask({ proposalUuid: plain, title: "After the release", taskUuids });

    it("asking changes nothing, and can't take every task", async () => {
      await expect(askPlain([stay[1], move])).resolves.toMatchObject({ taskSet: { taskUuids: [stay[1], move] } });
      await withdrawRequest({ companyUuid: w.companyUuid, actor: { type: "agent", uuid: pam.actorUuid }, requestUuid: (await requests())[0].uuid });
      await editTask(stay[0], { status: "assigned" });
      await expect(askPlain([...stay, move])).rejects.toMatchObject({ code: "TASK_SET_EMPTY", details: { position: 1 } });
      await editTask(stay[0], { status: "done" });
      const { request, taskSet } = await askPlain();
      expect(taskSet).toMatchObject({ status: "proposed", position: null, taskUuids: [move] });
      expect(request.details).toContain("its other tasks become set 1");
      expect(await db.taskSet.count({ where: { proposalUuid: plain, status: "active" } })).toBe(0);
      for (const uuid of [...stay, move]) expect(await setOf(uuid)).toBeNull();
      // A new task still needs no set.
      const created = await tools(pam).call("chorus_create_tasks", { projectUuid: w.projectUuid, proposalUuid: plain, tasks: [{ title: "New", acceptanceCriteriaItems: [{ description: "Works" }] }] });
      expect(created.isError).toBe(false);
    });

    it("approving makes the existing tasks set 1, and their pull requests hold back the new set", async () => {
      const before = (await taskRow(stay[0])).updatedAt;
      const { request, taskSet } = await askPlain();
      await answer(request.uuid);
      const [first, second] = await listTaskSets(w.companyUuid, plain);
      expect(first).toMatchObject({ status: "active", position: 1, title: "Import files", reason: null, taskUuids: stay, approvalRequestUuid: null });
      expect(second).toEqual({ uuid: taskSet.uuid, status: "active", position: 2, title: "After the release", reason: WHY, taskUuids: [move], approvalRequestUuid: request.uuid });
      expect(await setOf(design)).toBeNull();
      // A finished task isn't touched as if somebody had edited it.
      expect((await taskRow(stay[0])).updatedAt).toEqual(before);
      expect(await moves(move)).toMatchObject([{ value: { from: { uuid: first.uuid, position: 1 }, to: { uuid: taskSet.uuid, position: 2 } } }]);
      expect(await moves(stay[1])).toEqual([]);

      const waitsFor = async () => {
        const { state: now, waitingFor } = (await evaluateSets(state.db as never, plain))[1];
        return { now, tasks: waitingFor.tasks.map(({ title }) => title), pullRequests: waitingFor.pullRequests.map(({ number, status }) => [number, status]) };
      };
      expect(await waitsFor()).toEqual({ now: "waiting", tasks: ["Screen"], pullRequests: [] });
      await expect(updateTask(move, { status: "in_progress" }, actor(w.person), "assigned")).rejects.toMatchObject({ code: "TASK_SET_WAITING" });
      // The pull request of the idea's branch belongs to the first set.
      const ideaBranch = suggestBranchName(otherIdea, "Import");
      await recordBranch(w.person, { ideaUuid: otherIdea }, { repository: WEB, branch: ideaBranch, pullRequestUrl: PR(5), status: "open" });
      await editTask(stay[1], { status: "done" });
      expect(await waitsFor()).toEqual({ now: "waiting", tasks: [], pullRequests: [[5, "open"]] });
      await recordBranch(w.person, { ideaUuid: otherIdea }, { repository: WEB, branch: ideaBranch, status: "merged" });
      expect(await waitsFor()).toEqual({ now: "can_start", tasks: [], pullRequests: [] });
      await updateTask(move, { status: "in_progress" }, actor(w.person), "assigned");

      // From now on a new task names its set.
      const created = await tools(pam).call("chorus_create_tasks", { projectUuid: w.projectUuid, proposalUuid: plain, tasks: [{ title: "New", acceptanceCriteriaItems: [{ description: "Works" }] }] });
      expect(JSON.parse(created.text)).toMatchObject({ error: { code: "TASK_SET_REQUIRED" } });
    });

    it("declining leaves the proposal without sets", async () => {
      const { request } = await askPlain();
      await answer(request.uuid, "decline");
      expect(await db.taskSet.findMany({ where: { proposalUuid: plain } })).toMatchObject([{ status: "declined" }]);
      for (const uuid of [...stay, move]) expect(await setOf(uuid)).toBeNull();
      expect(await states(plain)).toEqual([]);
    });

    it.runIf(concurrent)("two answers at the same moment give only one proposal of the idea sets", async () => {
      const rival = await w.newProposal([otherIdea], { status: "approved", title: "Import folders" });
      await newTask({ title: "Folders", proposalUuid: rival });
      const late = await newTask({ title: "Watch folders", proposalUuid: rival });
      const first = await askPlain();
      const second = await ask({ proposalUuid: rival, title: "After the release", taskUuids: [late] });
      const [one, two] = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => answer(first.request.uuid),
        // The first answer has checked the other proposal and made its set active, and hasn't committed.
        { after: isOperation("TaskSet", "update") }, () => answer(second.request.uuid),
      ).finally(() => { state.db = db; });
      expect(one.error).toBeUndefined();
      expect(two.error).toBeUndefined();
      expect((await db.taskSet.findMany({ where: { proposalUuid: plain }, orderBy: { position: "asc" } })).map(({ status }) => status)).toEqual(["active", "active"]);
      expect(await db.taskSet.findMany({ where: { proposalUuid: rival } })).toMatchObject([{ uuid: second.taskSet.uuid, status: "declined" }]);
      expect(await setOf(late)).toBeNull();
    });

    it.runIf(concurrent)("the first approval doesn't wait in a circle with the deletion of an agent that has tasks of the proposal", async () => {
      // The deletion releases the agent's tasks by uuid. The one that stays comes first, the one that moves second.
      const [low, high] = [randomUUID(), randomUUID()].sort();
      const lisa = await w.newAgent("Lisa", ["developer_agent"]);
      const mine = { proposalUuid: plain, assigneeUuid: lisa.actorUuid };
      await newTask({ ...mine, uuid: low, title: "Stays" });
      await newTask({ ...mine, uuid: high, title: "Moves" });
      const { request, taskSet } = await askPlain([high]);
      const [deleted, answered] = await overlapCalls(
        db, APP, (client) => { state.db = client; }, () => deleteAgent(w.person as never, lisa.actorUuid),
        // The deletion has released the task that stays and not yet the one that moves.
        { after: isOperation("Task", "update") }, () => answer(request.uuid),
      ).finally(() => { state.db = db; });
      expect(deleted.error).toBeUndefined();
      expect(answered.error).toBeUndefined();
      expect(await taskRow(high)).toMatchObject({ taskSetUuid: taskSet.uuid, status: "open", assigneeUuid: null });
      expect(await taskRow(low)).toMatchObject({ taskSetUuid: expect.any(String), status: "open", assigneeUuid: null });
      expect(await setOf(low)).not.toBe(taskSet.uuid);
    });

    describe("for an idea that uses its own branch only because its project says so", () => {
      const choice = async () => {
        const { useFeatureBranch, useFeatureBranchSetByType } = await db.idea.findUniqueOrThrow({ where: { uuid: otherIdea } });
        return [useFeatureBranch, useFeatureBranchSetByType];
      };
      beforeEach(async () => {
        await db.project.update({ where: { uuid: w.projectUuid }, data: { featureBranchPerIdea: true } });
        await db.idea.update({ where: { uuid: otherIdea }, data: { useFeatureBranch: null } });
      });

      it("approving the first set saves the choice as the choice of the person who answered; declining saves none", async () => {
        await answer((await askPlain()).request.uuid, "decline");
        expect(await choice()).toEqual([null, null]);
        await answer((await askPlain()).request.uuid);
        expect(await choice()).toEqual([true, "user"]);
        // The first set holds a finished task and an open one.
        expect(await states(plain)).toEqual(["in_progress", "waiting"]);
      });

      it.runIf(concurrent)("two approvals at the same moment don't wait for each other in a circle", async () => {
        const first = await askPlain();
        const second = await ask({ proposalUuid: plain, title: "Later still", taskUuids: [stay[1]] });
        const [one, two] = await overlapCalls(
          db, APP, (client) => { state.db = client; }, () => answer(first.request.uuid),
          // The first answer is about to save the idea's choice.
          { before: isOperation("Idea", "updateMany") }, () => answer(second.request.uuid),
        ).finally(() => { state.db = db; });
        expect(one.error).toBeUndefined();
        expect(two.error).toBeUndefined();
        expect(await choice()).toEqual([true, "user"]);
        expect((await listTaskSets(w.companyUuid, plain)).map(({ status, position }) => [status, position])).toEqual([["active", 1], ["active", 2], ["active", 3]]);
      });
    });

    it("is declined when another proposal of the idea got sets before the answer", async () => {
      const { request } = await askPlain();
      const rival = await w.newProposal([otherIdea], { status: "approved" });
      await db.taskSet.create({ data: { companyUuid: w.companyUuid, proposalUuid: rival, position: 1, title: "Rival" } });
      await answer(request.uuid);
      expect(await db.taskSet.findMany({ where: { proposalUuid: plain } })).toMatchObject([{ status: "declined" }]);
      expect(await setOf(move)).toBeNull();
    });
  });
});
