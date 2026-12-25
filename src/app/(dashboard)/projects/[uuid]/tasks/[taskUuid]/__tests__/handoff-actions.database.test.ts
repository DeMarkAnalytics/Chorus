// The task panel's hand-off and release actions: who may call them, which agents the dialog is given and what a
// refusal returns. Runs the real actions and services on an in-memory database.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../../../../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../../../../../generated/prisma/client"));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));

import { INVALID_ARGS } from "@/lib/action-args";
import { assignedPermissions } from "@/lib/authz/permissions";
import { startDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import type { AgentAuthContext, AuthContext, UserAuthContext } from "@/types/auth";
import { getHandoffAgentsAction, handoffTaskAction, releaseInProgressTaskAction } from "../actions";

const HOST = "shared-host";
const REASON = "Homer reached its plan limit";

let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let companyUuid: string;
let projectUuid: string;
/** Owns every agent and may edit the project. */
let editor: UserAuthContext;
let viewer: UserAuthContext;
let outsider: UserAuthContext;
let homer: string;
let riker: string;
let slowAgent: string;
let stoppedAgent: string;

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
}, 60_000);
afterAll(() => stop?.());

const newUser = async (name: string): Promise<UserAuthContext> => ({
  type: "user", companyUuid, actorUuid: (await db.user.create({ data: { companyUuid, name, oidcSub: `${name}-${companyUuid}` } })).uuid,
});
const newAgent = async (name: string, roles = ["developer_agent"], ownerUuid = editor.actorUuid) =>
  (await db.agent.create({ data: { companyUuid, name, ownerUuid, roles, permissions: assignedPermissions(roles) } })).uuid;
const reading = (agentUuid: string, usedPercent: number) =>
  db.agentPlanLimitSample.create({ data: {
    companyUuid, agentUuid, credentialKey: `${agentUuid}:daemon`, credentialKind: "daemon", source: "claude_code",
    window: "five_hour", usedPercent, observedAt: new Date(), resetsAt: new Date(Date.now() + 3_600_000),
  } });

beforeEach(async () => {
  companyUuid = (await db.company.create({ data: { name: "handoff" } })).uuid;
  // The first user of a company is an automatic admin of some projects, so no caller is the first.
  await newUser("first");
  editor = await newUser("Editor");
  viewer = await newUser("Viewer");
  outsider = await newUser("Outsider");
  projectUuid = (await db.project.create({ data: { companyUuid, name: "private", visibility: "private", createdByUuid: editor.actorUuid } })).uuid;
  await db.projectMember.create({ data: { companyUuid, projectUuid, userUuid: editor.actorUuid, role: "editor" } });
  await db.projectMember.create({ data: { companyUuid, projectUuid, userUuid: viewer.actorUuid, role: "viewer" } });
  homer = await newAgent("Homer");
  riker = await newAgent("Riker");
  slowAgent = await newAgent("Slow");
  stoppedAgent = await newAgent("Stopped");
  await reading(slowAgent, 75);
  await reading(stoppedAgent, 95);
  state.auth = editor;
});

/** A task that Homer has started, unless `data` says otherwise. */
async function startedTask(data: Record<string, unknown> = {}): Promise<string> {
  return (await db.task.create({ data: {
    companyUuid, projectUuid, title: "Build it", status: "in_progress", createdByUuid: editor.actorUuid,
    assigneeType: "agent", assigneeUuid: homer, assignedAt: new Date(), assignedByType: "user", assignedByUuid: editor.actorUuid,
    ...data,
  } })).uuid;
}
const taskRow = (uuid: string) => db.task.findUniqueOrThrow({ where: { uuid } });
const stillHomers = () => ({ status: "in_progress", assigneeType: "agent", assigneeUuid: homer });
const as = (auth: AuthContext | null) => { state.auth = auth; };

describe("the agents the dialog offers", () => {
  it("lists the caller's agents with their state and nothing else, without the current owner", async () => {
    const { agents } = await getHandoffAgentsAction(await startedTask());

    expect(agents).toEqual([
      { uuid: riker, name: "Riker", limitState: "ok" },
      { uuid: slowAgent, name: "Slow", limitState: "slow" },
      { uuid: stoppedAgent, name: "Stopped", limitState: "stop" },
    ]);
    // No percentage and no reset time reaches the browser.
    expect(agents.map((agent) => Object.keys(agent))).toEqual(Array(3).fill(["uuid", "name", "limitState"]));
  });

  it("leaves out the agent behind a task that is pinned to one of its instances", async () => {
    const { uuid: instanceUuid } = await db.agentInstance.create({ data: { companyUuid, agentUuid: homer, host: HOST, cwd: "/work" } });
    const { agents } = await getHandoffAgentsAction(await startedTask({ assigneeType: "agent_instance", assigneeUuid: instanceUuid }));
    expect(agents.map((agent) => agent.name)).toEqual(["Riker", "Slow", "Stopped"]);
  });

  it("lists every agent when a person owns the task, and only agents that can work on tasks", async () => {
    await db.agent.create({ data: { companyUuid, name: "Reader", ownerUuid: editor.actorUuid, roles: [], permissions: ["task:read"] } });
    const { agents } = await getHandoffAgentsAction(await startedTask({ assigneeType: "user", assigneeUuid: editor.actorUuid }));
    expect(agents.map((agent) => agent.name)).toEqual(["Homer", "Riker", "Slow", "Stopped"]);
  });

  it("gives nothing to someone who can't edit the project", async () => {
    const taskUuid = await startedTask();
    const agentCaller: AgentAuthContext = { type: "agent", agentName: "Riker", companyUuid, actorUuid: riker, ownerUuid: editor.actorUuid, roles: ["developer_agent"], permissions: [] };
    for (const caller of [viewer, outsider, agentCaller, null]) {
      as(caller);
      expect(await getHandoffAgentsAction(taskUuid)).toEqual({ agents: [] });
    }
    as(editor);
    expect(await getHandoffAgentsAction(randomUUID())).toEqual({ agents: [] });
  });
});

