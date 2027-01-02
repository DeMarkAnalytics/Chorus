import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import type { PrismaClient, Task } from "@/generated/prisma/client";
import type { AgentAuthContext, AuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as AuthContext | null }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<object>(), getAuthContext: async () => state.auth }));

import { claimTaskToAgentAction, setTaskBlockAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { forceMoveTaskToColumnAction, moveTaskToColumnAction } from "@/app/(dashboard)/projects/[uuid]/tasks/actions";
import { GET as availableWork } from "@/app/api/projects/[uuid]/available/route";
import { eventBus } from "@/lib/event-bus";
import { DELETE, PUT } from "@/app/api/tasks/[uuid]/block/route";
import { PATCH } from "@/app/api/tasks/[uuid]/route";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPublicTools } from "@/mcp/tools/public";
import { enablePresence } from "@/mcp/tools/presence";
import { pinActivityValue, resolveAssignmentTarget, type AssignmentPin } from "@/services/assignment-target.service";
import { getWakeRecoveryDelivery } from "@/services/daemon-session.service";
import { handleActivity, recoverTaskAssignments } from "@/services/notification-listener";
import { closeProposal } from "@/services/proposal.service";
import { handoffTask } from "@/services/task-handoff.service";
import { clearTaskBlock, pollTaskBlocks, setTaskBlock } from "@/services/task-block.service";
import { claimTaskWithAssignmentActivity, forceUpdateTask, getTask, updateTask } from "@/services/task.service";
import { callRoute, createWorld, mcpTools, migrationSql, isOperation, pauseAtQuery, startDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

const REASON = "Waiting for the sample files";
const HOST = "river";
const endTime = () => new Date(Date.now() + 60_000).toISOString();

describe("manual task blocks on PGlite", { timeout: 30_000 }, () => {
  let backend: Awaited<ReturnType<typeof startDatabase>>;
  let db: PrismaClient;
  let world: World;
  let worker: AgentAuthContext;
  let helper: AgentAuthContext;

  beforeAll(async () => {
    backend = await startDatabase();
    db = backend.db;
    state.db = db;
  }, 60_000);
  afterAll(async () => { await backend?.stop(); }, 60_000);
  beforeEach(async () => {
    world = await createWorld(db);
    worker = await world.newAgent("Ari", ["developer_agent"]);
    helper = await world.newAgent("Sage", ["developer_agent"]);
    state.auth = world.person;
  });

  const newTask = async (over: Partial<Task> = {}) => (await db.task.create({ data: {
    companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "Prepare samples",
    createdByUuid: world.person.actorUuid, ...over,
  } })).uuid;
  const row = (uuid: string) => db.task.findUniqueOrThrow({ where: { uuid } });
  const read = (uuid: string) => getTask(world.companyUuid, uuid, world.person);
  const activities = (uuid: string) => db.activity.findMany({ where: { targetUuid: uuid }, orderBy: { id: "asc" } });
  const notices = (uuid: string) => db.notification.findMany({ where: { entityUuid: uuid }, orderBy: { id: "asc" } });
  const turns = (uuid: string) => db.daemonSessionTurn.findMany({
    where: { session: { agentUuid: worker.actorUuid }, wakeContext: { path: ["notification", "entityUuid"], equals: uuid } },
    include: { session: true },
  });
  const owned = { assigneeType: "agent", get assigneeUuid() { return worker.actorUuid; } };
  const actor = () => ({ actorType: "user", actorUuid: world.person.actorUuid, auth: world.person });
  const tool = (auth = worker) => mcpTools(server => {
    enablePresence(server, auth);
    registerPublicTools(server, auth);
    registerDeveloperTools(server, auth);
  });
  const assign = (taskUuid: string, extra: AssignmentPin & { assigneeUuid?: string } = {}) =>
    claimTaskWithAssignmentActivity({
      companyUuid: world.companyUuid, taskUuid, ...owned, ...extra,
    }, { ...actor(), value: pinActivityValue(worker.actorUuid, extra) });

  async function online(cwd: string, host = HOST) {
    const place = { companyUuid: world.companyUuid, agentUuid: worker.actorUuid, host, cwd };
    const instance = await db.agentInstance.create({ data: place });
    const connection = await db.daemonConnection.create({
      data: { ...place, agentInstanceUuid: instance.uuid, clientType: "claude_code", status: "online" },
    });
    return { instanceUuid: instance.uuid, connectionUuid: connection.uuid };
  }

  it("sets, replaces and clears through both entry points, preserving when and by whom it was set", async () => {
    const uuid = await newTask();
    const until = endTime();
    const waitingOn = { type: "agent", uuid: helper.actorUuid };
    expect(await callRoute(PUT, { uuid }, { reason: REASON, waitingOn, until }, "PUT"))
      .toMatchObject({ status: 200, body: { data: { reason: REASON, waitingOn: { ...waitingOn, name: "Sage" }, until } } });
    const initial = (await read(uuid))!.block!;
    expect(await tool().call("chorus_set_task_block", { taskUuid: uuid, block: { reason: REASON, waitingOn, until } }))
      .toMatchObject({ isError: false });
    expect((await activities(uuid)).map(a => a.action)).toEqual(["blocked"]);
    expect(await tool().call("chorus_set_task_block", { taskUuid: uuid, block: { reason: "Revised" } }))
      .toMatchObject({ isError: false });
    expect((await read(uuid))?.block).toEqual({ ...initial, reason: "Revised", waitingOn: null, until: null });
    expect((await activities(uuid)).map(a => a.action)).toEqual(["blocked", "block_changed"]);
    expect(await callRoute(DELETE, { uuid }, undefined, "DELETE")).toMatchObject({ status: 200, body: { data: { cleared: true } } });
    expect(await tool().call("chorus_set_task_block", { taskUuid: uuid, block: null }))
      .toEqual({ isError: false, text: '{"cleared":false}' });
  });

  it("validates the caller, task, recipient, reason and end time", async () => {
    const uuid = await newTask();
    for (const input of [
      { reason: " " }, { reason: "x".repeat(501) }, { reason: REASON, until: "2099-01-01T12:00:00" },
      { reason: REASON, until: new Date(0).toISOString() },
      { reason: REASON, waitingOn: { type: "user", uuid: world.outsider.actorUuid } },
    ]) {
      expect(await callRoute(PUT, { uuid }, input, "PUT")).toMatchObject({ status: 400 });
    }
    expect(await callRoute(PUT, { uuid: await newTask({ status: "done" }) }, { reason: REASON }, "PUT"))
      .toMatchObject({ status: 409 });
    state.auth = null;
    expect(await callRoute(DELETE, { uuid }, undefined, "DELETE")).toMatchObject({ status: 401 });
    state.auth = world.outsider;
    expect(await callRoute(PUT, { uuid }, { reason: REASON }, "PUT")).toMatchObject({ status: 404 });
    await db.projectMember.create({ data: { companyUuid: world.companyUuid, projectUuid: world.projectUuid, userUuid: world.outsider.actorUuid, role: "viewer" } });
    state.auth = { ...world.outsider };
    expect(await callRoute(PUT, { uuid }, { reason: REASON }, "PUT")).toMatchObject({ status: 403 });
    const readOnly: AgentAuthContext = { ...worker, permissions: ["task:read"] };
    state.auth = readOnly;
    expect(await callRoute(PUT, { uuid }, { reason: REASON }, "PUT")).toMatchObject({ status: 403 });
    expect(tool(readOnly).names).not.toContain("chorus_set_task_block");
    const elsewhere = await createWorld(db);
    state.auth = elsewhere.person;
    expect(await callRoute(DELETE, { uuid }, undefined, "DELETE")).toMatchObject({ status: 404 });
  });

  it("tells the task panel why it refuses a block, and answers null for a cleared one", async () => {
    const uuid = await newTask();
    state.auth = world.person;
    const outsider = { type: "user", uuid: world.outsider.actorUuid };
    expect(await setTaskBlockAction(uuid, { reason: REASON, waitingOn: outsider })).toMatchObject({ success: false, reason: "recipientWithoutAccess" });
    expect(await setTaskBlockAction(uuid, { reason: REASON, until: new Date(0).toISOString() })).toMatchObject({ success: false, reason: "endTimePast" });
    expect(await setTaskBlockAction(await newTask({ status: "done" }), { reason: REASON })).toMatchObject({ success: false, reason: "finished" });
    expect(await setTaskBlockAction(uuid, { reason: REASON })).toMatchObject({ success: true, data: { reason: REASON } });
    expect(await setTaskBlockAction(uuid, null)).toEqual({ success: true, data: null });
  });

  it("notifies each new waiting-on actor once and keeps the block after that actor is deleted", async () => {
    const uuid = await newTask();
    const waitingOn = { type: "agent" as const, uuid: helper.actorUuid };
    await setTaskBlock(world.person, uuid, { reason: REASON, waitingOn });
    await setTaskBlock(world.person, uuid, { reason: "More detail", until: endTime(), waitingOn });
    expect(await notices(uuid)).toMatchObject([{ action: "mentioned", recipientUuid: helper.actorUuid }]);
    expect(await db.mention.count({ where: { companyUuid: world.companyUuid } })).toBe(0);
    await db.agent.delete({ where: { uuid: helper.actorUuid } });
    expect((await read(uuid))?.block).toMatchObject({ reason: "More detail", waitingOn: null, waitingOnUnavailable: true });
    state.auth = world.person;
    expect(await setTaskBlockAction(uuid, { reason: "Revised details", waitingOn: "unchanged" }))
      .toMatchObject({ success: true, data: { reason: "Revised details", waitingOn: null, waitingOnUnavailable: true } });
    await setTaskBlock(world.person, uuid, { reason: REASON, waitingOn: { type: "user", uuid: world.person.actorUuid } });
    expect(await notices(uuid)).toHaveLength(1);
    await clearTaskBlock(world.person, uuid);
    expect(await setTaskBlockAction(uuid, { reason: "Stale edit", waitingOn: "unchanged" }))
      .toMatchObject({ success: false });
    expect((await read(uuid))?.block).toBeNull();
  });

  it("refuses both agent starts and gives a person both blockers before a forced start", async () => {
    await online("/samples");
    const uuid = await newTask({ status: "assigned", ...owned });
    const waitingOn = { type: "agent" as const, uuid: helper.actorUuid };
    const until = endTime();
    await setTaskBlock(world.person, uuid, { reason: REASON, waitingOn, until });
    const dependencyUuid = await newTask({ title: "Prepare fixtures" });
    await db.taskDependency.create({ data: { taskUuid: uuid, dependsOnUuid: dependencyUuid } });
    for (const [name, args] of [
      ["chorus_update_task", {}], ["chorus_report_work", { report: "I checked the fixtures." }],
    ] as const) {
      const answer = await tool().call(name, { taskUuid: uuid, status: "in_progress", ...args });
      expect(answer.isError).toBe(true);
      for (const value of [REASON, "Sage", until]) expect(answer.text).toContain(value);
      expect((await row(uuid)).status).toBe("assigned");
    }
    expect(await callRoute(PATCH, { uuid }, { status: "in_progress" }, "PATCH")).toMatchObject({
      status: 409, body: { block: { reason: REASON, waitingOn: { name: "Sage" }, until }, blockers: [{ uuid: dependencyUuid }] },
    });
    expect(await callRoute(PATCH, { uuid }, { status: "in_progress", force: true }, "PATCH"))
      .toMatchObject({ status: 200, body: { data: { status: "in_progress" } } });
    expect((await read(uuid))?.block?.reason).toBe(REASON);
    const audit = (await activities(uuid)).find(a => a.action === "force_status_change");
    expect(JSON.parse(audit?.value as string)).toMatchObject({ block: { reason: REASON } });
    expect(await notices(uuid)).toMatchObject([{ recipientUuid: helper.actorUuid }]);
    expect(await turns(uuid)).toEqual([]);
  });

  it.each([false, true])("rejects starting an unassigned open task through PATCH (blocked %s)", async (blocked) => {
    const uuid = await newTask();
    if (blocked) await setTaskBlock(world.person, uuid, { reason: REASON });
    for (const force of [false, true]) {
      expect(await callRoute(PATCH, { uuid }, { status: "in_progress", force }, "PATCH"))
        .toMatchObject({ status: 400 });
    }
    expect(await row(uuid)).toMatchObject({ status: "open", assigneeUuid: null });
  });

  it("offers Start anyway on the board for an unassigned task with only a flag", async () => {
    const uuid = await newTask();
    await setTaskBlock(world.person, uuid, { reason: REASON });
    expect(await moveTaskToColumnAction(uuid, "in_progress", world.projectUuid, "open"))
      .toMatchObject({ success: false, blocked: true, blockers: [], block: { reason: REASON } });
    expect(await forceMoveTaskToColumnAction(uuid, "in_progress")).toMatchObject({ success: true });
    expect(await row(uuid)).toMatchObject({ status: "in_progress", assigneeUuid: null, blockedReason: REASON });
  });

  it.each(["PATCH", "board"])("wakes the assigned agent once on Start anyway through %s, then again on clear", async (entry) => {
    await online("/first");
    const pinned = await online("/samples");
    const uuid = await newTask({ ideaUuid: await world.newIdea() });
    const until = entry === "PATCH" ? endTime() : undefined;
    await setTaskBlock(world.person, uuid, { reason: REASON, until });
    await assign(uuid, { instanceUuid: pinned.instanceUuid });
    const pending = (await row(uuid)).assignmentActivityUuid;
    expect(pending).toBeTruthy();

    if (entry === "PATCH") {
      expect(await callRoute(PATCH, { uuid }, { status: "in_progress", force: true }, "PATCH"))
        .toMatchObject({ status: 200, body: { data: { status: "in_progress" } } });
    } else {
      expect(await forceMoveTaskToColumnAction(uuid, "in_progress")).toMatchObject({ success: true });
    }

    // Process the delayed delivery through the durable assignment listener.
    await recoverTaskAssignments();
    expect(await db.taskAssignmentDelivery.findUnique({ where: { activityUuid: pending! } }))
      .toMatchObject({ deliveredAt: expect.any(Date), notificationUuid: null });
    expect(await row(uuid)).toMatchObject({ status: "in_progress", blockedReason: REASON, assignmentActivityUuid: null });
    const [notice] = await notices(uuid);
    const person = await db.user.findUniqueOrThrow({ where: { uuid: world.person.actorUuid } });
    expect(notice).toMatchObject({ action: "mentioned", recipientUuid: worker.actorUuid });
    expect(notice.message?.split("\n")).toEqual([
      `${person.name} started "Prepare samples" although it is blocked.`,
      `Reason: ${REASON}`,
      ...(until ? [`End time: ${until}`] : []),
      "The blocked flag is still set.",
      "You can work on it now.",
    ]);
    const [start] = await turns(uuid);
    expect(start).toMatchObject({
      trigger: "mentioned",
      session: { sessionId: `task:${uuid}`, originConnectionUuid: pinned.connectionUuid, runtimeCwd: "/samples" },
    });
    expect(await notices(uuid)).toHaveLength(1);
    expect(await turns(uuid)).toHaveLength(1);

    await clearTaskBlock(world.person, uuid);
    await recoverTaskAssignments();
    expect(await notices(uuid)).toMatchObject([
      { uuid: notice.uuid },
      { action: "mentioned", message: expect.stringContaining('unblocked "Prepare samples"') },
    ]);
    expect(await turns(uuid)).toHaveLength(2);
    expect((await read(uuid))?.block).toBeNull();
  });

  it("routes a combined rename, relink and forced start to the saved Idea", async () => {
    const previous = await online("/previous");
    const next = await online("/next");
    const previousIdea = await world.newIdea();
    const nextIdea = await world.newIdea();
    for (const [ideaUuid, instanceUuid] of [[previousIdea, previous.instanceUuid], [nextIdea, next.instanceUuid]]) {
      await db.idea.update({
        where: { uuid: ideaUuid },
        data: { assigneeType: "agent_instance", assigneeUuid: instanceUuid },
      });
    }
    const uuid = await newTask({ ideaUuid: previousIdea, status: "assigned", ...owned });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    const title = "Prepare revised samples";
    expect(await callRoute(PATCH, { uuid }, { title, ideaUuid: nextIdea, status: "in_progress", force: true }, "PATCH"))
      .toMatchObject({ status: 200, body: { data: { title, status: "in_progress" } } });
    expect(await row(uuid)).toMatchObject({ ideaUuid: nextIdea, blockedReason: REASON });
    expect(await notices(uuid)).toMatchObject([{
      entityTitle: title, message: expect.stringContaining(`started "${title}"`),
    }]);
    expect(await turns(uuid)).toMatchObject([{
      trigger: "mentioned",
      session: {
        title: `Task: ${title}`, sessionId: `task:${uuid}`, directIdeaUuid: nextIdea,
        originConnectionUuid: next.connectionUuid, runtimeCwd: "/next",
      },
    }]);
  });

  it("delivers the relinked task's wake when its prior session outlives the old Idea", async () => {
    const previous = await online("/previous");
    const next = await online("/next");
    const previousIdea = await world.newIdea();
    const nextIdea = await world.newIdea();
    const uuid = await newTask({ status: "assigned", ...owned });
    const existing = await db.daemonSession.create({ data: {
      companyUuid: world.companyUuid, agentUuid: worker.actorUuid, sessionId: `task:${uuid}`,
      directIdeaUuid: previousIdea, originConnectionUuid: previous.connectionUuid, runtimeCwd: "/previous",
    } });
    await db.idea.delete({ where: { uuid: previousIdea } });
    await db.idea.update({
      where: { uuid: nextIdea },
      data: { assigneeType: "agent_instance", assigneeUuid: next.instanceUuid },
    });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    expect(await callRoute(PATCH, { uuid }, { ideaUuid: nextIdea, status: "in_progress", force: true }, "PATCH"))
      .toMatchObject({ status: 200 });
    const [wake] = await turns(uuid);
    expect(wake).toMatchObject({ sessionUuid: existing.uuid, wakeTargetConnectionUuid: next.connectionUuid });
    expect(await getWakeRecoveryDelivery(world.companyUuid, worker.actorUuid, next.connectionUuid, wake.uuid))
      .toMatchObject({ turnUuid: wake.uuid, runtimeCwd: "/next" });
  });

  it.each(["unfinished dependency only", "unassigned", "person"])("does not wake anyone on Start anyway with %s", async (mode) => {
    await online("/samples");
    const assignee = mode === "unassigned" ? {} : mode === "person"
      ? { status: "assigned", assigneeType: "user", assigneeUuid: world.person.actorUuid }
      : { status: "assigned", ...owned };
    const uuid = await newTask(assignee);
    if (mode === "unfinished dependency only") {
      await db.taskDependency.create({ data: { taskUuid: uuid, dependsOnUuid: await newTask() } });
    } else {
      await setTaskBlock(world.person, uuid, { reason: REASON });
    }
    expect(await forceMoveTaskToColumnAction(uuid, "in_progress")).toMatchObject({ success: true });
    expect(await notices(uuid)).toEqual([]);
    expect(await turns(uuid)).toEqual([]);
  });

  it("retries the forced start with the new owner if it changed before the lock", async () => {
    const uuid = await newTask({ status: "assigned", ...owned });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    const pause = pauseAtQuery(db, { after: isOperation("Task", "findUnique") });
    state.db = pause.client;
    const starting = forceUpdateTask(uuid, { status: "in_progress" }, actor(), "assigned");
    await pause.reached;
    try {
      state.db = db;
      await assign(uuid, { assigneeUuid: helper.actorUuid });
    } finally {
      pause.resume();
    }
    expect(await starting).toMatchObject({ status: "in_progress" });
    await recoverTaskAssignments();
    expect(await notices(uuid)).toMatchObject([{ action: "mentioned", recipientUuid: helper.actorUuid }]);
    expect((await activities(uuid)).filter(activity => activity.action === "force_status_change")).toHaveLength(1);
  });

  it("checks editor access to the current project before waking an agent on a moved task", async () => {
    const projectUuid = await world.newProject("Private destination");
    await db.projectMember.create({ data: {
      companyUuid: world.companyUuid, projectUuid: world.projectUuid, userUuid: world.outsider.actorUuid, role: "editor",
    } });
    const uuid = await newTask({ status: "assigned", ...owned });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    const pause = pauseAtQuery(db, { after: isOperation("Task", "findUnique") });
    state.db = pause.client;
    const starting = forceUpdateTask(uuid, { status: "in_progress" }, {
      actorType: "user", actorUuid: world.outsider.actorUuid, auth: world.outsider,
    }, "assigned").catch(error => error);
    await pause.reached;
    try {
      state.db = db;
      await db.task.update({ where: { uuid }, data: { projectUuid } });
    } finally {
      pause.resume();
    }
    expect(await starting).toMatchObject({ status: 404 });
    expect(await row(uuid)).toMatchObject({ status: "assigned", projectUuid, blockedReason: REASON });
    expect(await notices(uuid)).toEqual([]);
    expect(await turns(uuid)).toEqual([]);
  });

  it("rolls back the task, notification and pending assignment marker if saving the wake fails", async () => {
    await online("/samples");
    const uuid = await newTask();
    await setTaskBlock(world.person, uuid, { reason: REASON });
    await assign(uuid);
    const { assignmentActivityUuid } = await row(uuid);
    state.db = db.$extends({ query: { notification: {
      async create({ args, query }) {
        await query(args);
        throw new Error("Failed to save wake");
      },
    } } });
    try {
      await expect(forceUpdateTask(uuid, { status: "in_progress" }, actor(), "assigned")).rejects.toThrow("Failed to save wake");
    } finally {
      state.db = db;
    }
    expect(await row(uuid)).toMatchObject({ status: "assigned", assignmentActivityUuid });
    expect((await activities(uuid)).some(activity => activity.action === "force_status_change")).toBe(false);
    expect(await notices(uuid)).toEqual([]);
    expect(await turns(uuid)).toEqual([]);
  });

  it("keeps the start and wake when live publication fails after commit", async () => {
    await online("/samples");
    const uuid = await newTask({ status: "assigned", ...owned });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    const publicationFailed = vi.fn();
    state.db = db.$extends({ query: { notification: {
      count() {
        publicationFailed();
        throw new Error("Live publication failed");
      },
    } } });
    try {
      await expect(forceUpdateTask(uuid, { status: "in_progress" }, actor(), "assigned"))
        .resolves.toMatchObject({ status: "in_progress" });
    } finally {
      state.db = db;
    }
    expect(publicationFailed).toHaveBeenCalledOnce();
    expect(await notices(uuid)).toMatchObject([{ action: "mentioned", recipientUuid: worker.actorUuid }]);
    expect(await turns(uuid)).toHaveLength(1);
  });

  it("prints the flag without an empty dependency heading for an agent start", async () => {
    const uuid = await newTask({ status: "assigned", ...owned });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    const result = await tool().call("chorus_update_task", { taskUuid: uuid, status: "in_progress" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(REASON);
    expect(result.text).not.toContain("Blockers:");
  });

  it("filters both discovery lists before calculating totals and exposes the compact flag", async () => {
    const blocked = await newTask();
    const available = await newTask();
    await setTaskBlock(world.person, blocked, { reason: REASON });
    for (const name of ["chorus_get_available_tasks", "chorus_get_unblocked_tasks"]) {
      const result = await tool().call(name, { projectUuid: world.projectUuid });
      expect(JSON.parse(result.text)).toMatchObject({ tasks: [{ uuid: available }], total: 1 });
    }
    const result = await tool().call("chorus_list_tasks", { projectUuid: world.projectUuid });
    expect(JSON.parse(result.text).tasks).toContainEqual(expect.objectContaining({ uuid: blocked, blocked: true }));
    await assign(blocked);
    const tracker = await tool().call("chorus_get_my_assignments", {});
    expect(JSON.parse(tracker.text).taskTracker[world.projectUuid].tasks)
      .toContainEqual(expect.objectContaining({ uuid: blocked, blocked: true }));
  });

  it("lists manually blocked work for a person and omits it for an agent key", async () => {
    const blocked = await newTask();
    const available = await newTask();
    await setTaskBlock(world.person, blocked, { reason: REASON });
    const params = { uuid: world.projectUuid };
    const forPerson = await callRoute(availableWork, params, undefined, "GET");
    expect(forPerson.status).toBe(200);
    expect(forPerson.body.data.tasks.map((task: Task) => task.uuid)).toEqual(expect.arrayContaining([blocked, available]));

    state.auth = worker;
    const forAgent = await callRoute(availableWork, params, undefined, "GET");
    expect(forAgent.status).toBe(200);
    expect(forAgent.body.data.tasks).toMatchObject([{ uuid: available }]);
  });

  it.each([false, true])("honors the dashboard assignment pin and block (blocked %s)", async (blocked) => {
    const uuid = await newTask({ ideaUuid: await world.newIdea() });
    await online("/other");
    const picked = await online("/picked");
    if (blocked) await setTaskBlock(world.person, uuid, { reason: REASON });

    const emitted = vi.spyOn(eventBus, "emit");
    try {
      expect(await claimTaskToAgentAction(uuid, worker.actorUuid, picked.instanceUuid)).toEqual({ success: true });
      type ActivityEvent = Parameters<typeof handleActivity>[0] & { durableAssignment?: boolean };
      for (const [channel, payload] of emitted.mock.calls) {
        const event = payload as ActivityEvent;
        if (channel === "activity" && event.targetUuid === uuid && !event.durableAssignment) await handleActivity(event);
      }
      await recoverTaskAssignments();

      if (blocked) {
        expect(await notices(uuid)).toEqual([]);
        expect(await turns(uuid)).toEqual([]);
        await db.daemonConnection.update({ where: { uuid: picked.connectionUuid }, data: { status: "offline" } });
        await db.daemonConnection.update({ where: { uuid: picked.connectionUuid }, data: { status: "online" } });
        await recoverTaskAssignments();
        expect(await notices(uuid)).toEqual([]);
        expect(await turns(uuid)).toEqual([]);
        expect(await clearTaskBlock(world.person, uuid)).toEqual({ cleared: true });
      }

      await recoverTaskAssignments();
      const action = blocked ? "mentioned" : "task_assigned";
      expect(await notices(uuid)).toMatchObject([{ action, recipientUuid: worker.actorUuid }]);
      expect(await turns(uuid)).toMatchObject([{
        trigger: action, session: { originConnectionUuid: picked.connectionUuid, runtimeCwd: "/picked" },
      }]);
    } finally {
      emitted.mockRestore();
    }
  });

  it("keeps branch and PR guidance when handing off a blocked task", async () => {
    const uuid = await newTask({ status: "in_progress", ...owned });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    await handoffTask({
      companyUuid: world.companyUuid, taskUuid: uuid, agentUuid: helper.actorUuid,
      reason: "Sage will look after the sample files.", actor: { type: "user", uuid: world.person.actorUuid }, auth: world.person,
    });
    const comment = await db.comment.findFirstOrThrow({ where: { targetUuid: uuid } });
    expect(comment.content).toContain("Look for an existing branch or PR before you start.");
    expect(comment.content).toContain("This task is blocked, and you will receive a message when the block clears.");
    expect(comment.content).not.toContain("then set the task to in_progress");
  });

  it("keeps the flag on reassignment and review return and clears it on finishing and reopening", async () => {
    const uuid = await newTask({ status: "assigned", ...owned });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    await updateTask(uuid, { status: "open" }, actor(), "assigned");
    await assign(uuid, { assigneeUuid: helper.actorUuid });
    expect((await row(uuid)).blockedReason).toBe(REASON);
    await db.task.update({ where: { uuid }, data: { status: "to_verify" } });
    expect((await updateTask(uuid, { status: "in_progress" }, actor(), "to_verify")).block?.reason).toBe(REASON);
    await updateTask(uuid, { status: "to_verify" }, actor(), "in_progress");
    await updateTask(uuid, { status: "done" }, actor(), "to_verify");
    expect((await updateTask(uuid, { status: "in_progress" }, actor(), "done")).block).toBeNull();

    await setTaskBlock(world.person, uuid, { reason: REASON });
    expect((await updateTask(uuid, { status: "closed" }, actor(), "in_progress")).block).toBeNull();

    const proposalUuid = await world.newProposal([await world.newIdea()], { status: "pending" });
    const design = await newTask({ proposalUuid, isDesign: true });
    await setTaskBlock(world.person, design, { reason: REASON });
    await closeProposal(proposalUuid, world.person.actorUuid, "Withdrawn", world.person);
    expect(await row(design)).toMatchObject({ status: "closed", blockedAt: null, blockedReason: null });
  });

  it.each(["plain", "task pin", "fixed project", "root pin", "competing Idea pins", "idea owner"])(
    "routes an unblock with no existing task session like an assignment (%s)", async (mode) => {
      const first = await online("/first", mode === "competing Idea pins" ? "ridge" : HOST);
      const chosen = await online("/chosen");
      const root = await world.newIdea();
      const idea = await world.newIdea();
      await db.idea.update({ where: { uuid: idea }, data: { parentUuid: root, ...(mode === "idea owner" && owned) } });
      if (mode === "competing Idea pins") {
        await db.idea.update({ where: { uuid: idea }, data: { assigneeType: "agent_instance", assigneeUuid: first.instanceUuid } });
      }
      if (mode === "root pin" || mode === "competing Idea pins") {
        await db.idea.update({ where: { uuid: root }, data: { assigneeType: "agent_instance", assigneeUuid: chosen.instanceUuid } });
      }
      if (mode === "fixed project") {
        await db.projectAgentCwdPreference.create({ data: {
          companyUuid: world.companyUuid, userUuid: world.person.actorUuid, projectUuid: world.projectUuid,
          agentUuid: worker.actorUuid, host: HOST, cwd: "/saved-work",
        } });
      }
      const control = await newTask({ ideaUuid: idea });
      const blocked = await newTask({ ideaUuid: idea });
      const pin = async (uuid: string) => resolveAssignmentTarget(
        world.person, await row(uuid), worker.actorUuid, mode === "task pin" ? chosen.instanceUuid : null, uuid,
      );
      await setTaskBlock(world.person, blocked, { reason: REASON });
      await assign(control, await pin(control));
      await assign(blocked, await pin(blocked));
      await recoverTaskAssignments();
      expect(await notices(blocked)).toEqual([]);
      expect(await clearTaskBlock(helper, blocked)).toEqual({ cleared: true });
      await recoverTaskAssignments();

      const [assignment] = await turns(control);
      const [unblock] = await turns(blocked);
      expect(unblock).toMatchObject({
        trigger: "mentioned",
        session: {
          sessionId: `task:${blocked}`, originConnectionUuid: assignment.session.originConnectionUuid,
          runtimeCwd: assignment.session.runtimeCwd,
        },
      });
      expect(assignment.session.sessionId).toBe(`task:${control}`);
      if (mode === "root pin" || mode === "competing Idea pins" || mode === "task pin") expect(unblock.session.originConnectionUuid).toBe(chosen.connectionUuid);
      if (mode === "fixed project") expect(unblock.session.runtimeCwd).toBe("/saved-work");
      if (mode === "plain") expect([first.connectionUuid, chosen.connectionUuid]).toContain(unblock.session.originConnectionUuid);
      expect(await notices(blocked)).toHaveLength(1);
    },
  );

  it.each([false, true])("resumes the online task session unless a pin takes precedence (pin %s)", async (pinned) => {
    const idea = await world.newIdea();
    const other = await online("/idea-work");
    const existing = await online("/existing-work");
    const uuid = await newTask({ ideaUuid: idea });
    await assign(uuid, { instanceUuid: existing.instanceUuid });
    await recoverTaskAssignments();
    const [original] = await turns(uuid);
    await db.daemonSession.create({ data: {
      companyUuid: world.companyUuid, agentUuid: worker.actorUuid, sessionId: idea, originConnectionUuid: other.connectionUuid,
      runtimeCwd: "/idea-work",
    } });
    await db.task.update({ where: { uuid }, data: pinned ? {
      assigneeType: "agent_instance", assigneeUuid: other.instanceUuid,
    } : owned });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    await clearTaskBlock(world.person, uuid);
    const unblock = (await turns(uuid)).find(turn => turn.trigger === "mentioned");
    expect(unblock).toMatchObject({ session: {
      uuid: original.session.uuid,
      originConnectionUuid: pinned ? other.connectionUuid : existing.connectionUuid,
      runtimeCwd: pinned ? "/idea-work" : "/existing-work",
    } });
  });

  it("clears once ahead of a delayed assignment and stores the offline notice unread without a turn", async () => {
    const uuid = await newTask();
    await setTaskBlock(world.person, uuid, { reason: REASON });
    await assign(uuid);
    const results = await Promise.all([clearTaskBlock(world.person, uuid), clearTaskBlock(helper, uuid)]);
    expect(results.filter(r => r.cleared)).toHaveLength(1);
    await recoverTaskAssignments();
    expect(await notices(uuid)).toMatchObject([{ action: "mentioned", recipientUuid: worker.actorUuid, readAt: null }]);
    expect(await turns(uuid)).toEqual([]);
    expect((await row(uuid)).assignmentActivityUuid).toBeNull();
  });

  it("cancels a pending assignment when the pinned agent clears its own flag", async () => {
    const uuid = await newTask();
    const { instanceUuid } = await online("/samples");
    await setTaskBlock(world.person, uuid, { reason: REASON });
    await assign(uuid, { instanceUuid });
    expect((await row(uuid)).assignmentActivityUuid).not.toBeNull();

    expect(await clearTaskBlock(worker, uuid)).toEqual({ cleared: true });
    expect((await row(uuid)).assignmentActivityUuid).toBeNull();
    await recoverTaskAssignments();
    expect(await notices(uuid)).toEqual([]);
    expect(await turns(uuid)).toEqual([]);
  });

  it("preserves a person's pending assignment notification after self-clear", async () => {
    const uuid = await newTask();
    await setTaskBlock(world.person, uuid, { reason: REASON });
    await claimTaskWithAssignmentActivity({
      companyUuid: world.companyUuid, taskUuid: uuid, assigneeType: "user", assigneeUuid: world.person.actorUuid,
    }, { actorType: "agent", actorUuid: helper.actorUuid });
    const { assignmentActivityUuid } = await row(uuid);
    expect(assignmentActivityUuid).not.toBeNull();

    expect(await clearTaskBlock(world.person, uuid)).toEqual({ cleared: true });
    expect((await row(uuid)).assignmentActivityUuid).toBe(assignmentActivityUuid);
    await recoverTaskAssignments();
    expect(await notices(uuid)).toMatchObject([{ action: "task_assigned", recipientUuid: world.person.actorUuid }]);
  });

  it.each(["reassigned", "closed"])("checks the locked task if it was %s after the clear read", async (change) => {
    const uuid = await newTask({ status: "assigned", ...owned });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    let reads = 0;
    const pause = pauseAtQuery(db, { after: (query) => isOperation("Task", "findFirst")(query) && ++reads === 2 });
    state.db = pause.client;
    const clearing = clearTaskBlock(world.person, uuid);
    await pause.reached;
    try {
      state.db = db;
      if (change === "reassigned") await assign(uuid, { assigneeUuid: helper.actorUuid });
      else await updateTask(uuid, { status: "closed" }, actor(), "assigned");
    } finally {
      pause.resume();
    }
    expect(await clearing).toEqual({ cleared: change === "reassigned" });
    await recoverTaskAssignments();
    expect(await notices(uuid)).toEqual(change === "reassigned"
      ? [expect.objectContaining({ action: "mentioned", recipientUuid: helper.actorUuid })] : []);
  });

  it.each(["open", "assigned", "in_progress", "to_verify"])("only wakes an eligible different owner (%s)", async (status) => {
    const uuid = await newTask({ status, ...(status !== "open" && owned) });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    await clearTaskBlock(worker, uuid);
    expect(await notices(uuid)).toEqual([]);
    await setTaskBlock(world.person, uuid, { reason: REASON });
    await clearTaskBlock(world.person, uuid);
    expect(await notices(uuid)).toHaveLength(["assigned", "in_progress"].includes(status) ? 1 : 0);
  });

  it("reports a waiting task set when clearing the flag before work can start", async () => {
    const ideaUuid = await world.newIdea();
    await db.idea.update({ where: { uuid: ideaUuid }, data: { useFeatureBranch: true } });
    const proposalUuid = await world.newProposal([ideaUuid], { status: "approved" });
    const first = await db.taskSet.create({
      data: { companyUuid: world.companyUuid, proposalUuid, position: 1, title: "First" },
    });
    const second = await db.taskSet.create({
      data: { companyUuid: world.companyUuid, proposalUuid, position: 2, title: "Second" },
    });
    await newTask({ ideaUuid, proposalUuid, taskSetUuid: first.uuid });
    const uuid = await newTask({ ideaUuid, proposalUuid, taskSetUuid: second.uuid, status: "assigned", ...owned });
    await setTaskBlock(world.person, uuid, { reason: REASON });
    await online("/samples");
    await expect(forceUpdateTask(uuid, { status: "in_progress" }, actor(), "assigned"))
      .rejects.toMatchObject({ code: "TASK_SET_WAITING" });
    expect(await notices(uuid)).toEqual([]);
    expect(await turns(uuid)).toEqual([]);
    await clearTaskBlock(world.person, uuid);
    const [notice] = await notices(uuid);
    expect(notice.action).toBe("mentioned");
    expect(notice.message).toContain("This task’s set still waits for earlier sets.");
    expect(notice.message).not.toContain("You can work on it now.");
    const refused = await tool().call("chorus_update_task", { taskUuid: uuid, status: "in_progress" });
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.text)).toMatchObject({ error: { code: "TASK_SET_WAITING" } });
  });

  it("expires subsequent pages in one run even when the first page has failures", async () => {
    const failed = await newTask();
    const next = await newTask();
    const firstEnd = endTime();
    const laterEnd = new Date(new Date(firstEnd).getTime() + 1_000);
    await setTaskBlock(world.person, failed, { reason: REASON, until: firstEnd });
    await setTaskBlock(world.person, next, { reason: REASON, until: laterEnd.toISOString() });
    await db.task.createMany({ data: Array.from({ length: 105 }, (_, index) => ({
      companyUuid: world.companyUuid, projectUuid: world.projectUuid, createdByUuid: world.person.actorUuid,
      title: `Backlog item ${index}`, blockedAt: new Date(), blockedUntil: laterEnd, blockedReason: REASON,
    })) });

    const failure = vi.fn();
    state.db = db.$extends({ query: { task: {
      update({ args, query }) {
        if (args.where.uuid === failed) {
          failure();
          throw new Error("Fixture write failed");
        }
        return query(args);
      },
    } } });
    try {
      await pollTaskBlocks(laterEnd);
    } finally {
      state.db = db;
    }
    expect(failure).toHaveBeenCalledTimes(1);
    expect(await db.task.findMany({
      where: { companyUuid: world.companyUuid, blockedAt: { not: null } }, select: { uuid: true },
    })).toEqual([{ uuid: failed }]);
  });

  it("expires only due flags and wakes a single connection after a server restart", async () => {
    await online("/a");
    await online("/b");
    const due = await newTask({ status: "assigned", ...owned });
    const later = await newTask({ status: "assigned", ...owned });
    const until = endTime();
    await setTaskBlock(world.person, due, { reason: REASON, until });
    await setTaskBlock(world.person, later, { reason: REASON, until });
    await setTaskBlock(world.person, later, { reason: REASON, until: new Date(Date.now() + 120_000).toISOString() });
    await pollTaskBlocks(new Date(until));
    await pollTaskBlocks(new Date(until));
    expect((await read(due))?.block).toBeNull();
    expect((await read(later))?.block).not.toBeNull();
    expect(await notices(due)).toEqual([expect.objectContaining({
      action: "mentioned", actorType: "system", actorUuid: "system", actorName: "Chorus",
      message: expect.stringContaining("its end time was reached"),
    })]);
    expect(await turns(due)).toHaveLength(1);
    const expired = (await activities(due)).find(a => a.action === "unblocked");
    expect(expired?.actorType).toBe("system");
    expect(expired?.value).toMatchObject({ reason: "end_time" });
  });
});

it("applies the additive migration to existing tasks", { timeout: 30_000 }, async () => {
  const db = new PGlite();
  try {
    await db.exec('CREATE TABLE "Task" ("uuid" TEXT PRIMARY KEY); INSERT INTO "Task" VALUES (\'previous-task\');');
    const migration = (await migrationSql()).find(m => m.name.endsWith("_task_block"));
    await db.exec(migration!.sql);
    expect((await db.query('SELECT "uuid", "blockedAt", "blockedReason", "blockedUntil" FROM "Task"')).rows)
      .toEqual([{ uuid: "previous-task", blockedAt: null, blockedReason: null, blockedUntil: null }]);
  } finally {
    await db.close();
  }
});
