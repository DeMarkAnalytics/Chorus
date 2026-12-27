// What happens to a task, and to what its owner left open on it, when the owner is deleted or changes during a call.
// Needs several real connections, which the in-memory database cannot give.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext, AuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<object>(), getAuthContext: async () => state.auth }));
vi.mock("@/lib/auth-server", async (original) => ({ ...await original<object>(), getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { reopenTaskFromPending } from "@/app/(dashboard)/pending/actions";
import { moveTaskToColumnAction } from "@/app/(dashboard)/projects/[uuid]/tasks/actions";
import { PATCH as patchTask } from "@/app/api/tasks/[uuid]/route";
import { registerAdminTools } from "@/mcp/tools/admin";
import { releaseTaskAction, updateTaskStatusAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { POST as releaseRoute } from "@/app/api/tasks/[uuid]/release/route";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { deleteAgent } from "@/services/agent.service";
import { answerRequest, createRequest } from "@/services/approval-request.service";
import { claimTask, claimTaskWithAssignmentActivity, updateTask } from "@/services/task.service";
import { handoffTask } from "@/services/task-handoff.service";
import {
  callRoute, createWorld, isOperation, lockOf, mcpTools, overlapCalls, pauseAtQuery, startPostgresDatabase, type PausePoint, type World,
} from "../design-plugins/__tests__/design-database-kit";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `task-owner-race-${process.pid}`;

const OK = { value: expect.anything() };
const NO_AGENT = { error: { code: "NOT_FOUND", status: 404, message: "Agent not found" } };

describe.skipIf(!databaseUrl)("a task whose owner is deleted or changes", { timeout: 30_000 }, () => {
  let backend: Awaited<ReturnType<typeof startPostgresDatabase>>;
  let db: PrismaClient;
  let w: World;
  let homer: AgentAuthContext;
  let riker: AgentAuthContext;

  beforeAll(async () => {
    backend = await startPostgresDatabase(databaseUrl!, "task_owner_race", APP);
    db = backend.db;
  }, 60_000);
  afterAll(async () => { await backend?.stop(); }, 60_000);
  beforeEach(async () => {
    state.db = db;
    w = await createWorld(db);
    homer = await w.newAgent("Homer", ["developer_agent"]);
    riker = await w.newAgent("Riker", ["developer_agent"]);
  });

  const overlap = (first: () => Promise<unknown>, at: PausePoint, second: () => Promise<unknown>) =>
    overlapCalls(db, APP, (client) => { state.db = client; }, first, at, second);

  const instanceOf = async (agent: AgentAuthContext) =>
    (await db.agentInstance.create({ data: { companyUuid: w.companyUuid, agentUuid: agent.actorUuid, host: "host", cwd: "/work" } })).uuid;
  const ownedBy = (agent: AgentAuthContext) => ({ assigneeType: "agent", assigneeUuid: agent.actorUuid });
  const newTask = async (status: string, owner: object = {}, over: { ideaUuid?: string } = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Build", status, createdByUuid: w.person.actorUuid, ...owner, ...over,
  } })).uuid;
  const askFor = (taskUuid: string, agent: AgentAuthContext) => createRequest({
    companyUuid: w.companyUuid, actor: { type: "agent", uuid: agent.actorUuid }, targetType: "task", targetUuid: taskUuid,
    question: "Merge it?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
  });
  /** An open question round and an open approval request that the agent has on the task. */
  const askBoth = async (taskUuid: string, agent: AgentAuthContext) => {
    const round = await db.questionRound.create({ data: {
      companyUuid: w.companyUuid, targetType: "task", targetUuid: taskUuid, roundNumber: 1, createdByType: "agent", createdByUuid: agent.actorUuid,
    } });
    const { request } = await askFor(taskUuid, agent);
    return { round: round.uuid, request: request.uuid };
  };
  const asked = async ({ round, request }: { round: string; request: string }) => Promise.all([
    db.questionRound.findUniqueOrThrow({ where: { uuid: round } }), db.approvalRequest.findUniqueOrThrow({ where: { uuid: request } }),
  ]);
  const withdrawnFrom = (agent: AgentAuthContext) =>
    Array.from({ length: 2 }, () => ({ status: "withdrawn", withdrawnAt: expect.any(Date), createdByUuid: agent.actorUuid }));
  const openFor = (agent: AgentAuthContext) => [
    { status: "pending_answers", withdrawnAt: null, createdByUuid: agent.actorUuid }, { status: "open", withdrawnAt: null, createdByUuid: agent.actorUuid },
  ];
  const taskRow = (uuid: string) => db.task.findUniqueOrThrow({ where: { uuid } });
  const remove = (agent: AgentAuthContext) => () => deleteAgent(w.person, agent.actorUuid);
  const claim = (taskUuid: string, agent: AgentAuthContext, instanceUuid?: string) => () =>
    claimTask({ companyUuid: w.companyUuid, taskUuid, ...ownedBy(agent), instanceUuid });
  const handOff = (taskUuid: string, agent: AgentAuthContext, instanceUuid?: string) => () => handoffTask({
    companyUuid: w.companyUuid, taskUuid, agentUuid: agent.actorUuid, instanceUuid, reason: "Take over", actor: { type: "user", uuid: w.person.actorUuid }, auth: w.person,
  });
  /** Deletes the agents as a deletion did before it withdrew their requests on every item. */
  const removeAsBefore = async (...agents: AgentAuthContext[]) => {
    const createdByUuid = { in: agents.map((agent) => agent.actorUuid) };
    const open = await db.approvalRequest.findMany({ where: { createdByUuid, status: "open" }, select: { uuid: true } });
    for (const agent of agents) await remove(agent)();
    await db.approvalRequest.updateMany({ where: { uuid: { in: open.map((r) => r.uuid) } }, data: { status: "open", withdrawnAt: null } });
  };
  const taskLock = lockOf("Task");

  describe("the deletion of its owner", () => {
    it.each([
      { status: "assigned", pinned: false }, { status: "in_progress", pinned: false },
      { status: "assigned", pinned: true }, { status: "in_progress", pinned: true },
    ])("withdraws what the owner has open on a task that is $status (pinned to an instance: $pinned), and the next owner submits", async ({ status, pinned }) => {
      const owner = pinned ? { assigneeType: "agent_instance", assigneeUuid: await instanceOf(homer) } : ownedBy(homer);
      const tasks = [await newTask(status, owner), await newTask(status, owner)];
      const questions = [await askBoth(tasks[0], homer), await askBoth(tasks[1], homer)];

      await remove(homer)();

      for (const each of questions) expect(await asked(each)).toMatchObject(withdrawnFrom(homer));
      for (const targetUuid of tasks) {
        expect(await db.activity.findMany({ where: { targetUuid, action: "released" } })).toMatchObject([{
          actorUuid: w.person.actorUuid,
          value: { previousAssigneeType: "agent", previousAssigneeUuid: homer.actorUuid, notifyPreviousOwner: false },
        }]);
      }
      await claim(tasks[0], riker)();
      for (const next of ["in_progress", "to_verify"]) {
        await updateTask(tasks[0], { status: next }, { actorType: "agent", actorUuid: riker.actorUuid, auth: riker });
      }
      expect(await taskRow(tasks[0])).toMatchObject({ status: "to_verify", ...ownedBy(riker) });
    });

    it("leaves what anyone else has open, and the agent's question rounds on a task that it does not release", async () => {
      const released = await newTask("assigned", ownedBy(homer));
      const submitted = await newTask("to_verify", ownedBy(homer));
      const others = await newTask("in_progress", ownedBy(riker));
      const ofRiker = await askBoth(released, riker);
      const ofHomer = [await askBoth(submitted, homer), await askBoth(others, homer)];

      await remove(homer)();

      expect(await taskRow(released)).toMatchObject({ status: "open", assigneeUuid: null });
      expect(await asked(ofRiker)).toMatchObject(openFor(riker));
      for (const each of ofHomer) expect(await asked(each)).toMatchObject([openFor(homer)[0], withdrawnFrom(homer)[1]]);
    });

    it.each(["the answer", "the deletion"])("while a person answers its request on a task that it does not release, %s first", async (first) => {
      const taskUuid = await newTask("to_verify", ownedBy(riker), { ideaUuid: await w.newIdea() });
      await db.daemonConnection.create({ data: {
        companyUuid: w.companyUuid, agentUuid: homer.actorUuid, clientType: "claude_code", status: "online", host: "box", cwd: "/work", lastSeenAt: new Date(),
      } });
      const ask = async () => (await askFor(taskUuid, homer)).request.uuid;
      const answerTo = (requestUuid: string) => answerRequest({ auth: w.person, requestUuid, optionId: "yes" });
      // An earlier answer has woken the agent, so both calls write its session.
      await answerTo(await ask());
      expect(await db.daemonSession.count({ where: { agentUuid: homer.actorUuid } })).toBe(1);
      const uuid = await ask();
      const answer = () => answerTo(uuid);
      const requestLock = lockOf("ApprovalRequest");

      if (first === "the answer") {
        expect(await overlap(answer, { after: requestLock }, remove(homer))).toEqual([OK, OK]);
        expect(await db.approvalRequest.findUniqueOrThrow({ where: { uuid } })).toMatchObject({ status: "answered", withdrawnAt: null });
      } else {
        const [deleted, answered] = await overlap(remove(homer), { after: isOperation("Task", "findMany") }, answer);
        expect(deleted).toEqual(OK);
        expect(answered).toMatchObject({ error: { code: "ALREADY_CLOSED" } });
        expect(await db.approvalRequest.findUniqueOrThrow({ where: { uuid } })).toMatchObject({ status: "withdrawn", answeredAt: null });
      }
      expect(await db.agent.count({ where: { uuid: homer.actorUuid } })).toBe(0);
      expect(await db.daemonSession.count({ where: { agentUuid: homer.actorUuid } })).toBe(0);
    });

    it.each(["the request", "the deletion"])("while it raises a request, %s first: none is left open", async (first) => {
      const taskUuid = await newTask("in_progress", ownedBy(homer));
      const raise = () => askFor(taskUuid, homer);
      const created = first === "the request"
        ? (await overlap(raise, { after: isOperation("ApprovalRequest", "create") }, remove(homer)))[0]
        : (await overlap(remove(homer), { after: isOperation("Task", "findMany") }, raise))[1];
      expect(created).toMatchObject(first === "the request" ? OK : NO_AGENT);
      expect(await db.agent.count({ where: { uuid: homer.actorUuid } })).toBe(0);
      expect(await db.approvalRequest.count({ where: { targetUuid: taskUuid, status: "open" } })).toBe(0);
    });

    it.each(["the hand-off", "the deletion"])("while its task is handed to another agent, %s first", async (first) => {
      const ideaUuid = await w.newIdea();
      await db.idea.update({ where: { uuid: ideaUuid }, data: ownedBy(homer) });
      const taskUuid = await newTask("in_progress", ownedBy(homer), { ideaUuid });
      const questions = await askBoth(taskUuid, homer);

      if (first === "the hand-off") {
        expect(await overlap(handOff(taskUuid, riker), { after: taskLock }, remove(homer))).toEqual([OK, OK]);
        expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(riker) });
        expect(await asked(questions)).toMatchObject(openFor(riker));
      } else {
        const [deleted, handedOff] = await overlap(remove(homer), { after: isOperation("Task", "update") }, handOff(taskUuid, riker));
        expect(deleted).toEqual(OK);
        expect(handedOff).toMatchObject({ error: { code: "TASK_NOT_IN_PROGRESS" } });
        expect(await taskRow(taskUuid)).toMatchObject({ status: "open", assigneeUuid: null });
        expect(await asked(questions)).toMatchObject(withdrawnFrom(homer));
      }
    });
  });

  describe("the lock order: an assignment that waits for the deletion holds nothing that the deletion needs", () => {
    it("when the agent's own task is pinned to another instance", async () => {
      const taskUuid = await newTask("assigned", ownedBy(homer));
      const pin = claim(taskUuid, homer, await instanceOf(homer));
      const [deleted, pinned] = await overlap(remove(homer), { after: isOperation("Task", "findMany") }, pin);
      expect(deleted).toEqual(OK);
      expect(pinned).toMatchObject(NO_AGENT);
      expect(await taskRow(taskUuid)).toMatchObject({ status: "open", assigneeUuid: null });
    });

    it("when a task under the agent's idea is handed to it", async () => {
      const ideaUuid = await w.newIdea();
      await db.idea.update({ where: { uuid: ideaUuid }, data: ownedBy(homer) });
      const taskUuid = await newTask("in_progress", ownedBy(riker), { ideaUuid });
      const [deleted, handedOff] = await overlap(remove(homer), { after: isOperation("Task", "findMany") }, handOff(taskUuid, homer));
      expect(deleted).toEqual(OK);
      expect(handedOff).toMatchObject(NO_AGENT);
      expect(await db.idea.findUniqueOrThrow({ where: { uuid: ideaUuid } })).toMatchObject({ assigneeUuid: null });
    });
  });

  describe.each([
    { how: "claimed by", from: "open", run: claim },
    { how: "assigned to", from: "assigned", run: (taskUuid: string, agent: AgentAuthContext) => () => claimTaskWithAssignmentActivity(
      { companyUuid: w.companyUuid, taskUuid, ...ownedBy(agent) }, { actorType: "user", actorUuid: w.person.actorUuid }).then(() => true) },
    { how: "handed to", from: "in_progress", run: handOff },
  ])("a task that is $how an agent while the agent is deleted", ({ from, run }) => {
    it.each([false, true])("the assignment first: the deletion releases the task (instance: %s)", async (pinned) => {
      const taskUuid = await newTask(from, from === "open" ? {} : ownedBy(riker));
      const assign = run(taskUuid, homer, pinned ? await instanceOf(homer) : undefined);
      expect(await overlap(assign, { after: isOperation("Task", "update") }, remove(homer))).toEqual([OK, OK]);
      expect(await db.agent.count({ where: { uuid: homer.actorUuid } })).toBe(0);
      expect(await taskRow(taskUuid)).toMatchObject({ status: "open", assigneeType: null, assigneeUuid: null });
    });

    it.each([false, true])("the deletion first: the assignment is refused, and the task stays as it was (instance: %s)", async (pinned) => {
      const taskUuid = await newTask(from, from === "open" ? {} : ownedBy(riker));
      const before = await taskRow(taskUuid);
      const assign = run(taskUuid, homer, pinned ? await instanceOf(homer) : undefined);
      const [deleted, assigned] = await overlap(remove(homer), { after: isOperation("Task", "findMany") }, assign);
      expect(deleted).toEqual(OK);
      expect(assigned).toMatchObject(NO_AGENT);
      expect(await taskRow(taskUuid)).toEqual(before);
    });
  });

  describe("moving back to To Do", () => {
    it.each([
      ["assigned", "agent"],
      ["in_progress", "user"],
      ["to_verify", "agent"],
      ["done", "agent_instance"],
    ])("keeps the %s task's live %s and their open questions", async (status, type) => {
      state.auth = w.person;
      const assigneeUuid = type === "user" ? w.person.actorUuid
        : type === "agent_instance" ? await instanceOf(homer) : homer.actorUuid;
      const owner = { assigneeType: type, assigneeUuid };
      const task = await newTask(status, owner);
      const round = type === "user" ? await db.questionRound.create({ data: {
        companyUuid: w.companyUuid, targetType: "task", targetUuid: task,
        roundNumber: 1, createdByType: "user", createdByUuid: w.person.actorUuid,
      } }) : null;
      const questions = round ? null : await askBoth(task, homer);
      const before = await taskRow(task);

      expect(await moveTaskToColumnAction(task, "todo", w.projectUuid, status)).toMatchObject({ success: true });
      if (status === "assigned") expect(await taskRow(task)).toEqual(before);
      expect(await taskRow(task)).toMatchObject({ status: "assigned", ...owner });
      if (questions) expect(await asked(questions)).toMatchObject(openFor(homer));
      if (round) expect(await db.questionRound.findUnique({ where: { uuid: round.uuid } })).toEqual(round);
      expect(await db.activity.count({ where: { targetUuid: task, action: { in: ["assigned", "reopened"] } } })).toBe(0);
    });
  });

  it("does not reactivate the previous assignment delivery when a started task returns to To Do", async () => {
    state.auth = w.person;
    const task = await newTask("open");
    await claimTaskWithAssignmentActivity({ companyUuid: w.companyUuid, taskUuid: task, ...ownedBy(homer) }, {
      actorType: "user", actorUuid: w.person.actorUuid,
    });
    const assigned = await taskRow(task);
    expect(assigned.assignmentActivityUuid).toEqual(expect.any(String));
    await updateTask(task, { status: "in_progress" });

    expect(await moveTaskToColumnAction(task, "todo", w.projectUuid, "in_progress")).toMatchObject({ success: true });
    expect(await taskRow(task)).toMatchObject({ status: "assigned", ...ownedBy(homer), assignmentActivityUuid: null });
    expect(await db.taskAssignmentDelivery.findUnique({ where: { activityUuid: assigned.assignmentActivityUuid! } })).not.toBeNull();
  });

  it("releases through PATCH and allows the next owner to submit", async () => {
    state.auth = homer;
    const task = await newTask("assigned", ownedBy(homer));
    const questions = await askBoth(task, homer);

    expect(await callRoute(patchTask, { uuid: task }, { status: "open" }, "PATCH")).toMatchObject({ status: 200 });
    expect(await taskRow(task)).toMatchObject({ status: "open", assigneeType: null, assigneeUuid: null });
    expect(await asked(questions)).toMatchObject(withdrawnFrom(homer));

    await claim(task, riker)();
    await updateTask(task, { status: "in_progress" });
    await updateTask(task, { status: "to_verify" });
    expect(await taskRow(task)).toMatchObject({ status: "to_verify", ...ownedBy(riker) });
  });

  it.each(["board", "panel", "Pending", "REST", "MCP"])("reopens without a deleted owner via %s", async (channel) => {
    state.auth = w.person;
    const status = channel === "panel" ? "done" : "to_verify";
    const owner = channel === "panel" || channel === "MCP"
      ? { assigneeType: "agent_instance", assigneeUuid: await instanceOf(homer) } : ownedBy(homer);
    const task = await newTask(status, owner);
    const questions = await askBoth(task, homer);
    const criterion = await db.acceptanceCriterion.create({ data: {
      taskUuid: task, description: "Reviewed", status: "passed", devStatus: "passed", evidence: "verified", devEvidence: "checked",
    } });
    await remove(homer)();

    let result: unknown;
    if (channel === "REST") {
      result = await callRoute(patchTask, { uuid: task }, { status: "in_progress" }, "PATCH");
      expect(result).toMatchObject({ status: 200, body: { data: { needsAssignee: true } } });
    } else if (channel === "MCP") {
      const admin = await w.newAgent("Admin", ["admin_agent"]);
      result = await mcpTools((server) => registerAdminTools(server, admin)).call("chorus_admin_reopen_task", { taskUuid: task });
      expect(result).toMatchObject({ isError: false, text: expect.stringContaining("new owner") });
      expect(await db.activity.findFirst({ where: { targetUuid: task, action: "reopened" } }))
        .toMatchObject({ value: { needsAssignee: true } });
    } else if (channel === "Pending") {
      result = await reopenTaskFromPending(task, (await taskRow(task)).updatedAt.toISOString());
      expect(result).toMatchObject({ success: true, needsAssignee: true });
    } else {
      result = await moveTaskToColumnAction(task, channel === "panel" ? "todo" : "in_progress", w.projectUuid, status);
      expect(result).toMatchObject({ success: true, needsAssignee: true });
    }
    expect(await taskRow(task)).toMatchObject({ status: "open", assigneeType: null, assigneeUuid: null });
    expect(await asked(questions)).toMatchObject(withdrawnFrom(homer));
    const execution = await db.activity.findFirstOrThrow({
      where: { targetType: "task", targetUuid: task, action: "execution_started" },
    });
    if (channel === "Pending") {
      expect(execution).toMatchObject({
        actorType: "user",
        actorUuid: w.person.actorUuid,
        value: { from: "to_verify", to: "open", sentBackFromPending: true },
      });
    } else if (channel === "board" || channel === "REST") {
      expect(execution).toMatchObject({
        actorType: "user",
        actorUuid: w.person.actorUuid,
        value: { from: "to_verify", to: "open", sentBackFromPending: false },
      });
    } else {
      expect(execution.value).not.toHaveProperty("sentBackFromPending");
    }
    if (status === "to_verify") {
      expect(await db.acceptanceCriterion.findUniqueOrThrow({ where: { uuid: criterion.uuid } })).toMatchObject({
        status: "pending", devStatus: "pending", evidence: null, devEvidence: null,
      });
    }
  });

  it.each(["deletion", "assignment", "handoff"])("withdraws only the deleted pinned owner's items when %s recorded the owner", async (record) => {
    state.auth = w.person;
    const instanceUuid = await instanceOf(homer);
    const task = await newTask("to_verify", { assigneeType: "agent_instance", assigneeUuid: instanceUuid });
    const own = await askBoth(task, homer);
    const other = await askFor(task, riker);
    if (record !== "deletion") {
      const assigned = record === "assignment";
      await db.activity.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, targetType: "task", targetUuid: task,
        action: assigned ? "assigned" : "handed_off",
        actorType: "user", actorUuid: w.person.actorUuid,
        value: assigned
          ? { assigneeType: "agent", assigneeUuid: homer.actorUuid, instanceUuid }
          : { assigneeType: "agent_instance", assigneeUuid: instanceUuid, agentUuid: homer.actorUuid },
      } });
    }
    await removeAsBefore(homer, riker);
    if (record !== "deletion") {
      await db.activity.deleteMany({ where: { companyUuid: w.companyUuid, targetType: "agent_instance", targetUuid: instanceUuid } });
    }

    expect(await moveTaskToColumnAction(task, "todo", w.projectUuid, "to_verify")).toMatchObject({ success: true, needsAssignee: true });
    expect(await asked(own)).toMatchObject(withdrawnFrom(homer));
    expect(await db.approvalRequest.findUniqueOrThrow({ where: { uuid: other.request.uuid } }))
      .toMatchObject({ status: "open", createdByUuid: riker.actorUuid });
  });

  it("preserves ambiguous legacy items and warns when reopening a task with an unknown owner", async () => {
    state.auth = w.person;
    const instanceUuid = await instanceOf(homer);
    const task = await newTask("to_verify", { assigneeType: "agent_instance", assigneeUuid: instanceUuid });
    const own = await askBoth(task, homer);
    const other = await askFor(task, riker);
    await removeAsBefore(homer, riker);
    await db.activity.deleteMany({ where: { companyUuid: w.companyUuid, targetType: "agent_instance", targetUuid: instanceUuid } });

    const before = await asked(own);
    const response = await callRoute(patchTask, { uuid: task }, { status: "in_progress" }, "PATCH");

    expect(await asked(own)).toEqual(before);
    expect(await db.approvalRequest.findUniqueOrThrow({ where: { uuid: other.request.uuid } })).toMatchObject({ status: "open" });
    expect(await taskRow(task)).toMatchObject({ status: "open", assigneeUuid: null });
    expect(response).toMatchObject({ status: 200, body: { data: {
      needsAssignee: true, openItemsPreserved: true, message: expect.stringContaining("manual review"),
    } } });
  });

  it("refuses a Pending send-back when the submitted task changes before its row is locked", async () => {
    state.auth = w.person;
    const task = await newTask("to_verify", ownedBy(homer));
    const { updatedAt } = await taskRow(task);
    const [sendBack, edit] = await overlap(
      () => reopenTaskFromPending(task, updatedAt.toISOString()),
      { before: taskLock },
      () => db.task.update({
        where: { uuid: task },
        data: { title: "Changed during review", updatedAt: new Date(updatedAt.getTime() + 1000) },
      }),
    );

    expect(sendBack).toEqual({ value: { success: false, code: "stale" } });
    expect(edit).toEqual(OK);
    expect(await taskRow(task)).toMatchObject({ status: "to_verify", title: "Changed during review" });
    expect(await db.activity.count({ where: { targetUuid: task, action: "execution_started" } })).toBe(0);
  });

  it.each(["PATCH", "panel"])("refuses a stale %s release after reassignment", async (channel) => {
    state.auth = channel === "PATCH" ? homer : w.person;
    const task = await newTask("assigned", ownedBy(homer));
    const { client, reached, resume } = pauseAtQuery(db, { before: taskLock });
    state.db = client;
    const release = channel === "PATCH" ? callRoute(patchTask, { uuid: task }, { status: "open" }, "PATCH")
      : updateTaskStatusAction(task, "open");
    await reached;
    state.db = db;
    try { await claim(task, riker)(); } finally { resume(); }

    expect(await release).toMatchObject(channel === "PATCH" ? { status: 409 }
      : { success: false, error: expect.stringContaining("new owner") });
    expect(await taskRow(task)).toMatchObject({ status: "assigned", ...ownedBy(riker) });
  });

  it("waits for an account removal in flight before reopening a person's task", async () => {
    state.auth = w.person;
    const task = await newTask("to_verify", { assigneeType: "user", assigneeUuid: w.outsider.actorUuid });
    const removeUser = () => (state.db as PrismaClient).$transaction((tx) => tx.user.update({
      where: { uuid: w.outsider.actorUuid }, data: { status: "deleted", deletedAt: new Date() },
    }));
    const reopen = () => callRoute(patchTask, { uuid: task }, { status: "in_progress" }, "PATCH");
    const results = await overlap(removeUser, { after: isOperation("User", "update") }, reopen);
    expect(results).toEqual([OK, OK]);
    expect(results[1]).toMatchObject({ value: { status: 200, body: { data: { status: "open", needsAssignee: true } } } });
    expect(await taskRow(task)).toMatchObject({ status: "open", assigneeType: null, assigneeUuid: null });
  });

  it.each(["reopen", "deletion"])("serializes reopening against agent deletion, %s first", async (first) => {
    state.auth = w.person;
    const owner = { assigneeType: "agent_instance", assigneeUuid: await instanceOf(homer) };
    const task = await newTask("to_verify", owner);
    const questions = await askBoth(task, homer);
    const reopen = () => callRoute(patchTask, { uuid: task }, { status: "in_progress" }, "PATCH");
    const attempts = first === "reopen"
      ? await overlap(reopen, { after: isOperation("Task", "update") }, remove(homer))
      : await overlap(remove(homer), { after: isOperation("Task", "findMany") }, reopen);
    const result = attempts[first === "reopen" ? 0 : 1];
    expect(attempts).toEqual([OK, OK]);
    expect(result).toMatchObject({ value: { status: 200, body: { data: first === "reopen"
      ? { status: "in_progress" } : { status: "open", needsAssignee: true } } } });
    expect(await taskRow(task)).toMatchObject({ status: "open", assigneeType: null, assigneeUuid: null });
    expect(await asked(questions)).toMatchObject(withdrawnFrom(homer));
  });

  it("records the former human owner when REST PATCH releases an assigned task", async () => {
    state.auth = w.person;
    const taskUuid = await newTask("assigned", { assigneeType: "user", assigneeUuid: w.outsider.actorUuid });
    expect(await callRoute(patchTask, { uuid: taskUuid }, { status: "open" }, "PATCH")).toMatchObject({ status: 200 });
    expect(await taskRow(taskUuid)).toMatchObject({ status: "open", assigneeUuid: null });
    expect(await db.activity.findMany({ where: { targetUuid: taskUuid, action: "released" } })).toMatchObject([{
      actorUuid: w.person.actorUuid,
      value: { previousAssigneeType: "user", previousAssigneeUuid: w.outsider.actorUuid, notifyPreviousOwner: false },
    }]);
  });

  const NEW_OWNER = expect.stringContaining("new owner");
  const overRest = {
    release: (taskUuid: string) => callRoute(releaseRoute, { uuid: taskUuid }),
    refused: { status: 409, body: { error: { code: "CONFLICT", message: NEW_OWNER } } }, done: { status: 200 },
  };
  describe.each([
    { caller: "the MCP tool", as: () => homer, release: (taskUuid: string) => mcpTools((server) => registerDeveloperTools(server, homer)).call("chorus_release_task", { taskUuid }),
      refused: { isError: true, text: NEW_OWNER }, done: { isError: false } },
    { caller: "the REST route, by its owner", as: () => homer, ...overRest },
    { caller: "the REST route, by a person", as: () => w.person, ...overRest },
    { caller: "the task panel", as: () => w.person, release: (taskUuid: string) => releaseTaskAction(taskUuid),
      refused: { success: false, error: NEW_OWNER }, done: { success: true } },
  ])("a release through $caller", ({ as, release, refused, done }) => {
    /** Releases the task, with `meanwhile` done between the check of the owner and the release itself. */
    const releaseAfter = async (taskUuid: string, meanwhile: () => Promise<unknown>) => {
      state.auth = as() satisfies AuthContext;
      const { client, reached, resume } = pauseAtQuery(db, { before: taskLock });
      state.db = client;
      const result = release(taskUuid);
      await reached;
      state.db = db;
      try { await meanwhile(); } finally { resume(); }
      return result;
    };

    it("is refused when the task got a new owner after the check, and changes nothing", async () => {
      const taskUuid = await newTask("assigned", ownedBy(homer));
      let questions!: Awaited<ReturnType<typeof askBoth>>;
      const answer = await releaseAfter(taskUuid, async () => {
        await claim(taskUuid, riker)();
        questions = await askBoth(taskUuid, riker);
      });
      expect(answer).toMatchObject(refused);
      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(riker) });
      expect(await asked(questions)).toMatchObject(openFor(riker));
      expect(await db.activity.count({ where: { targetUuid: taskUuid, action: "released" } })).toBe(0);
    });

    it("goes through when the same agent was only pinned to another instance", async () => {
      const taskUuid = await newTask("assigned", ownedBy(homer));
      const instanceUuid = await instanceOf(homer);
      expect(await releaseAfter(taskUuid, claim(taskUuid, homer, instanceUuid))).toMatchObject(done);
      expect(await taskRow(taskUuid)).toMatchObject({ status: "open", assigneeUuid: null });
      expect(await db.activity.findMany({ where: { targetUuid: taskUuid, action: "released" } })).toMatchObject([{
        actorUuid: as().actorUuid,
        value: { previousAssigneeType: "agent", previousAssigneeUuid: homer.actorUuid, notifyPreviousOwner: false },
      }]);
    });
  });
});