describe("handing off from the panel", () => {
  it("moves the task to the chosen agent and records who did it and why", async () => {
    const taskUuid = await startedTask();

    expect(await handoffTaskAction(taskUuid, riker, `  ${REASON}  `)).toEqual({ success: true });

    expect(await taskRow(taskUuid)).toMatchObject({
      status: "assigned", assigneeType: "agent", assigneeUuid: riker, assignedByType: "user", assignedByUuid: editor.actorUuid,
    });
    const activity = await db.activity.findFirstOrThrow({ where: { targetUuid: taskUuid, action: "handed_off" } });
    expect(activity).toMatchObject({ actorType: "user", actorUuid: editor.actorUuid });
    expect(activity.value).toMatchObject({ previousAssigneeName: "Homer", assigneeName: "Riker", reason: REASON });
    const comment = await db.comment.findFirstOrThrow({ where: { targetType: "task", targetUuid: taskUuid } });
    expect(comment).toMatchObject({ authorType: "user", authorUuid: editor.actorUuid });
    expect(comment.content).toContain(`**Reason:** ${REASON}`);
  });

  it("sends the project's fixed folder with the hand-off", async () => {
    await db.projectAgentCwdPreference.create({
      data: { companyUuid, userUuid: editor.actorUuid, projectUuid, agentUuid: riker, host: HOST, cwd: "/fixed" },
    });
    const taskUuid = await startedTask();

    expect(await handoffTaskAction(taskUuid, riker, REASON)).toEqual({ success: true });

    const task = await taskRow(taskUuid);
    expect(task).toMatchObject({ status: "assigned", cwdSource: "project_fixed", cwdHost: HOST, runtimeCwd: "/fixed" });
    // The fixed folder is one of Riker's instances.
    expect(task.assigneeType).toBe("agent_instance");
    expect(await db.agentInstance.findUniqueOrThrow({ where: { uuid: task.assigneeUuid! } })).toMatchObject({ agentUuid: riker, host: HOST, cwd: "/fixed" });
  });

  it("pins the hand-off to the folder the caller picked", async () => {
    const { uuid: instanceUuid } = await db.agentInstance.create({ data: { companyUuid, agentUuid: riker, host: HOST, cwd: "/work" } });
    const taskUuid = await startedTask();

    expect(await handoffTaskAction(taskUuid, riker, REASON, instanceUuid)).toEqual({ success: true });

    expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", assigneeType: "agent_instance", assigneeUuid: instanceUuid });
  });

  it.each([
    ["an agent at its stop", () => stoppedAgent, REASON, "AGENT_AT_PLAN_LIMIT"],
    ["the current owner", () => homer, REASON, "SAME_ASSIGNEE"],
    ["an empty reason", () => riker, "   ", "VALIDATION_ERROR"],
    ["a reason that is too long", () => riker, "x".repeat(1001), "VALIDATION_ERROR"],
    ["an agent that doesn't exist", () => randomUUID(), REASON, "NOT_FOUND"],
  ])("refuses %s with a code, and leaves the task alone", async (_name, agent, reason, code) => {
    const taskUuid = await startedTask();

    const result = await handoffTaskAction(taskUuid, agent(), reason);

    expect(result).toMatchObject({ success: false, code });
    expect((result as { error: string }).error).not.toBe("");
    expect(await taskRow(taskUuid)).toMatchObject(stillHomers());
    expect(await db.activity.count({ where: { targetUuid: taskUuid } })).toBe(0);
  });

  it.each([
    ["no longer exists", async () => {
      const { uuid } = await db.agentInstance.create({ data: { companyUuid, agentUuid: riker, host: HOST, cwd: "/gone" } });
      await db.agentInstance.delete({ where: { uuid } });
      return uuid;
    }],
    ["belongs to another agent", async () => (await db.agentInstance.create({ data: { companyUuid, agentUuid: homer, host: HOST, cwd: "/homer" } })).uuid],
  ])("refuses a working directory that %s as not found, and leaves the task alone", async (_name, instance) => {
    const taskUuid = await startedTask();

    const result = await handoffTaskAction(taskUuid, riker, REASON, await instance());

    // The code the dialog has its "no longer available" text for, as the MCP tool answers.
    expect(result).toEqual({ success: false, error: "Agent instance not found", code: "NOT_FOUND" });
    expect(await taskRow(taskUuid)).toMatchObject(stillHomers());
    expect(await db.activity.count({ where: { targetUuid: taskUuid } })).toBe(0);
    expect(await db.comment.count({ where: { targetUuid: taskUuid } })).toBe(0);
  });

  it("refuses a task that is not in progress", async () => {
    const taskUuid = await startedTask({ status: "assigned" });
    expect(await handoffTaskAction(taskUuid, riker, REASON)).toMatchObject({ success: false, code: "TASK_NOT_IN_PROGRESS" });
    expect(await taskRow(taskUuid)).toMatchObject({ ...stillHomers(), status: "assigned" });
  });

  it("lets a slow agent take the task", async () => {
    const taskUuid = await startedTask();
    expect(await handoffTaskAction(taskUuid, slowAgent, REASON)).toEqual({ success: true });
    expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", assigneeUuid: slowAgent });
  });
});

