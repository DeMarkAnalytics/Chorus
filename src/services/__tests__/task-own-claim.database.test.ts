// An agent's claim of a task: one that is already its own stays as it is, and every other claim or assignment
// writes what it wrote before. Runs the real tool, route and services on an in-memory database. With
// RESEARCH_DATABASE_URL it runs on PostgreSQL too, where a claim and an assignment really overlap.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext, AuthContext } from "@/types/auth";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<object>(), getAuthContext: async () => state.auth }));
// Nothing listens here: the test hands each recorded activity to the listener itself, so it can count what follows.
const bus = vi.hoisted(() => ({ emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: bus, controlEventName: (id: string) => `control:${id}` }));

import { POST as claimRoute } from "@/app/api/tasks/[uuid]/claim/route";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPmTools } from "@/mcp/tools/pm";
import { createRequest } from "@/services/approval-request.service";
import { handleActivity, recoverTaskAssignments } from "@/services/notification-listener";
import { claimTaskWithAssignmentActivity } from "@/services/task.service";
import {
  callRoute, createWorld, lockOf, mcpTools, overlapCalls, pauseAtQuery, startDatabase, startPostgresDatabase, type World,
} from "../design-plugins/__tests__/design-database-kit";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `task-own-claim-${process.pid}`;
const backends = [
  { name: "PGlite", start: () => startDatabase(), overlaps: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "task_own_claim", APP), overlaps: true }] : []),
];

const HOST = "shared-host";
type Pin = { instanceUuid?: string; cwdSource?: string; cwdHost?: string; runtimeCwd?: string };
const NO_PIN = { cwdSource: null, cwdHost: null, runtimeCwd: null };

