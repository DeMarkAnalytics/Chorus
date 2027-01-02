import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { TaskStartBlockedError } from "@/services/unresolved-dependencies-error";
import type { AuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));

import { getAgentQueue, type AgentQueue } from "../agent-queue.service";
import { getBlockersToClear } from "../blockers-to-clear.service";
import { startDatabase } from "../design-plugins/__tests__/design-database-kit";
import { clearTaskBlock, setTaskBlock } from "../task-block.service";
import { updateTask } from "../task.service";

const NOW = new Date("2026-03-01T12:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

let queries = 0;
let reviewerReads = 0;
let db: PrismaClient;
let stop: () => Promise<void>;

beforeAll(async () => {
  ({ db, stop } = await startDatabase(({ query }) => {
    queries += 1;
    if (query.includes('"Agent"."permissions"') && query.includes('"Agent"."ownerUuid"')) reviewerReads += 1;
  }));
  state.db = db;
}, 60_000);
afterAll(() => stop?.());

let companyUuid: string;
let owner: AuthContext;
let stranger: AuthContext;
let agentUuid: string;
let otherAgentUuid: string;
let instanceUuid: string;
let publicProject: string;
let privateProject: string;

const newProject = async (name: string, visibility: string) =>
  (await db.project.create({ data: { companyUuid, name, visibility, createdByUuid: owner.actorUuid } })).uuid;

beforeEach(async () => {
  companyUuid = (await db.company.create({ data: { name: "Queue" } })).uuid;
  const newUser = async (name: string): Promise<AuthContext> => {
    const { uuid } = await db.user.create({ data: { companyUuid, name, oidcSub: randomUUID() } });
    return { type: "user", companyUuid, actorUuid: uuid };
  };
  owner = await newUser("Owner");
  stranger = await newUser("Stranger");
  const newAgent = async (name: string) =>
    (await db.agent.create({ data: { companyUuid, name, ownerUuid: owner.actorUuid } })).uuid;
  agentUuid = await newAgent("Worker");
  otherAgentUuid = await newAgent("Zed");
  instanceUuid = (await db.agentInstance.create({ data: { companyUuid, agentUuid, host: "box", cwd: "/work" } })).uuid;
  publicProject = await newProject("Public", "public");
  privateProject = await newProject("Private", "private");
  await db.projectMember.create({ data: { companyUuid, projectUuid: privateProject, userUuid: owner.actorUuid, role: "admin" } });
});

async function newTask(title: string, data: Partial<Prisma.TaskUncheckedCreateInput> = {}): Promise<string> {
  const { uuid } = await db.task.create({ data: {
    companyUuid, projectUuid: publicProject, title, status: "assigned", createdByUuid: owner.actorUuid,
    assigneeType: "agent", assigneeUuid: agentUuid, assignedAt: ago(60), ...data,
  } });
  return uuid;
}

const newIdea = async (title: string, projectUuid = publicProject) =>
  (await db.idea.create({ data: { companyUuid, projectUuid, title, createdByUuid: owner.actorUuid } })).uuid;

const newProposal = async (inputType: string, inputUuids: string[]) =>
  (await db.proposal.create({ data: {
    companyUuid, projectUuid: publicProject, title: "Plan", inputType, inputUuids, status: "approved", createdByUuid: owner.actorUuid,
  } })).uuid;

async function checkIn(taskUuid: string, data: { agent?: string; lastActiveAt?: Date; status?: string; checkoutAt?: Date } = {}) {
  const session = await db.agentSession.create({ data: {
    companyUuid, agentUuid: data.agent ?? agentUuid, name: "s", status: data.status ?? "active", lastActiveAt: data.lastActiveAt ?? ago(1),
  } });
  await db.sessionTaskCheckin.create({ data: { sessionUuid: session.uuid, taskUuid, checkoutAt: data.checkoutAt } });
}

async function newConnection(data: { agent?: string; status?: string; lastSeenAt?: Date } = {}) {
  const connection = await db.daemonConnection.create({ data: {
    companyUuid, agentUuid: data.agent ?? agentUuid, clientType: "other", host: randomUUID(),
    status: data.status ?? "online", lastSeenAt: data.lastSeenAt ?? NOW,
  } });
  return connection.uuid;
}

async function run(
  entityType: string,
  entityUuid: string,
  data: { agent?: string; status?: string; sessionId?: string; connectionUuid?: string } = {},
) {
  const agent = data.agent ?? agentUuid;
  await db.daemonExecution.create({ data: {
    companyUuid, agentUuid: agent, connectionUuid: data.connectionUuid ?? await newConnection({ agent }),
    entityType, entityUuid, status: data.status ?? "running", sessionId: data.sessionId ?? "",
  } });
}

const read = async (viewer = owner, options: Parameters<typeof getAgentQueue>[2] = {}) => {
  const queue = await getAgentQueue(viewer, agentUuid, { now: NOW, ...options });
  if (!queue) throw new Error("no queue");
  return queue;
};
const groups = ({ now, inProgress, nextUp }: AgentQueue) => ({
  now: now.map((e) => e.title), inProgress: inProgress.map((e) => e.title), nextUp: nextUp.map((e) => e.title),
});

describe("getAgentQueue against an isolated database", () => {
  it("returns null for an unknown agent, an agent of another company and a built-in agent", async () => {
    expect(await getAgentQueue(owner, randomUUID())).toBeNull();
    expect(await getAgentQueue({ ...owner, companyUuid: randomUUID() }, agentUuid)).toBeNull();
    const builtIn = await db.agent.create({ data: { companyUuid, name: "Relay", roles: [], builtInKind: "external_comms" } });
    expect(await getAgentQueue(owner, builtIn.uuid)).toBeNull();
  });

  it("covers all three groups across two projects, in the shared order", async () => {
    const own = { projectUuid: privateProject };
    await checkIn(await newTask("now low", { status: "in_progress", priority: "low" }));
    await run("task", await newTask("now high", { ...own, status: "in_progress", priority: "high" }));
    await newTask("active low", { status: "in_progress", priority: "low", assignedAt: ago(90) });
    await newTask("active medium", { ...own, status: "in_progress" });
    await newTask("next late", { assignedAt: ago(10) });
    await newTask("next early", { ...own, assignedAt: ago(20) });
    await newTask("next high", { status: "open", priority: "high", assignedAt: null });
    await run("task", await newTask("next queued", { priority: "low" }), { status: "queued" });

    const queue = await read();
    expect(groups(queue)).toEqual({
      now: ["now high", "now low"],
      inProgress: ["active medium", "active low"],
      nextUp: ["next queued", "next high", "next early", "next late"],
    });
    expect(queue.nextUp.map((e) => e.queued)).toEqual([true, false, false, false]);
    expect(queue).toMatchObject({
      generatedAt: NOW.toISOString(),
      agent: { uuid: agentUuid, name: "Worker" },
      totals: { now: 2, inProgress: 2, nextUp: 4 },
      leftOut: 0,
    });
    expect(queue.nextUp[2]).toEqual({
      taskUuid: expect.any(String), title: "next early", status: "assigned", priority: "medium",
      projectUuid: privateProject, projectName: "Private", ideaUuid: null, ideaTitle: null,
      assignedAt: ago(20).toISOString(), pinnedTo: null, queued: false, blockers: [], ready: true,
    });
  });

  it("includes both assignee kinds and leaves out other owners and finished work", async () => {
    await newTask("agent");
    await newTask("pinned", { assigneeType: "agent_instance", assigneeUuid: instanceUuid, assignedAt: ago(50) });
    await newTask("owner's", { assigneeType: "user", assigneeUuid: owner.actorUuid });
    await newTask("other agent's", { assigneeUuid: otherAgentUuid });
    for (const status of ["to_verify", "done", "closed"]) await newTask(status, { status });
    expect(groups(await read())).toEqual({ now: [], inProgress: [], nextUp: ["agent", "pinned"] });
  });

  it("shows any task the agent works on under Now, once, whatever its status or owner", async () => {
    const both = await newTask("both", { status: "in_progress" });
    await checkIn(both);
    await run("task", both);
    await checkIn(await newTask("review", { status: "to_verify", assignedAt: ago(50) }));
    await run("task", await newTask("foreign", { assigneeUuid: otherAgentUuid, assignedAt: ago(40) }), { sessionId: "review:task:x" });
    const queue = await read();
    expect(groups(queue)).toEqual({ now: ["both", "review", "foreign"], inProgress: [], nextUp: [] });
    expect(queue.now.map((e) => [e.sources, e.assignedToAgent])).toEqual([
      [["checkin", "run"], true], [["checkin"], true], [["run"], false],
    ]);
  });

  it("ignores stale, closed and finished check-ins, and runs on dead connections", async () => {
    const status = "in_progress";
    await checkIn(await newTask("stale", { status }), { lastActiveAt: ago(61) });
    await checkIn(await newTask("closed", { status }), { status: "closed" });
    await checkIn(await newTask("checked out", { status }), { checkoutAt: ago(1) });
    await run("task", await newTask("offline", { status }), { connectionUuid: await newConnection({ status: "offline" }) });
    await run("task", await newTask("silent", { status }), { connectionUuid: await newConnection({ lastSeenAt: ago(30) }) });
    await run("task", await newTask("ended", { status }), { status: "ended" });
    await run("task", await newTask("interrupted", { status }), { status: "interrupted" });
    await run("task", await newTask("dead queue"), { status: "queued", connectionUuid: await newConnection({ status: "offline" }) });
    const queue = await read();
    expect(queue.totals).toEqual({ now: 0, inProgress: 7, nextUp: 1, waiting: 0 });
    expect(queue.nextUp[0].queued).toBe(false);
  });

  it("counts an idea run for in-progress tasks of every input idea, and for no other task", async () => {
    const [first, second, direct] = [await newIdea("First"), await newIdea("Second"), await newIdea("Direct")];
    const proposalUuid = await newProposal("idea", [first, second]);
    await newTask("planned", { status: "in_progress", proposalUuid });
    await newTask("waiting", { proposalUuid });
    await newTask("quick", { status: "in_progress", ideaUuid: direct, assignedAt: ago(50) });
    await newTask("unrelated", { status: "in_progress" });
    await newTask("from a document", { status: "in_progress", proposalUuid: await newProposal("document", [second]), assignedAt: ago(40) });
    await run("idea", second);
    await run("idea", direct);

    const queue = await read();
    expect(groups(queue)).toEqual({
      now: ["planned", "quick"], inProgress: ["unrelated", "from a document"], nextUp: ["waiting"],
    });
    expect(queue.now.map((e) => e.sources)).toEqual([["idea_run"], ["idea_run"]]);
    // The entry names the first input idea, as everywhere else.
    expect(queue.now[0]).toMatchObject({ ideaUuid: first, ideaTitle: "First" });
  });

  it("ignores proposal, document, conversation, review and queued runs of an idea", async () => {
    const ideaUuid = await newIdea("Idea");
    const proposalUuid = await newProposal("idea", [ideaUuid]);
    await newTask("task", { status: "in_progress", proposalUuid });
    await run("proposal", proposalUuid);
    await run("document", randomUUID());
    await run("daemon_session", randomUUID());
    await run("idea", ideaUuid, { sessionId: `review:idea:${ideaUuid}` });
    await run("idea", ideaUuid, { status: "queued" });
    expect(groups(await read())).toEqual({ now: [], inProgress: ["task"], nextUp: [] });
  });

  it("names the other agents that work on an in-progress task, once each and by name", async () => {
    const shared = await newTask("shared", { status: "in_progress" });
    const alone = await newTask("alone", { status: "in_progress", assignedAt: ago(50) });
    const amy = (await db.agent.create({ data: { companyUuid, name: "Amy" } })).uuid;
    await run("task", shared, { agent: otherAgentUuid });
    await checkIn(shared, { agent: otherAgentUuid });
    await checkIn(shared, { agent: amy });
    await checkIn(alone, { agent: amy, lastActiveAt: ago(61) });
    await run("task", alone, { agent: amy, connectionUuid: await newConnection({ agent: amy, status: "offline" }) });
    await run("task", alone, { agent: otherAgentUuid, status: "queued" });

    const queue = await read();
    expect(groups(queue)).toEqual({ now: [], inProgress: ["shared", "alone"], nextUp: [] });
    expect(queue.inProgress.map((e) => e.workedOnBy)).toEqual([
      [{ uuid: amy, name: "Amy" }, { uuid: otherAgentUuid, name: "Zed" }], [],
    ]);
  });

  const startRefused = (taskUuid: string) => updateTask(taskUuid, { status: "in_progress" }).then(() => false, (error: unknown) => {
    expect(error).toBeInstanceOf(TaskStartBlockedError);
    return true;
  });

  it("keeps a blocked task in place, and is ready exactly when the task may start", async () => {
    const blockedBy = async (title: string, status: string, assignedMinutesAgo: number) => {
      const taskUuid = await newTask(title, { assignedAt: ago(assignedMinutesAgo) });
      const dependsOnUuid = await newTask(`dependency of ${title}`, { status, assigneeType: null, assigneeUuid: null });
      await db.taskDependency.create({ data: { taskUuid, dependsOnUuid } });
    };
    const statuses = ["open", "assigned", "in_progress", "to_verify", "done", "closed"];
    for (const [i, status] of statuses.entries()) await blockedBy(status, status, 50 - i);
    await newTask("free", { assignedAt: ago(1) });
    // Chorus refuses a dependency on a task of another company. This row stands for damaged data.
    const elsewhere = (await db.company.create({ data: { name: "Elsewhere" } })).uuid;
    await db.taskDependency.create({ data: {
      taskUuid: await newTask("damaged", { assignedAt: ago(0) }),
      dependsOnUuid: await newTask("Foreign", { companyUuid: elsewhere, projectUuid: randomUUID(), status: "in_progress" }),
    } });

    const queue = await read();
    expect(queue.nextUp.map((e) => e.title)).toEqual([...statuses, "free", "damaged"]);
    expect(queue.nextUp.map((e) => e.ready)).toEqual([false, false, false, false, true, true, true, false]);
    expect(queue.nextUp.map((e) => e.blockers.map((blocker) => "clearFirst" in blocker && blocker.task.state))).toEqual([
      ["ready"], ["ready"], ["in_progress"], ["waits_for_review"], [], [], [], [false],
    ]);
    expect(JSON.stringify(queue)).not.toContain("Foreign");
    for (const { taskUuid, ready, blockers } of queue.nextUp) {
      expect(ready).toBe(!(await startRefused(taskUuid)));
      expect(ready).toBe(!blockers.some((blocker) => blocker.kind === "dependency"));
    }
  });

  const REASON = "Waits for the sample files";

  it("returns the blocked flag in every group, and a flagged Next up task keeps its place and is not ready until the flag is cleared", async () => {
    await newTask("first", { priority: "high" });
    const flagged = await newTask("flagged", { assignedAt: ago(30) });
    await newTask("last", { assignedAt: ago(10) });
    const working = await newTask("working", { status: "in_progress" });
    await checkIn(working);
    const active = await newTask("active", { status: "in_progress" });
    const order = (await read()).nextUp.map((e) => e.taskUuid);

    const until = new Date(Date.now() + 3_600_000).toISOString();
    await setTaskBlock(owner, flagged, { reason: REASON, waitingOn: { type: "agent", uuid: otherAgentUuid }, until });
    for (const taskUuid of [working, active]) await setTaskBlock(owner, taskUuid, { reason: "Paused" });

    const setBy = { type: "user", uuid: owner.actorUuid, name: "Owner", avatarSeed: expect.any(String) };
    const paused = { kind: "manual_block", block: { reason: "Paused", waitingOn: null, since: expect.any(String), until: null, pullRequest: null, setBy } };
    const queue = await read();
    expect(queue.nextUp.map((e) => e.taskUuid)).toEqual(order);
    expect(queue.nextUp.map((e) => [e.title, e.ready, e.blockers])).toEqual([
      ["first", true, []],
      ["flagged", false, [{
        kind: "manual_block",
        block: { reason: REASON, waitingOn: { type: "agent", uuid: otherAgentUuid, name: "Zed" }, since: expect.any(String), until, pullRequest: null, setBy },
      }]],
      ["last", true, []],
    ]);
    expect([queue.now[0].blockers, queue.inProgress[0].blockers]).toEqual([[paused], [paused]]);
    expect(await startRefused(flagged)).toBe(true);

    expect(await clearTaskBlock(owner, flagged)).toEqual({ cleared: true });
    const cleared = await read();
    expect(cleared.nextUp.map((e) => e.taskUuid)).toEqual(order);
    expect(cleared.nextUp[1]).toMatchObject({ title: "flagged", ready: true, blockers: [] });
    expect(await startRefused(flagged)).toBe(false);
  });

  /** Sets the flag in the stored row, as `setTaskBlock` does, for tasks that need no message. */
  const flag = (taskUuids: string[], data: Partial<Prisma.TaskUncheckedCreateInput> = {}) => db.task.updateMany({
    where: { uuid: { in: taskUuids } },
    data: { blockedReason: REASON, blockedAt: ago(5), blockedByType: "user", blockedByUuid: owner.actorUuid, ...data },
  });

  it("says only that a flagged task is blocked when the reader cannot see its project", async () => {
    const waitsFor = { blockedWaitingType: "agent", blockedWaitingUuid: otherAgentUuid, blockedUntil: new Date("2026-04-05T06:07:08Z") };
    const next = await newTask("Secret next", { projectUuid: privateProject, priority: "high" });
    const both = await newTask("Secret both", { projectUuid: privateProject });
    const blocker = await newTask("Open blocker", { status: "in_progress", assigneeUuid: otherAgentUuid });
    await db.taskDependency.create({ data: { taskUuid: both, dependsOnUuid: blocker } });
    const working = await newTask("Secret working", { projectUuid: privateProject, status: "in_progress" });
    await checkIn(working);
    const active = await newTask("Secret active", { projectUuid: privateProject, status: "in_progress", assignedAt: ago(50) });
    await flag([next, both, working, active], waitsFor);

    const hidden = await read(stranger);
    expect(hidden.nextUp.map((e) => [e.title, e.ready, e.blockers])).toStrictEqual([
      [null, false, [{ kind: "manual_block" }]],
      [null, false, [{ kind: "dependency", task: { hidden: true } }, { kind: "manual_block" }]],
    ]);
    expect([hidden.now[0].blockers, hidden.inProgress[0].blockers]).toStrictEqual([[{ kind: "manual_block" }], [{ kind: "manual_block" }]]);
    expect(JSON.stringify(hidden)).not.toMatch(/Secret|Open blocker|sample files|Zed|2026-04-05|Owner/);

    const shown = await read(owner);
    expect(shown.nextUp[0].blockers).toEqual([{
      kind: "manual_block",
      block: {
        reason: REASON, waitingOn: { type: "agent", uuid: otherAgentUuid, name: "Zed" }, since: ago(5).toISOString(),
        until: "2026-04-05T06:07:08.000Z", pullRequest: null, setBy: { type: "user", uuid: owner.actorUuid, name: "Owner", avatarSeed: expect.any(String) },
      },
    }]);
  });

  it("returns a flag without the names of a person and an agent that are gone", async () => {
    const gone = await db.user.create({ data: { companyUuid, name: "Gone", oidcSub: randomUUID(), deletedAt: ago(1) } });
    const helper = await db.agent.create({ data: { companyUuid, name: "Helper" } });
    await flag([await newTask("flagged")], { blockedByUuid: gone.uuid, blockedWaitingType: "agent", blockedWaitingUuid: helper.uuid });
    await db.agent.delete({ where: { uuid: helper.uuid } });
    const [entry] = (await read()).nextUp;
    expect(entry).toMatchObject({ ready: false, blockers: [{ kind: "manual_block", block: { reason: REASON, waitingOn: null, waitingOnUnavailable: true, setBy: null } }] });
    expect(JSON.stringify(entry)).not.toMatch(/Gone|Helper/);
  });

  it("marks a flagged blocking task as a direct blocker and under clearFirst, and leaves its state as it is", async () => {
    const blockingTask = (title: string, status = "open") => newTask(title, { status, assigneeType: null, assigneeUuid: null });
    const [free, moving, waiting, plain] = [
      await blockingTask("free"), await blockingTask("moving", "in_progress"), await blockingTask("waiting"), await blockingTask("plain"),
    ];
    const secret = await newTask("Secret", { projectUuid: privateProject, status: "in_progress" });
    const blocked = await newTask("blocked");
    for (const [taskUuid, dependsOnUuid] of [
      [blocked, free], [blocked, waiting], [blocked, plain], [blocked, secret], [waiting, free], [waiting, moving], [waiting, secret],
    ]) {
      await db.taskDependency.create({ data: { taskUuid, dependsOnUuid } });
    }
    const before = (await read(stranger)).nextUp.find((e) => e.taskUuid === blocked)!.blockers;
    await flag([free, moving, waiting, secret]);
    const after = (await read(stranger)).nextUp.find((e) => e.taskUuid === blocked)!.blockers;

    const hidden = { hidden: true };
    const task = (uuid: string, title: string, state: string, blocked: boolean) =>
      ({ uuid, projectUuid: publicProject, title, state, assignee: null, ...(blocked && { blocked: true }) });
    expect(after).toStrictEqual([
      { kind: "dependency", task: task(free, "free", "ready", true), clearFirst: [] },
      {
        kind: "dependency", task: task(waiting, "waiting", "waiting", true),
        clearFirst: [task(free, "free", "ready", true), task(moving, "moving", "in_progress", true), hidden],
      },
      { kind: "dependency", task: task(plain, "plain", "ready", false), clearFirst: [] },
      { kind: "dependency", task: hidden },
    ]);
    // Only the mark is new: the states and the tasks to clear first look at dependencies alone.
    expect(JSON.parse(JSON.stringify(after).replaceAll(',"blocked":true', ""))).toEqual(before);
  });

  it("is not ready when the agent may not edit the task's project, whoever reads the queue", async () => {
    const second = (await db.agent.create({ data: { companyUuid, name: "Second", ownerUuid: stranger.actorUuid } })).uuid;
    const self: AuthContext = { type: "agent", companyUuid, actorUuid: second, ownerUuid: stranger.actorUuid };
    await newTask("Secret", { projectUuid: privateProject, assigneeUuid: second, priority: "high" });
    await newTask("open", { assigneeUuid: second });
    const next = async (viewer: AuthContext) =>
      (await getAgentQueue(viewer, second, { now: NOW }))!.nextUp.map((e) => [e.title, e.ready, e.blockers]);
    const membership = { companyUuid, projectUuid: privateProject, userUuid: stranger.actorUuid };

    // The agent's owner is no member: the task stays assigned, and the agent can't open it.
    expect(await next(self)).toEqual([[null, false, []], ["open", true, []]]);
    expect(await next(owner)).toEqual([["Secret", false, []], ["open", true, []]]);
    const member = await db.projectMember.create({ data: { ...membership, role: "viewer" } });
    expect(await next(self)).toEqual([["Secret", false, []], ["open", true, []]]);
    await db.projectMember.update({ where: { uuid: member.uuid }, data: { role: "editor" } });
    expect(await next(self)).toEqual([["Secret", true, []], ["open", true, []]]);
    expect(await next(owner)).toEqual([["Secret", true, []], ["open", true, []]]);
  });

  const depend = (taskUuid: string, dependsOnUuid: string) => db.taskDependency.create({ data: { taskUuid, dependsOnUuid } });
  const HIDDEN_BLOCKER = { kind: "dependency", task: { hidden: true } };

  it("says what blocks a Next up task and what to clear first, and nothing in the other groups", async () => {
    const moving = await newTask("moving", { status: "in_progress", assigneeType: "user", assigneeUuid: owner.actorUuid });
    const waiting = await newTask("waiting", { assigneeUuid: otherAgentUuid, projectUuid: privateProject });
    await depend(waiting, moving);
    const now = await newTask("now", { status: "in_progress" });
    await checkIn(now);
    for (const taskUuid of [now, await newTask("active", { status: "in_progress" }), await newTask("blocked", { priority: "high" })]) {
      await depend(taskUuid, waiting);
    }
    await newTask("free", { priority: "low" });

    const queue = await read(owner, { projectUuids: [publicProject] });
    expect(groups(queue)).toEqual({ now: ["now"], inProgress: ["active"], nextUp: ["blocked", "free"] });
    // The blocker is outside the projects the queue is limited to, and still has its details.
    expect(queue.nextUp[0]).toMatchObject({
      ready: false,
      blockers: [{
        kind: "dependency",
        task: {
          uuid: waiting, projectUuid: privateProject, title: "waiting", state: "waiting",
          assignee: { type: "agent", uuid: otherAgentUuid, name: "Zed" },
        },
        clearFirst: [{
          uuid: moving, projectUuid: publicProject, title: "moving", state: "in_progress",
          assignee: { type: "user", uuid: owner.actorUuid, name: "Owner", avatarSeed: expect.any(String) },
        }],
      }],
    });
    expect(queue.nextUp[1]).toMatchObject({ ready: true, blockers: [] });
    expect([queue.now[0].blockers, queue.inProgress[0].blockers]).toEqual([[], []]);
  });

  it("returns one hidden blocker for a blocked task or a blocking task the reader cannot see", async () => {
    const open = await newTask("Open blocker", { status: "in_progress", assigneeUuid: otherAgentUuid });
    const secret = await newTask("Secret blocker", { status: "in_progress", projectUuid: privateProject, assigneeUuid: otherAgentUuid });
    const hiddenBlocked = await newTask("Secret blocked", { projectUuid: privateProject, priority: "high" });
    await depend(hiddenBlocked, open);
    await depend(hiddenBlocked, secret);
    await newTask("Secret free", { projectUuid: privateProject });
    const blocked = await newTask("blocked", { priority: "low" });
    await depend(blocked, secret);
    await depend(blocked, await newTask("Secret second", { status: "to_verify", projectUuid: privateProject }));

    const hidden = await read(stranger);
    expect(hidden.nextUp.map((e) => [e.title, e.ready, e.blockers])).toEqual([
      [null, false, [HIDDEN_BLOCKER]],
      [null, true, []],
      ["blocked", false, [HIDDEN_BLOCKER]],
    ]);
    expect(JSON.stringify(hidden)).not.toMatch(/Secret|Open blocker|Zed/);

    const shown = await read(owner);
    expect(shown.nextUp.map((e) => [e.title, e.ready, e.blockers.map((b) => "clearFirst" in b && b.task.title)])).toEqual([
      ["Secret blocked", false, ["Open blocker", "Secret blocker"]],
      ["Secret free", true, []],
      ["blocked", false, ["Secret blocker", "Secret second"]],
    ]);
  });

  /** The queries of one read of a queue whose Next up entries all pass `holds`. */
  const countRead = async (viewer: AuthContext, holds: (entry: AgentQueue["nextUp"][number]) => boolean) => {
    // The first read of a viewer also looks up the company's first user, which the access check then caches.
    await read(viewer);
    queries = 0;
    const { totals, nextUp } = await read(viewer);
    expect(nextUp.every(holds)).toBe(true);
    return { nextUp: totals.nextUp, queries };
  };

  it("routes direct and nested reviewers like standalone verification, even without an agent assignee", async () => {
    const ideaUuid = await newIdea("Reviewer's idea");
    await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent", assigneeUuid: otherAgentUuid } });
    await db.agent.update({ where: { uuid: otherAgentUuid }, data: { permissions: ["task:admin"] } });
    const blocker = await newTask("review owned by the queue's agent", { status: "to_verify", ideaUuid });
    const personTask = await newTask("review with human assignee", {
      status: "to_verify", ideaUuid, assigneeType: "user", assigneeUuid: stranger.actorUuid,
    });
    const noOwnerTask = await newTask("review with no assignee", {
      status: "to_verify", ideaUuid, assigneeType: null, assigneeUuid: null,
    });
    const intermediate = await newTask("waiting", { assigneeUuid: otherAgentUuid });
    const next = await newTask("blocked");
    await depend(next, blocker);
    await depend(next, intermediate);
    await depend(intermediate, personTask);
    await depend(intermediate, noOwnerTask);

    reviewerReads = 0;
    const queue = await read();
    expect(reviewerReads).toBe(1);
    const reviewers = [{ type: "agent", uuid: otherAgentUuid, name: "Zed" }];
    expect(queue.waiting).toContainEqual(expect.objectContaining({ kind: "verification", uuid: blocker, waitingFor: reviewers }));
    expect(queue.nextUp[0].blockers).toEqual([
      expect.objectContaining({ task: expect.objectContaining({ uuid: blocker, reviewers }) }),
      expect.objectContaining({ clearFirst: [personTask, noOwnerTask].map((uuid) => expect.objectContaining({ uuid, reviewers })) }),
    ]);
  });

  it("runs the same number of queries for 2 and for 50 Next up tasks with chains of the same length", async () => {
    /** Tasks in Next up, each at the top of its own chain of three unfinished tasks. */
    const otherInstance = await db.agentInstance.create({ data: { companyUuid, agentUuid: otherAgentUuid, host: "other", cwd: "/work" } });
    async function fillChains(count: number) {
      const rows = Array.from({ length: count }, (_, i) => {
        const base = { companyUuid, projectUuid: i % 2 ? publicProject : privateProject, createdByUuid: owner.actorUuid };
        const pinned = { assigneeType: "agent_instance", assigneeUuid: otherInstance.uuid };
        return [
          { ...base, uuid: randomUUID(), title: `top ${i}`, status: "assigned", assigneeType: "agent", assigneeUuid: agentUuid, assignedAt: ago(i) },
          { ...base, uuid: randomUUID(), title: `first ${i}`, status: "assigned", ...pinned },
          { ...base, uuid: randomUUID(), title: `second ${i}`, status: "open" },
          { ...base, uuid: randomUUID(), title: `third ${i}`, status: "to_verify", assigneeType: "user", assigneeUuid: owner.actorUuid },
        ];
      });
      await db.task.createMany({ data: rows.flat() });
      const rounds = rows.map(([task]) => ({
        uuid: randomUUID(), companyUuid, targetType: "task", targetUuid: task.uuid, roundNumber: 1,
        createdByType: "agent", createdByUuid: agentUuid, addressees: [{ type: "user", uuid: owner.actorUuid }],
      }));
      await db.questionRound.createMany({ data: rounds });
      await db.question.createMany({ data: rounds.map((round) => ({
        roundUuid: round.uuid, questionId: "scope", text: "Which scope?", category: "scope", options: [],
      })) });
      await db.taskDependency.createMany({
        data: rows.flatMap((chain) => chain.slice(0, -1).map((task, i) => ({ taskUuid: task.uuid, dependsOnUuid: chain[i + 1].uuid }))),
      });
    }
    const count = (viewer: AuthContext) => countRead(viewer, (e) =>
      !e.ready && e.blockers[0]?.kind === "dependency" && (e.title === null
        ? e.blockers.length === 1
        : e.blockers[1]?.kind === "questions" && e.blockers[1].questionCount === 1));
    await fillChains(2);
    const few = [await count(owner), await count(stranger)];
    await fillChains(48);
    const many = [await count(owner), await count(stranger)];
    expect(few.map((read) => read.nextUp)).toEqual([2, 2]);
    expect(many.map((read) => read.nextUp)).toEqual([50, 50]);
    expect(many.map((read) => read.queries)).toEqual(few.map((read) => read.queries));
    // The owner's read follows the chain with one query for each of its three steps. The third finds a task in review, which ends the chain.
    const direct = (await read(owner)).nextUp[0].blockers[0];
    expect(direct).toMatchObject({ task: { state: "waiting" }, clearFirst: [{ state: "waits_for_review", reviewers: [{ type: "user", uuid: owner.actorUuid, name: "Owner" }] }] });
  });

  it("returns the flag and the dependency of a task together, with the same number of queries for 2 and for 50 tasks", async () => {
    /** Tasks in Next up, each flagged by its own person, waiting for its own agent and for a flagged task in progress. */
    async function fillFlagged(from: number, count: number) {
      const rows = Array.from({ length: count }, (_, n) => {
        const i = from + n;
        const base = { companyUuid, projectUuid: i % 2 ? publicProject : privateProject, createdByUuid: owner.actorUuid };
        const [person, waitsFor, top, dependency] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
        const block = { blockedReason: `${REASON} ${i}`, blockedAt: ago(5), blockedByType: "user", blockedByUuid: person };
        return {
          person: { companyUuid, uuid: person, name: `Person ${i}`, oidcSub: randomUUID() },
          waitsFor: { companyUuid, uuid: waitsFor, name: `Helper ${i}` },
          tasks: [
            {
              ...base, ...block, uuid: top, title: `top ${i}`, status: "assigned", assigneeType: "agent", assigneeUuid: agentUuid,
              assignedAt: ago(i), blockedWaitingType: "agent", blockedWaitingUuid: waitsFor, blockedUntil: new Date("2026-04-05T06:07:08Z"),
            },
            { ...base, ...block, uuid: dependency, title: `dependency ${i}`, status: "in_progress" },
          ],
          link: { taskUuid: top, dependsOnUuid: dependency },
        };
      });
      await db.user.createMany({ data: rows.map((row) => row.person) });
      await db.agent.createMany({ data: rows.map((row) => row.waitsFor) });
      await db.task.createMany({ data: rows.flatMap((row) => row.tasks) });
      await db.taskDependency.createMany({ data: rows.map((row) => row.link) });
    }
    const count = (viewer: AuthContext) =>
      countRead(viewer, (e) => !e.ready && e.blockers.map((blocker) => blocker.kind).join() === "dependency,manual_block");
    await fillFlagged(0, 2);
    const few = [await count(owner), await count(stranger)];
    await fillFlagged(2, 48);
    const many = [await count(owner), await count(stranger)];
    expect(few.map((read) => read.nextUp)).toEqual([2, 2]);
    expect(many.map((read) => read.nextUp)).toEqual([50, 50]);
    expect(many.map((read) => read.queries)).toEqual(few.map((read) => read.queries));

    // "top 49" was assigned first. It is in the public project, so both readers get every name.
    for (const viewer of [owner, stranger]) {
      expect((await read(viewer)).nextUp[0]).toMatchObject({
        title: "top 49",
        blockers: [
          { kind: "dependency", task: { title: "dependency 49", state: "in_progress", blocked: true }, clearFirst: [] },
          { kind: "manual_block", block: {
            reason: `${REASON} 49`, waitingOn: { type: "agent", name: "Helper 49" }, until: "2026-04-05T06:07:08.000Z",
            setBy: { type: "user", name: "Person 49" },
          } },
        ],
      });
    }
    // "top 48" is in the private project: the stranger gets one hidden dependency and the kind of the flag.
    expect((await read(stranger)).nextUp[1].blockers).toStrictEqual([{ kind: "dependency", task: { hidden: true } }, { kind: "manual_block" }]);
  });

  it("hides titles, projects and ideas the reader cannot see, and keeps the places", async () => {
    const hiddenIdea = await newIdea("Secret idea", privateProject);
    const openIdea = await newIdea("Open idea");
    await newTask("Secret", { projectUuid: privateProject, priority: "high", ideaUuid: openIdea });
    await newTask("Visible, hidden idea", { ideaUuid: hiddenIdea });
    await newTask("Visible", { ideaUuid: openIdea, priority: "low" });

    const hidden = await read(stranger);
    expect(hidden.nextUp.map((e) => [e.title, e.projectName, e.ideaUuid, e.ideaTitle])).toEqual([
      [null, null, null, null],
      ["Visible, hidden idea", "Public", null, null],
      ["Visible", "Public", openIdea, "Open idea"],
    ]);
    const shown = await read(owner);
    expect(shown.nextUp.map((e) => e.taskUuid)).toEqual(hidden.nextUp.map((e) => e.taskUuid));
    expect(shown.nextUp.map((e) => [e.title, e.ideaTitle])).toEqual([
      ["Secret", "Open idea"], ["Visible, hidden idea", "Secret idea"], ["Visible", "Open idea"],
    ]);
  });

  it("shows the pinned machine and folder only to readers of the agent's connections", async () => {
    await newTask("pinned", { assigneeType: "agent_instance", assigneeUuid: instanceUuid });
    const self: AuthContext = { type: "agent", companyUuid, actorUuid: agentUuid, ownerUuid: owner.actorUuid };
    expect((await read(owner)).nextUp[0].pinnedTo).toEqual({ host: "box", cwd: "/work" });
    expect((await read(self)).nextUp[0].pinnedTo).toEqual({ host: "box", cwd: "/work" });
    expect((await read(stranger)).nextUp[0]).toMatchObject({ title: "pinned", pinnedTo: null });
  });

  it("leaves out and counts tasks outside the given projects, in every group", async () => {
    const outside = { projectUuid: privateProject };
    await newTask("inside");
    await newTask("outside next", outside);
    await newTask("outside active", { ...outside, status: "in_progress" });
    await run("task", await newTask("outside now", { ...outside, assigneeUuid: otherAgentUuid }));
    const queue = await read(owner, { projectUuids: [publicProject] });
    expect(groups(queue)).toEqual({ now: [], inProgress: [], nextUp: ["inside"] });
    expect(queue).toMatchObject({ totals: { now: 0, inProgress: 0, nextUp: 1 }, leftOut: 3 });
    expect(await read(owner, { projectUuids: [] })).toMatchObject({ nextUp: [], leftOut: 4 });
  });

  /** Adds tasks to every group, across both projects, each with a dependency, a pin and an idea. */
  async function fillGroups(perGroup: number, proposalUuid: string, connectionUuid: string) {
    const rows = (["now", "in_progress", "assigned"] as const).flatMap((kind) =>
      Array.from({ length: perGroup }, (_, i) => ({
        kind,
        data: {
          uuid: randomUUID(), companyUuid, projectUuid: i % 2 ? publicProject : privateProject, title: `${kind} ${i}`,
          status: kind === "now" ? "in_progress" : kind, createdByUuid: owner.actorUuid, assignedAt: ago(i), proposalUuid,
          ...(i % 2 ? { assigneeType: "agent", assigneeUuid: agentUuid } : { assigneeType: "agent_instance", assigneeUuid: instanceUuid }),
        },
      })));
    await db.task.createMany({ data: rows.map((row) => row.data) });
    const taskRun = { companyUuid, connectionUuid, entityType: "task", status: "running" };
    await db.daemonExecution.createMany({
      data: rows.filter((row) => row.kind === "now").map((row) => ({ ...taskRun, agentUuid, entityUuid: row.data.uuid })),
    });
    await db.daemonExecution.createMany({
      data: rows.filter((row) => row.kind === "in_progress")
        .map((row) => ({ ...taskRun, agentUuid: otherAgentUuid, entityUuid: row.data.uuid })),
    });
    const next = rows.filter((row) => row.kind === "assigned").map((row) => row.data.uuid);
    await db.taskDependency.createMany({ data: next.map((taskUuid) => ({ taskUuid, dependsOnUuid: rows[0].data.uuid })) });
  }

  it("runs the same number of queries for 5 and for 50 tasks in each group", async () => {
    const ideaUuid = await newIdea("Idea");
    const proposalUuid = await newProposal("idea", [ideaUuid]);
    const connectionUuid = await newConnection();
    const foreign = await newTask("foreign", { assigneeUuid: otherAgentUuid });
    await run("task", foreign);
    await run("idea", await newIdea("Elsewhere"));
    const count = async () => {
      queries = 0;
      const { totals } = await read();
      return { totals, queries };
    };
    await fillGroups(5, proposalUuid, connectionUuid);
    // The first read also looks up the company's first user, which the access check then caches.
    await read();
    const few = await count();
    await fillGroups(45, proposalUuid, connectionUuid);
    const many = await count();
    expect(few.totals).toEqual({ now: 6, inProgress: 5, nextUp: 5, waiting: 0 });
    expect(many.totals).toEqual({ now: 51, inProgress: 50, nextUp: 50, waiting: 0 });
    expect(few.queries).toBeGreaterThan(5);
    expect(many.queries).toBe(few.queries);
  });

  it("returns the first 100 entries of each group and the full counts", async () => {
    await fillGroups(101, await newProposal("idea", [await newIdea("Idea")]), await newConnection());
    const queue = await read();
    expect([queue.now.length, queue.inProgress.length, queue.nextUp.length]).toEqual([100, 100, 100]);
    expect(queue.totals).toEqual({ now: 101, inProgress: 101, nextUp: 101, waiting: 0 });
    // ago(100) was assigned first; the cut removes the end of the order.
    expect(queue.nextUp[0].title).toBe("assigned 100");
    expect(queue.nextUp.map((e) => e.title)).not.toContain("assigned 0");
  });
});

describe("Blockers to clear against an isolated database", () => {
  it("scopes all rows to the viewer's projects and reads 50 blocked tasks in the same number of queries as 2", async () => {
    const person = { assigneeType: "user", assigneeUuid: owner.actorUuid };
    const unowned = { assigneeType: null, assigneeUuid: null };
    const publicDependency = await newTask("Visible prerequisite", unowned);
    const visibleWork = await newTask("Visible work", { priority: "high" });
    const publicManual = await newTask("Visible manual flag", {
      blockedAt: ago(10), blockedReason: "Visible reason", blockedByType: "user", blockedByUuid: owner.actorUuid,
    });
    const hiddenWork = await newTask("Hidden requested work", { projectUuid: privateProject, blockedAt: ago(15), blockedReason: "Hidden reason",
      blockedByType: "user", blockedByUuid: owner.actorUuid });
    const hiddenDependency = await newTask("Hidden prerequisite", { ...person, projectUuid: privateProject });
    const addEdge = (taskUuid: string, dependsOnUuid: string) => ({ taskUuid, dependsOnUuid, createdAt: ago(20) });
    await db.taskDependency.createMany({ data: [addEdge(visibleWork, publicDependency), addEdge(visibleWork, hiddenDependency)] });
    const idea = await newIdea("Visible idea");
    for (const projectUuid of [publicProject, privateProject]) {
      const taskUuid = projectUuid === publicProject ? visibleWork : hiddenWork;
      await db.questionRound.create({ data: {
        companyUuid, targetType: "task", targetUuid: taskUuid, roundNumber: 1, createdByType: "agent", createdByUuid: agentUuid,
        addressees: [{ type: "user", uuid: owner.actorUuid }],
        questions: { create: { questionId: "scope", text: "Which scope?", category: "scope", options: [] } },
      } });
      await db.approvalRequest.create({ data: {
        companyUuid, targetType: "task", targetUuid: taskUuid, question: "Which option?", options: [],
        createdByUuid: agentUuid, addressees: [{ type: "user", uuid: owner.actorUuid }],
      } });
      const comment = await db.comment.create({ data: {
        companyUuid, targetType: "task", targetUuid: taskUuid, content: "Input needed", authorType: "agent", authorUuid: agentUuid,
      } });
      await db.mention.create({ data: {
        companyUuid, sourceType: "comment", sourceUuid: comment.uuid, mentionedType: "user", mentionedUuid: stranger.actorUuid,
        actorType: "agent", actorUuid: agentUuid,
      } });
      await db.proposal.create({ data: {
        companyUuid, projectUuid, title: projectUuid === publicProject ? "Visible proposal" : "Hidden proposal",
        inputType: "idea", inputUuids: [idea], status: "pending", createdByUuid: agentUuid, createdByType: "agent",
      } });
    }

    async function measuredRead(viewer = stranger) {
      const queue = await read(viewer);
      const before = queries;
      const blockers = await getBlockersToClear(viewer, queue);
      return { rows: blockers.flatMap((group) => group.blockers), count: queries - before };
    }
    const initial = await measuredRead();
    expect(initial.rows.map((row) => row.kind).sort()).toEqual(["approval_request", "manual_block", "mention", "proposal_approval", "questions", "task"]);
    expect(initial.rows.find((row) => row.kind === "questions")).toMatchObject({ questionCount: 1 });
    expect(initial.rows.find((row) => row.kind === "manual_block")).toMatchObject({
      item: { uuid: publicManual }, reason: "Visible reason",
    });
    expect(JSON.stringify(initial.rows)).not.toMatch(/Hidden/);
    expect(JSON.stringify(initial.rows)).not.toContain(privateProject);
    const more = await Promise.all(Array.from({ length: 48 }, (_, index) => newTask(`Extra work ${index}`)));
    const extraTargets = await Promise.all(more.map((_, index) => newTask(`Extra prerequisite ${index}`, unowned)));
    await db.taskDependency.createMany({
      data: more.flatMap((uuid, index) => [addEdge(uuid, publicDependency), addEdge(uuid, extraTargets[index])]),
    });
    const expanded = await measuredRead();
    expect(expanded.count).toBe(initial.count);
    expect(expanded.rows.find(({ item }) => item.uuid === publicDependency)).toMatchObject({
      since: ago(20).toISOString(), highestPriority: "high", holdsUp: { length: 49 },
    });
    expect((await measuredRead(owner)).rows.some(({ item }) => item.projectUuid === privateProject)).toBe(true);
  });

  it("includes standalone questions and review for a submitted task that is not a prerequisite", async () => {
    const taskUuid = await newTask("Independent review", { status: "to_verify" });
    await db.questionRound.create({ data: {
      companyUuid, targetType: "task", targetUuid: taskUuid, roundNumber: 1, createdByType: "agent", createdByUuid: agentUuid,
      addressees: [{ type: "user", uuid: owner.actorUuid }],
      questions: { create: { questionId: "scope", text: "Which scope?", category: "scope", options: [] } },
    } });
    const rows = (await getBlockersToClear(owner, await read())).flatMap((group) => group.blockers);
    expect(rows.map(({ kind }) => kind).sort()).toEqual(["questions", "verification"]);
    expect(rows.every(({ holdsUp, item }) => holdsUp.length === 0 && item.uuid === taskUuid)).toBe(true);
  });

  it("separates deleted recipients from manual waits that were set without a recipient", async () => {
    const deleted = await db.user.create({ data: { companyUuid, name: "Pia", oidcSub: randomUUID(), deletedAt: ago(1) } });
    const outside = await newTask("Carrier pickup", { blockedAt: ago(20), blockedReason: "Carrier reply" });
    const unavailable = await newTask("Return labels", {
      blockedAt: ago(10), blockedReason: "Label confirmation", blockedWaitingType: "user", blockedWaitingUuid: deleted.uuid,
    });
    expect(await getBlockersToClear(owner, await read())).toMatchObject([
      { who: "nobody", actors: [], blockers: [{ kind: "manual_block", item: { uuid: unavailable } }] },
      { who: "outside", actors: [], blockers: [{ kind: "manual_block", item: { uuid: outside } }] },
    ]);
  });

  it("uses eligible editors behind an unowned Quick Task and a document proposal", async () => {
    const member = await db.projectMember.create({
      data: { companyUuid, projectUuid: privateProject, userUuid: stranger.actorUuid, role: "viewer" },
    });
    const doc = await db.document.create({ data: {
      companyUuid, projectUuid: privateProject, type: "spec", title: "Stock counts", createdByUuid: stranger.actorUuid,
    } });
    const proposalUuid = await newProposal("document", [doc.uuid]);
    const unowned = { assigneeType: null, assigneeUuid: null, projectUuid: privateProject };
    const quick = await newTask("Count stock", {
      ...unowned, createdByUuid: stranger.actorUuid, assignedByType: "user", assignedByUuid: owner.actorUuid,
    });
    const planned = await newTask("Import counts", { ...unowned, proposalUuid });
    const holding = await newTask("Publish inventory");
    await db.taskDependency.createMany({ data: [quick, planned].map((dependsOnUuid) => ({
      taskUuid: holding, dependsOnUuid, createdAt: ago(20),
    })) });
    const groups = async () => getBlockersToClear(owner, await read());
    expect(await groups()).toMatchObject([
      { who: "you", blockers: [{ item: { uuid: quick }, actors: [{ uuid: owner.actorUuid }] }] },
      { who: "nobody", blockers: [{ item: { uuid: planned }, actors: [] }] },
    ]);
    await db.projectMember.update({ where: { id: member.id }, data: { role: "editor" } });
    expect(await groups()).toMatchObject([
      { who: "you", blockers: [{ item: { uuid: quick }, actors: [{ uuid: stranger.actorUuid }, { uuid: owner.actorUuid }] }] },
      { who: "people", blockers: [{ item: { uuid: planned }, actors: [{ uuid: stranger.actorUuid }] }] },
    ]);

    await db.user.update({ where: { uuid: stranger.actorUuid }, data: { status: "disabled" } });
    expect(await groups()).toMatchObject([
      { who: "you", blockers: [{ item: { uuid: quick }, actors: [{ uuid: owner.actorUuid }] }] },
      { who: "nobody", blockers: [{ item: { uuid: planned }, actors: [] }] },
    ]);
  });

  it("uses an eligible requester when a prerequisite's assigned user was deleted", async () => {
    const deleted = await db.user.create({ data: { companyUuid, name: "Pia", oidcSub: randomUUID(), deletedAt: ago(1) } });
    const prerequisite = await newTask("Count stock", { assigneeType: "user", assigneeUuid: deleted.uuid });
    const holding = await newTask("Publish inventory");
    await db.taskDependency.create({ data: { taskUuid: holding, dependsOnUuid: prerequisite, createdAt: ago(20) } });

    const queue = await read();
    expect(queue.nextUp[0].blockers).toMatchObject([{ kind: "dependency", task: { uuid: prerequisite, assignee: null } }]);
    expect(await getBlockersToClear(owner, queue)).toMatchObject([
      { who: "you", blockers: [{ item: { uuid: prerequisite }, unassigned: true, actors: [{ uuid: owner.actorUuid }] }] },
    ]);
  });

  it("does not present a design task for verification until its proposal is approved", async () => {
    const ideaUuid = await newIdea("Design idea");
    const proposalUuid = await newProposal("idea", [ideaUuid]);
    await db.proposal.update({ where: { uuid: proposalUuid }, data: { status: "draft" } });
    const design = await newTask("Proposed design", { proposalUuid, isDesign: true, status: "to_verify" });
    const holding = await newTask("Needs an approved design");
    await db.taskDependency.create({ data: { taskUuid: holding, dependsOnUuid: design, createdAt: ago(20) } });

    const before = await read();
    expect(before.nextUp.find((task) => task.taskUuid === holding)).toMatchObject({
      ready: false, blockers: [{ kind: "dependency", task: { uuid: design, reviewers: [] } }],
    });
    expect(await getBlockersToClear(owner, before)).toEqual([]);

    await db.task.update({ where: { uuid: design }, data: {
      blockedAt: ago(5), blockedReason: "Waiting for the design owner",
      blockedByType: "user", blockedByUuid: owner.actorUuid,
    } });
    await db.questionRound.create({ data: {
      companyUuid, targetType: "task", targetUuid: design, roundNumber: 1, createdByType: "agent", createdByUuid: otherAgentUuid,
      addressees: [{ type: "user", uuid: owner.actorUuid }],
      questions: { create: { questionId: "scope", text: "Which scope?", category: "scope", options: [] } },
    } });
    await db.approvalRequest.create({ data: {
      companyUuid, targetType: "task", targetUuid: design, question: "Which option?", options: [],
      createdByUuid: otherAgentUuid, addressees: [{ type: "user", uuid: owner.actorUuid }],
    } });
    const flagged = (await getBlockersToClear(owner, await read())).flatMap((group) => group.blockers);
    expect(flagged.map(({ kind }) => kind).sort()).toEqual(["approval_request", "manual_block", "questions"]);
    expect(flagged.every(({ item, holdsUp }) => item.uuid === design && holdsUp[0]?.uuid === holding)).toBe(true);
    await checkIn(design);

    await db.proposal.update({ where: { uuid: proposalUuid }, data: { status: "approved" } });
    const rows = (await getBlockersToClear(owner, await read())).flatMap((group) => group.blockers);
    expect(rows).toMatchObject([{
      kind: "verification", item: { uuid: design }, holdsUp: [{ uuid: holding }],
    }]);
  });

  it("uses the prerequisite's own owner only when that owner can open the project", async () => {
    await db.agent.update({ where: { uuid: otherAgentUuid }, data: { ownerUuid: stranger.actorUuid } });
    const originalOwner = await db.user.create({ data: { companyUuid, name: "Original owner", oidcSub: randomUUID() } });
    const opener = await db.agent.create({ data: { companyUuid, name: "Original assignee", ownerUuid: originalOwner.uuid } });
    const membership = await db.projectMember.create({
      data: { companyUuid, projectUuid: privateProject, userUuid: stranger.actorUuid, role: "editor" },
    });
    const prerequisite = await newTask("Private prerequisite", { projectUuid: privateProject, assigneeUuid: otherAgentUuid });
    const holding = await newTask("Public dependent");
    await db.taskDependency.create({ data: { taskUuid: holding, dependsOnUuid: prerequisite, createdAt: ago(20) } });
    await db.questionRound.create({ data: {
      companyUuid, targetType: "task", targetUuid: prerequisite, roundNumber: 1, createdByType: "agent", createdByUuid: opener.uuid,
      addressees: [], questions: { create: { questionId: "scope", text: "Which scope?", category: "scope", options: [] } },
    } });
    const rows = async () => (await getBlockersToClear(owner, await read())).flatMap((group) => group.blockers);
    expect(await rows()).toMatchObject([{
      kind: "questions", item: { uuid: prerequisite }, actors: [{ type: "user", uuid: stranger.actorUuid }],
    }]);

    const originalMembership = await db.projectMember.create({
      data: { companyUuid, projectUuid: privateProject, userUuid: originalOwner.uuid, role: "viewer" },
    });
    expect(await rows()).toMatchObject([{ kind: "questions", actors: [{ type: "user", uuid: stranger.actorUuid }] }]);
    await db.projectMember.update({ where: { id: originalMembership.id }, data: { role: "editor" } });
    expect(await rows()).toMatchObject([{ kind: "questions", actors: [{ type: "user", uuid: originalOwner.uuid }] }]);
    await db.projectMember.deleteMany({ where: { id: { in: [membership.id, originalMembership.id] } } });
    expect(await rows()).toMatchObject([{ kind: "questions", item: { uuid: prerequisite }, actors: [] }]);
  });

  it("uses the workspace display identity for an idea requester without a name", async () => {
    const email = "requester@example.invalid";
    const requester = await db.user.create({ data: { companyUuid, email, oidcSub: randomUUID() } });
    const idea = await db.idea.create({ data: {
      companyUuid, projectUuid: publicProject, title: "Unassigned prerequisite idea", createdByUuid: requester.uuid,
    } });
    const prerequisite = await newTask("Needs an owner", { ideaUuid: idea.uuid, assigneeUuid: null, assigneeType: null });
    const holding = await newTask("Waits for an owner");
    await db.taskDependency.create({ data: { taskUuid: holding, dependsOnUuid: prerequisite, createdAt: ago(20) } });
    const rows = (await getBlockersToClear(owner, await read())).flatMap((group) => group.blockers);
    expect(rows).toMatchObject([{
      kind: "task", item: { uuid: prerequisite }, unassigned: true, actors: [{ type: "user", uuid: requester.uuid, name: email }],
    }]);
  });

  it("reports a stopped run until a newer run supersedes it", async () => {
    const task = await newTask("Waiting for an agent", { assigneeUuid: otherAgentUuid });
    const holding = await newTask("Held by a stopped run");
    await db.taskDependency.create({ data: { taskUuid: holding, dependsOnUuid: task, createdAt: ago(20) } });
    const connectionUuid = await newConnection({ agent: otherAgentUuid });
    const otherConnectionUuid = await newConnection({ agent: otherAgentUuid });
    await db.daemonExecution.create({ data: {
      companyUuid, agentUuid: otherAgentUuid, connectionUuid, entityType: "task", entityUuid: task,
      status: "interrupted", interruptedReason: "user", createdAt: ago(10), updatedAt: ago(5),
    } });
    const note = async () => (await getBlockersToClear(owner, await read()))[0]?.blockers[0].actors[0].note;
    expect(await note()).toEqual({ kind: "stopped", at: ago(5).toISOString() });
    await db.daemonExecution.create({ data: {
      companyUuid, agentUuid: otherAgentUuid, connectionUuid: otherConnectionUuid,
      entityType: "task", entityUuid: task, status: "ended", createdAt: ago(30), startedAt: ago(3), updatedAt: ago(2),
    } });
    expect(await note()).toBeNull();
  });

  it("uses the same worker and reviewer rules as the queue, including work through an idea", async () => {
    const ideaUuid = await newIdea("Shared idea");
    const ownWork = await newTask("Works through idea", { status: "in_progress", assigneeUuid: otherAgentUuid, ideaUuid });
    const checkedIn = await newTask("Checked in", { status: "in_progress", assigneeUuid: otherAgentUuid });
    const review = await newTask("Awaiting review", {
      status: "to_verify", blockedAt: ago(10), blockedReason: "Manual review reminder",
      blockedByType: "user", blockedByUuid: owner.actorUuid,
    });
    const visibleWork = await newTask("Depends on three tasks");
    await db.taskDependency.createMany({
      data: [ownWork, checkedIn, review].map((dependsOnUuid) => ({ taskUuid: visibleWork, dependsOnUuid, createdAt: ago(20) })),
    });
    await run("idea", ideaUuid, { agent: otherAgentUuid });
    await checkIn(checkedIn, { agent: otherAgentUuid });
    await checkIn(review); // Its submitter can still be checked in.
    const queue = await read();
    expect(queue.now.find((entry) => entry.taskUuid === review)?.blockers).toMatchObject([{ kind: "manual_block" }]);
    const gate = queue.waiting.find((item) => item.kind === "verification")!;
    const rows = (await getBlockersToClear(owner, queue)).flatMap((group) => group.blockers);
    expect(rows).toEqual([expect.objectContaining({
      key: `verification:${review}`, since: gate.since,
      actors: gate.waitingFor.map((actor) => ({ ...actor, note: null })),
      holdsUp: [expect.objectContaining({ uuid: visibleWork })],
    })]);
    await checkIn(review, { agent: otherAgentUuid });
    expect(await getBlockersToClear(owner, await read())).toEqual([]);
  });
});