describe("releasing from the panel", () => {
  it("puts the task back to open with the reason", async () => {
    const taskUuid = await startedTask();

    expect(await releaseInProgressTaskAction(taskUuid, REASON)).toEqual({ success: true });

    expect(await taskRow(taskUuid)).toMatchObject({ status: "open", assigneeType: null, assigneeUuid: null });
    const activity = await db.activity.findFirstOrThrow({ where: { targetUuid: taskUuid, action: "released" } });
    expect(activity).toMatchObject({ actorType: "user", actorUuid: editor.actorUuid });
    expect(activity.value).toMatchObject({ previousAssigneeName: "Homer", reason: REASON });
  });

  it.each([
    ["an empty reason", "in_progress", "", "VALIDATION_ERROR"],
    ["an assigned task", "assigned", REASON, "TASK_NOT_IN_PROGRESS"],
  ])("refuses %s with a code", async (_name, status, reason, code) => {
    const taskUuid = await startedTask({ status });
    expect(await releaseInProgressTaskAction(taskUuid, reason)).toMatchObject({ success: false, code });
    expect(await taskRow(taskUuid)).toMatchObject({ ...stillHomers(), status });
  });
});

describe("a direct call by someone who can't edit the project", () => {
  const actions: [string, (taskUuid: string) => Promise<unknown>][] = [
    ["hand-off", (taskUuid) => handoffTaskAction(taskUuid, riker, REASON)],
    ["release", (taskUuid) => releaseInProgressTaskAction(taskUuid, REASON)],
  ];

  it.each(actions)("%s: a viewer is refused, and a non-member is told the task doesn't exist", async (_name, act) => {
    const taskUuid = await startedTask();

    as(viewer);
    // The code lets the dialog say why in the reader's language.
    expect(await act(taskUuid)).toEqual({ success: false, error: "Insufficient project access", code: "NO_ACCESS" });
    // Someone who cannot see the task gets the same answer as for a task that is gone.
    as(outsider);
    expect(await act(taskUuid)).toEqual({ success: false, error: "Task not found", code: "NOT_FOUND" });
    as(editor);
    expect(await act(randomUUID())).toEqual({ success: false, error: "Task not found", code: "NOT_FOUND" });

    expect(await taskRow(taskUuid)).toMatchObject(stillHomers());
    expect(await db.comment.count({ where: { targetUuid: taskUuid } })).toBe(0);
  });

  it.each(actions)("%s: an agent and a signed-out caller are refused", async (_name, act) => {
    const taskUuid = await startedTask();
    const agentCaller: AgentAuthContext = { type: "agent", agentName: "Riker", companyUuid, actorUuid: riker, ownerUuid: editor.actorUuid, roles: ["admin_agent"], permissions: [] };
    for (const caller of [agentCaller, null]) {
      as(caller);
      expect(await act(taskUuid)).toEqual({ success: false, error: "Unauthorized" });
    }
    expect(await taskRow(taskUuid)).toMatchObject(stillHomers());
  });

  it.each(actions)("%s: another company's task is not found", async (_name, act) => {
    const taskUuid = await startedTask();
    const elsewhere = (await db.company.create({ data: { name: "elsewhere" } })).uuid;
    const stranger = (await db.user.create({ data: { companyUuid: elsewhere, name: "Stranger", oidcSub: `stranger-${elsewhere}` } })).uuid;
    as({ type: "user", companyUuid: elsewhere, actorUuid: stranger });
    expect(await act(taskUuid)).toEqual({ success: false, error: "Task not found", code: "NOT_FOUND" });
    expect(await taskRow(taskUuid)).toMatchObject(stillHomers());
  });
});

describe("arguments that are not text", () => {
  it.each([42, null, undefined, {}, ["x"]])("a reason of %j is refused before anything is read", async (reason) => {
    const taskUuid = await startedTask();
    expect(await handoffTaskAction(taskUuid, riker, reason as never)).toEqual(INVALID_ARGS);
    expect(await releaseInProgressTaskAction(taskUuid, reason as never)).toEqual(INVALID_ARGS);
    expect(await taskRow(taskUuid)).toMatchObject(stillHomers());
  });
});