describe.each(backends)("an agent's claim of a task on $name", { timeout: 30_000 }, ({ start, overlaps }) => {
  let db: PrismaClient;
  let backend: Awaited<ReturnType<typeof start>> | undefined;
  let w: World;
  let homer: AgentAuthContext;
  let riker: AgentAuthContext;
  /** A PM agent with the same owner. */
  let bob: AgentAuthContext;

  beforeAll(async () => {
    backend = await start();
    db = backend.db;
  }, 60_000);
  afterAll(async () => { await backend?.stop(); }, 60_000);
  beforeEach(async () => {
    state.db = db;
    w = await createWorld(db);
    homer = await w.newAgent("Homer", ["developer_agent"]);
    riker = await w.newAgent("Riker", ["developer_agent"]);
    bob = await w.newAgent("Bob", ["pm_agent", "developer_agent"]);
    state.auth = homer;
    for (const mock of Object.values(bus)) mock.mockClear();
  });

  const ownedBy = (agent: AgentAuthContext) => ({ assigneeType: "agent", assigneeUuid: agent.actorUuid });
  const instanceOf = async (agent: AgentAuthContext, cwd = "/work") =>
    (await db.agentInstance.create({ data: { companyUuid: w.companyUuid, agentUuid: agent.actorUuid, host: HOST, cwd } })).uuid;
  /** The three ways a person assigns a task to an agent. */
  const assignments: Array<[string, (agent: AgentAuthContext) => Promise<Pin>]> = [
    ["plain", async () => ({})],
    ["pinned to a machine and folder", async (agent) => ({ instanceUuid: await instanceOf(agent) })],
    ["in the project's fixed folder", async () => ({ cwdSource: "project_fixed", cwdHost: HOST, runtimeCwd: "/fixed" })],
  ];
  const taskRow = (uuid: string) => db.task.findUniqueOrThrow({ where: { uuid } });
  const newTask = async () => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Build", status: "open", createdByUuid: w.person.actorUuid,
  } })).uuid;
  /** A task that the person assigned to the agent an hour ago, as the task panel does. */
  async function assignedTask(agent: AgentAuthContext, pin: Pin = {}) {
    const taskUuid = await newTask();
    await personAssigns(taskUuid, agent, pin);
    await db.task.update({ where: { uuid: taskUuid }, data: { assignedAt: new Date(Date.now() - 3_600_000) } });
    bus.emit.mockClear();
    bus.emitChange.mockClear();
    return taskUuid;
  }
  const personAssigns = (taskUuid: string, agent: AgentAuthContext, pin: Pin = {}) => claimTaskWithAssignmentActivity({
    companyUuid: w.companyUuid, taskUuid, ...ownedBy(agent), assignedByType: "user", assignedByUuid: w.person.actorUuid, ...pin,
  }, { actorType: "user", actorUuid: w.person.actorUuid });
  /** An open question round and an open approval request that the agent has on the task. */
  async function askBoth(taskUuid: string, agent: AgentAuthContext) {
    const round = await db.questionRound.create({ data: {
      companyUuid: w.companyUuid, targetType: "task", targetUuid: taskUuid, roundNumber: 1, createdByType: "agent", createdByUuid: agent.actorUuid,
    } });
    const { request } = await createRequest({
      companyUuid: w.companyUuid, actor: { type: "agent", uuid: agent.actorUuid }, targetType: "task", targetUuid: taskUuid,
      question: "Merge it?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
    });
    return { round: round.uuid, request: request.uuid };
  }
  const askedBy = async ({ round, request }: { round: string; request: string }) => [
    (await db.questionRound.findUniqueOrThrow({ where: { uuid: round } })).createdByUuid,
    (await db.approvalRequest.findUniqueOrThrow({ where: { uuid: request } })).createdByUuid,
  ];
  const assignedActivities = (taskUuid: string) =>
    db.activity.findMany({ where: { targetUuid: taskUuid, action: "assigned" }, orderBy: { id: "asc" } });
  const notificationCount = () => db.notification.count({ where: { companyUuid: w.companyUuid } });
  /** The delivery of the person's assignment to the agent. Nothing has delivered it yet. */
  const deliveryOf = async (taskUuid: string) =>
    db.taskAssignmentDelivery.findUniqueOrThrow({ where: { activityUuid: (await taskRow(taskUuid)).assignmentActivityUuid! } });
  /** Runs the listener on every activity the calls recorded, as the running server does, and says how many there were. */
  async function deliver() {
    const events = bus.emit.mock.calls.filter(([name]) => name === "activity").map(([, event]) => event);
    bus.emit.mockClear();
    for (const event of events) await handleActivity(event);
    return events.length;
  }

  /** The two ways an agent claims a task for itself. */
  const channels = [
    {
      channel: "chorus_claim_task",
      recordsActivity: true,
      claim: async (taskUuid: string, agent: AgentAuthContext) => {
        const { isError, text } = await mcpTools((server) => registerDeveloperTools(server, agent)).call("chorus_claim_task", { taskUuid });
        return isError ? { error: text } : { task: JSON.parse(text) as Record<string, unknown> };
      },
    },
    {
      channel: "the claim route",
      recordsActivity: false,
      claim: async (taskUuid: string, agent: AgentAuthContext) => {
        state.auth = agent satisfies AuthContext;
        const { status, body } = await callRoute(claimRoute, { uuid: taskUuid });
        return status === 200 ? { task: body.data as Record<string, unknown> } : { error: body.error };
      },
    },
  ];

  describe.each(channels)("through $channel", ({ claim, recordsActivity }) => {
    it.each(assignments)("leaves a task that is already its own as it is: %s", async (_name, pinFor) => {
      const taskUuid = await assignedTask(homer, await pinFor(homer));
      const before = {
        row: await taskRow(taskUuid), activities: await assignedActivities(taskUuid), notifications: await notificationCount(),
        delivery: await deliveryOf(taskUuid),
      };

      expect(await claim(taskUuid, homer)).toMatchObject({ task: { uuid: taskUuid, title: "Build", status: "assigned" } });

      expect(await taskRow(taskUuid)).toEqual(before.row);
      expect(await assignedActivities(taskUuid)).toEqual(before.activities);
      expect(await deliver()).toBe(0);
      expect(await notificationCount()).toBe(before.notifications);
      expect(await deliveryOf(taskUuid)).toEqual(before.delivery);
      expect(bus.emitChange).not.toHaveBeenCalled();
    });

    it("leaves the person's assignment to be delivered: the agent is still told about it", async () => {
      const taskUuid = await assignedTask(homer, { instanceUuid: await instanceOf(homer) });
      expect(await deliveryOf(taskUuid)).toMatchObject({ deliveredAt: null });

      await claim(taskUuid, homer);
      await recoverTaskAssignments();

      expect(await db.notification.findMany({ where: { companyUuid: w.companyUuid } })).toMatchObject([
        { recipientType: "agent", recipientUuid: homer.actorUuid, action: "task_assigned", entityUuid: taskUuid },
      ]);
    });

    it("claims an open task as before", async () => {
      const taskUuid = await newTask();

      expect(await claim(taskUuid, homer)).toMatchObject({ task: { uuid: taskUuid, status: "assigned" } });

      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(homer), ...NO_PIN, assignedAt: expect.any(Date) });
      expect(await assignedActivities(taskUuid)).toMatchObject(recordsActivity ? [{ actorType: "agent", actorUuid: homer.actorUuid }] : []);
      expect(bus.emitChange).toHaveBeenCalledWith(expect.objectContaining({ entityType: "task", entityUuid: taskUuid, action: "updated" }));
    });

    it.each(assignments)("takes an assigned task of another agent as before, with what that agent has open on it: %s", async (_name, pinFor) => {
      const taskUuid = await assignedTask(riker, await pinFor(riker));
      const questions = await askBoth(taskUuid, riker);
      const before = { row: await taskRow(taskUuid), activities: await assignedActivities(taskUuid) };

      expect(await claim(taskUuid, homer)).toMatchObject({ task: { uuid: taskUuid, status: "assigned" } });

      const row = await taskRow(taskUuid);
      expect(row).toMatchObject({ status: "assigned", ...ownedBy(homer), ...NO_PIN, assignmentActivityUuid: null });
      expect(row.assignedAt!.getTime()).toBeGreaterThan(before.row.assignedAt!.getTime());
      expect(await askedBy(questions)).toEqual([homer.actorUuid, homer.actorUuid]);
      expect(await assignedActivities(taskUuid)).toMatchObject([
        ...before.activities, ...(recordsActivity ? [{ actorType: "agent", actorUuid: homer.actorUuid }] : []),
      ]);
      expect(bus.emitChange).toHaveBeenCalledWith(expect.objectContaining({ entityType: "task", entityUuid: taskUuid, action: "updated" }));
    });

    it("takes an assigned task of a person as before", async () => {
      const taskUuid = await assignedTask(riker);
      await db.task.update({ where: { uuid: taskUuid }, data: { assigneeType: "user", assigneeUuid: w.person.actorUuid } });

      expect(await claim(taskUuid, homer)).toMatchObject({ task: { uuid: taskUuid, status: "assigned" } });

      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(homer), ...NO_PIN, assignmentActivityUuid: null });
      expect(await assignedActivities(taskUuid)).toHaveLength(recordsActivity ? 2 : 1);
    });

    it("puts its own task back on the plain agent when the pinned place no longer exists, as before", async () => {
      const instanceUuid = await instanceOf(homer);
      const taskUuid = await assignedTask(homer, { instanceUuid });
      await db.agentInstance.delete({ where: { uuid: instanceUuid } });
      const before = await taskRow(taskUuid);
      expect(before).toMatchObject({ assigneeType: "agent_instance", assigneeUuid: instanceUuid });

      expect(await claim(taskUuid, homer)).toMatchObject({ task: { uuid: taskUuid, status: "assigned" } });

      const row = await taskRow(taskUuid);
      expect(row).toMatchObject({ status: "assigned", ...ownedBy(homer), ...NO_PIN });
      expect(row.assignedAt!.getTime()).toBeGreaterThan(before.assignedAt!.getTime());
    });

    it.each(["in_progress", "to_verify", "done"])("refuses its own task that is %s, as before", async (status) => {
      const taskUuid = await assignedTask(homer, { instanceUuid: await instanceOf(homer) });
      await db.task.update({ where: { uuid: taskUuid }, data: { status } });
      const before = await taskRow(taskUuid);

      expect(await claim(taskUuid, homer)).toMatchObject({ error: expect.anything() });

      expect(await taskRow(taskUuid)).toEqual(before);
    });

    it.runIf(overlaps)("takes a task that got another owner between the read and the lock", async () => {
      const taskUuid = await assignedTask(homer, { instanceUuid: await instanceOf(homer) });
      const { client, reached, resume } = pauseAtQuery(db, { before: lockOf("Task") });
      state.db = client;
      const claimed = claim(taskUuid, homer);
      await reached;
      state.db = db;
      try { await personAssigns(taskUuid, riker, { instanceUuid: await instanceOf(riker) }); } finally { resume(); }

      expect(await claimed).toMatchObject({ task: { uuid: taskUuid, status: "assigned" } });
      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", ...ownedBy(homer), ...NO_PIN });
    });

    it.runIf(overlaps)("leaves a task that became its own between the read and the lock", async () => {
      const taskUuid = await assignedTask(riker);
      const pin = { instanceUuid: await instanceOf(homer) };
      const { client, reached, resume } = pauseAtQuery(db, { before: lockOf("Task") });
      state.db = client;
      const claimed = claim(taskUuid, homer);
      await reached;
      state.db = db;
      let assigned: Awaited<ReturnType<typeof taskRow>>;
      try {
        await personAssigns(taskUuid, homer, pin);
        assigned = await taskRow(taskUuid);
      } finally { resume(); }

      expect(await claimed).toMatchObject({ task: { uuid: taskUuid, status: "assigned" } });
      expect(await taskRow(taskUuid)).toEqual(assigned);
      expect(assigned).toMatchObject({ assigneeType: "agent_instance", assigneeUuid: pin.instanceUuid });
    });

    it.runIf(overlaps)("holds the task's lock while it decides, so an assignment at the same moment comes after it", async () => {
      const taskUuid = await assignedTask(homer, { instanceUuid: await instanceOf(homer) });
      const pin = { instanceUuid: await instanceOf(riker) };

      const results = await overlapCalls(db, APP, (client) => { state.db = client; },
        () => claim(taskUuid, homer), { after: lockOf("Task") }, () => personAssigns(taskUuid, riker, pin));

      expect(results).toMatchObject([{ value: { task: { uuid: taskUuid, status: "assigned" } } }, { value: undefined }]);
      expect(results[1].error).toBeUndefined();
      expect(await taskRow(taskUuid)).toMatchObject({ status: "assigned", assigneeType: "agent_instance", assigneeUuid: pin.instanceUuid });
    });
  });

  describe("an assignment by someone else, again and without a pin, still removes the pin", () => {
    const assigners: Array<[string, () => AgentAuthContext, (taskUuid: string, to: AgentAuthContext) => Promise<unknown>]> = [
      ["a person, through the claim route", () => homer, async (taskUuid, to) => {
        state.auth = w.person;
        expect(await callRoute(claimRoute, { uuid: taskUuid }, { agentUuid: to.actorUuid })).toMatchObject({ status: 200 });
      }],
      ["a PM agent, through chorus_pm_assign_task", () => homer, async (taskUuid, to) => {
        expect(await mcpTools((server) => registerPmTools(server, bob)).call("chorus_pm_assign_task", { taskUuid, agentUuid: to.actorUuid }))
          .toMatchObject({ isError: false });
      }],
      ["a PM agent that assigns its own task to itself, through chorus_pm_assign_task", () => bob, async (taskUuid, to) => {
        expect(await mcpTools((server) => registerPmTools(server, to)).call("chorus_pm_assign_task", { taskUuid, agentUuid: to.actorUuid }))
          .toMatchObject({ isError: false });
      }],
    ];

    it.each(assigners)("%s", async (_name, owner, assign) => {
      const taskUuid = await assignedTask(owner(), { instanceUuid: await instanceOf(owner()), cwdSource: "project_fixed", cwdHost: HOST, runtimeCwd: "/fixed" });
      const before = await taskRow(taskUuid);
      expect(before).toMatchObject({ assigneeType: "agent_instance", cwdSource: "project_fixed", cwdHost: HOST, runtimeCwd: "/fixed" });

      await assign(taskUuid, owner());

      const row = await taskRow(taskUuid);
      expect(row).toMatchObject({ status: "assigned", ...ownedBy(owner()), ...NO_PIN });
      expect(row.assignedAt!.getTime()).toBeGreaterThan(before.assignedAt!.getTime());
    });
  });
});
