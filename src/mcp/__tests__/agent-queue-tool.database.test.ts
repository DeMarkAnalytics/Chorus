/** chorus_get_my_queue on the real MCP server, with the real queue service on an in-memory database. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getAuthContext: async () => state.auth,
}));

import { GET as getQueueRoute } from "@/app/api/agents/[uuid]/queue/route";
import { AGENT_DASHBOARD_ADMINS_ENV } from "@/lib/agent-dashboard-access";
import { computeEffectivePermissions } from "@/lib/authz/permissions";
import type { Permission } from "@/lib/authz/types";
import { MAX_COLLECTION_JSON_BYTES } from "@/mcp/tools/collection-contract";
import { createMcpServer } from "@/mcp/server";
import { getAgentQueue, type AgentQueue } from "@/services/agent-queue.service";
import { callRoute, startDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import { removeMember } from "@/services/project-member.service";

const TOOL = "chorus_get_my_queue";
let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let companyUuid: string;
let owner: UserAuthContext;
let otherOwner: UserAuthContext;
let worker: AgentAuthContext;
let openProject: string;
let privateProject: string;

const newUser = async (name: string, company = companyUuid): Promise<UserAuthContext> => ({
  type: "user", companyUuid: company,
  actorUuid: (await db.user.create({ data: { companyUuid: company, name, oidcSub: randomUUID() } })).uuid,
});

async function newAgent(name: string, user: UserAuthContext, role = "developer_agent", custom: Permission[] = []): Promise<AgentAuthContext> {
  const roles = [role] as AgentAuthContext["roles"];
  const { uuid } = await db.agent.create({
    data: { companyUuid: user.companyUuid, name, ownerUuid: user.actorUuid, roles, permissions: custom },
  });
  return {
    type: "agent", companyUuid: user.companyUuid, actorUuid: uuid, ownerUuid: user.actorUuid, agentName: name, roles,
    permissions: [...computeEffectivePermissions(roles, custom)],
  };
}

async function newTask(title: string, data: Partial<Prisma.TaskUncheckedCreateInput> = {}) {
  const { uuid } = await db.task.create({ data: {
    companyUuid, projectUuid: openProject, title, status: "assigned", createdByUuid: owner.actorUuid,
    assigneeType: "agent", assigneeUuid: worker.actorUuid, assignedAt: new Date(), ...data,
  } });
  return uuid;
}

async function checkIn(taskUuid: string) {
  const session = await db.agentSession.create({ data: { companyUuid, agentUuid: worker.actorUuid, name: "s", lastActiveAt: new Date() } });
  await db.sessionTaskCheckin.create({ data: { sessionUuid: session.uuid, taskUuid } });
}

/** Calls the tool through a real MCP client, so inputs are validated as they are for an agent. */
async function call(auth: AgentAuthContext, input: Record<string, unknown> = {}, tool = TOOL) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await createMcpServer(auth).connect(serverTransport);
  await client.connect(clientTransport);
  const result = await client.callTool({ name: tool, arguments: input });
  await client.close();
  return { isError: result.isError ?? false, text: (result.content as { text: string }[])[0].text };
}
const read = async (auth: AgentAuthContext, input?: Record<string, unknown>): Promise<AgentQueue> => {
  const { isError, text } = await call(auth, input);
  expect(isError, text).toBe(false);
  return JSON.parse(text);
};
const titles = (queue: AgentQueue) => ({
  now: queue.now.map((e) => e.title), inProgress: queue.inProgress.map((e) => e.title), nextUp: queue.nextUp.map((e) => e.title),
});

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
}, 60_000);
afterAll(() => stop?.());

beforeEach(async () => {
  companyUuid = (await db.company.create({ data: { name: "Queue" } })).uuid;
  // The first user of a company can see every project, so neither owner is the first.
  await newUser("First");
  owner = await newUser("Owner");
  otherOwner = await newUser("Other owner");
  worker = await newAgent("Worker", owner);
  const newProject = async (name: string, visibility: string) =>
    (await db.project.create({ data: { companyUuid, name, visibility, createdByUuid: owner.actorUuid } })).uuid;
  openProject = await newProject("Open", "public");
  privateProject = await newProject("Private", "private");
  await db.projectMember.create({ data: { companyUuid, projectUuid: privateProject, userUuid: owner.actorUuid, role: "admin" } });
  vi.stubEnv(AGENT_DASHBOARD_ADMINS_ENV, owner.actorUuid);
});

/** One task or more in every group, across both projects. */
async function fillQueue() {
  await checkIn(await newTask("now", { status: "in_progress" }));
  await newTask("active", { status: "in_progress", projectUuid: privateProject });
  await newTask("next low", { priority: "low" });
  await newTask("next high", { priority: "high", projectUuid: privateProject });
}
const FULL = { now: ["now"], inProgress: ["active"], nextUp: ["next high", "next low"] };

describe("chorus_get_my_queue", () => {
  it.each<[string, string, Permission[]]>([
    ["developer", "developer_agent", []],
    ["PM", "pm_agent", []],
    ["admin", "admin_agent", []],
    ["developer with custom permissions", "developer_agent", ["proposal:write", "project:admin", "task:admin"]],
  ])("returns the caller's own queue to a %s", async (_name, role, custom) => {
    worker = await newAgent("Self", owner, role, custom);
    await fillQueue();
    const queue = await read(worker);
    expect(queue.agent).toEqual({ uuid: worker.actorUuid, name: "Self" });
    expect(titles(queue)).toEqual(FULL);
    expect(titles(await read(worker, { agentUuid: worker.actorUuid }))).toEqual(FULL);
  });

  it.each(["pm_agent", "admin_agent"])("lets a %s read any agent of the company, whoever owns it", async (role) => {
    await fillQueue();
    for (const user of [owner, otherOwner]) {
      const queue = await read(await newAgent("Reader", user, role), { agentUuid: worker.actorUuid });
      expect(queue.agent.uuid).toBe(worker.actorUuid);
      expect(queue.totals).toEqual({ now: 1, inProgress: 1, nextUp: 2, waiting: 0 });
    }
  });

  it("refuses another agent to agents without the preset, and never answers with their own queue", async () => {
    const forbidden = { isError: true, text: "Forbidden" };
    const custom: Permission[] = ["proposal:write", "project:admin", "task:admin"];
    for (const reader of [await newAgent("Sibling", owner), await newAgent("Custom", owner, "developer_agent", custom)]) {
      expect(await call(reader, { agentUuid: worker.actorUuid })).toEqual(forbidden);
      expect(await call(reader, { agentUuid: randomUUID() })).toEqual(forbidden);
    }
  });

  it("answers the same for an unknown agent and one of another company", async () => {
    const admin = await newAgent("Admin", owner, "admin_agent");
    const elsewhere = (await db.company.create({ data: { name: "Elsewhere" } })).uuid;
    const foreign = await newAgent("Foreign", await newUser("Foreign owner", elsewhere));
    for (const agentUuid of [randomUUID(), foreign.actorUuid]) {
      expect(await call(admin, { agentUuid })).toEqual({ isError: true, text: "Agent not found" });
    }
    expect((await call(admin, { agentUuid: "not-a-uuid" })).isError).toBe(true);
  });

  it("returns what the web API returns for the same agent", async () => {
    await fillQueue();
    state.auth = owner;
    const { body: { data } } = await callRoute(getQueueRoute, { uuid: worker.actorUuid }, undefined, "GET");
    expect(titles(data)).toEqual(FULL);
    expect({ ...(await read(worker)), generatedAt: null }).toEqual({ ...data, generatedAt: null });
  });

  it("hides titles by what the calling agent can see, not the agent it asks about", async () => {
    await fillQueue();
    const reader = await newAgent("Outside PM", otherOwner, "pm_agent");
    const queue = await read(reader, { agentUuid: worker.actorUuid });
    expect(titles(queue)).toEqual({ now: ["now"], inProgress: [null], nextUp: [null, "next low"] });
  });

  it("leaves out and counts tasks outside the projects of the connection", async () => {
    await fillQueue();
    const limited = await read({ ...worker, projectUuids: [openProject] });
    expect(titles(limited)).toEqual({ now: ["now"], inProgress: [], nextUp: ["next low"] });
    expect(limited).toMatchObject({ leftOut: 2, totals: { now: 1, inProgress: 0, nextUp: 1 } });
    // An empty list means no projects, not all of them.
    expect(await read({ ...worker, projectUuids: [] })).toMatchObject({ leftOut: 4, now: [], inProgress: [], nextUp: [] });
    expect((await read(worker)).leftOut).toBe(0);
  });

  it("shortens a very long title instead of losing the entries after it", async () => {
    await newTask("x".repeat(MAX_COLLECTION_JSON_BYTES), { priority: "high" });
    await newTask("next");
    const queue = await read(worker);
    expect(titles(queue).nextUp).toEqual([`${"x".repeat(253)}...`, "next"]);
  });

  it("returns the blockers the web API returns, and shortens their titles", async () => {
    const long = "y".repeat(MAX_COLLECTION_JSON_BYTES);
    const short = `${"y".repeat(253)}...`;
    const blocked = await newTask("blocked");
    const waiting = await newTask(`${long} waiting`, { assigneeType: null, assigneeUuid: null });
    const moving = await newTask(`${long} moving`, { status: "in_progress", assigneeType: "user", assigneeUuid: owner.actorUuid });
    const secret = await newTask("Secret", { status: "to_verify", projectUuid: privateProject, assigneeType: null, assigneeUuid: null });
    await db.taskDependency.createMany({ data: [
      { taskUuid: blocked, dependsOnUuid: waiting }, { taskUuid: waiting, dependsOnUuid: moving },
      { taskUuid: waiting, dependsOnUuid: secret }, { taskUuid: blocked, dependsOnUuid: secret },
    ] });
    await newTask("next", { priority: "low" });

    const reader = await newAgent("Outside PM", otherOwner, "pm_agent");
    const hidden = { hidden: true };
    const queue = await read(reader, { agentUuid: worker.actorUuid });
    expect(queue.nextUp.map((e) => [e.title, e.ready, e.blockers])).toEqual([
      ["blocked", false, [
        {
          kind: "dependency",
          task: { uuid: waiting, projectUuid: openProject, title: short, state: "waiting", assignee: null },
          clearFirst: [
            {
              uuid: moving, projectUuid: openProject, title: short, state: "in_progress",
              assignee: { type: "user", uuid: owner.actorUuid, name: "Owner", avatarSeed: expect.any(String) },
            },
            hidden,
          ],
        },
        { kind: "dependency", task: hidden },
      ]],
      ["next", true, []],
    ]);

    state.auth = owner;
    const { body: { data } } = await callRoute(getQueueRoute, { uuid: worker.actorUuid }, undefined, "GET");
    const own = await read(worker);
    expect(data.nextUp[0].blockers[0].task.title).toBe(`${long} waiting`);
    expect(own.nextUp[0].blockers).toHaveLength(2);
    expect(JSON.stringify(own).replaceAll(short, long)).toBe(
      JSON.stringify({ ...data, generatedAt: own.generatedAt }).replaceAll(`${long} waiting`, long).replaceAll(`${long} moving`, long),
    );
  });

  it("shortens the blocked flag reason for MCP and returns only its kind for a hidden task", async () => {
    const reason = "界".repeat(500);
    const block = { blockedReason: reason, blockedAt: new Date("2026-03-01T10:00:00Z"), blockedByType: "user", blockedByUuid: owner.actorUuid };
    const waitsFor = { blockedWaitingType: "agent", blockedWaitingUuid: worker.actorUuid, blockedUntil: new Date("2026-04-05T06:07:08Z") };
    await newTask("flagged", { ...block, ...waitsFor, priority: "high" });
    await newTask("Secret", { ...block, projectUuid: privateProject });
    await checkIn(await newTask("working", { ...block, status: "in_progress" }));

    const own = await read(worker);
    const flag = {
      kind: "manual_block",
      block: {
        reason: `${"界".repeat(61)}...`, waitingOn: null, since: "2026-03-01T10:00:00.000Z", until: null, pullRequest: null,
        setBy: { type: "user", uuid: owner.actorUuid, name: "Owner", avatarSeed: expect.any(String) },
      },
    };
    expect(own.nextUp.map((e) => [e.title, e.ready, e.blockers])).toEqual([
      ["flagged", false, [{
        ...flag,
        block: { ...flag.block, waitingOn: { type: "agent", uuid: worker.actorUuid, name: "Worker" }, until: "2026-04-05T06:07:08.000Z" },
      }]],
      ["Secret", false, [flag]],
    ]);
    expect(own.now.map((e) => [e.title, e.blockers])).toEqual([["working", [flag]]]);
    state.auth = owner;
    const { body: { data } } = await callRoute(getQueueRoute, { uuid: worker.actorUuid }, undefined, "GET");
    expect(data.nextUp[0].blockers[0].block.reason).toBe(reason);
    expect(JSON.stringify(own).replaceAll(flag.block.reason, reason)).toBe(
      JSON.stringify({ ...data, generatedAt: own.generatedAt }),
    );

    const outside = await read(await newAgent("Outside PM", otherOwner, "pm_agent"), { agentUuid: worker.actorUuid });
    expect(outside.nextUp.map((e) => [e.title, e.ready, e.blockers])).toStrictEqual([
      ["flagged", false, [expect.objectContaining({ kind: "manual_block", block: expect.objectContaining({ reason: flag.block.reason }) })]],
      [null, false, [{ kind: "manual_block" }]],
    ]);
  });

  it("applies the agent key’s resource read permissions to human waits and their counts", async () => {
    const taskUuid = await newTask("Held task");
    const document = await db.document.create({ data: {
      companyUuid, projectUuid: openProject, title: "Restricted document", type: "prd", createdByUuid: worker.actorUuid,
    } });
    const rounds = await Promise.all([
      { targetType: "task", targetUuid: taskUuid },
      { targetType: "document", targetUuid: document.uuid },
    ].map((target) => db.questionRound.create({ data: {
      ...target, companyUuid, roundNumber: 1, createdByType: "agent", createdByUuid: worker.actorUuid,
      addressees: [{ type: "user", uuid: owner.actorUuid }],
    } })));

    const restricted: AgentAuthContext = { ...worker, roles: [], permissions: ["task:read"] };
    const queue = await read(restricted);
    expect(queue.nextUp[0]).toMatchObject({ ready: false, blockers: [{ uuid: rounds[0].uuid, kind: "questions" }] });
    expect(queue.waiting).toEqual([]);
    expect(queue.totals.waiting).toBe(0);
    expect((await read({ ...restricted, projectUuids: [privateProject] })).waitingLeftOut).toBe(1);

    const withDocumentRead = await read({ ...restricted, permissions: ["task:read", "document:read"] });
    expect(withDocumentRead.waiting).toMatchObject([{ uuid: rounds[1].uuid, kind: "questions" }]);
    const withoutTaskRead = await read({ ...restricted, permissions: ["document:read"] });
    expect(withoutTaskRead.nextUp[0]).toMatchObject({ ready: false, blockers: [] });
  });

  it("keeps dependency readiness and reserves reviewer identities for keys with task read access", async () => {
    const held = await newTask("Held");
    const unassigned = { assigneeType: null, assigneeUuid: null };
    const review = await newTask("Review", { ...unassigned, status: "to_verify" });
    const intermediate = await newTask("Intermediate", { ...unassigned, status: "open" });
    await db.taskDependency.createMany({ data: [
      { taskUuid: held, dependsOnUuid: review },
      { taskUuid: held, dependsOnUuid: intermediate },
      { taskUuid: intermediate, dependsOnUuid: review },
    ] });

    const visible = await read({ ...worker, permissions: ["task:read"] });
    const expected = { uuid: review, reviewers: [{ type: "user", uuid: owner.actorUuid, name: "Owner" }] };
    expect(visible.nextUp[0]).toMatchObject({ ready: false, blockers: [
      { kind: "dependency", task: expected },
      { kind: "dependency", clearFirst: [expected] },
    ] });

    const restricted = await read({ ...worker, roles: [], permissions: ["document:read"] });
    const [direct, nested] = restricted.nextUp[0].blockers;
    expect(restricted.nextUp[0].ready).toBe(false);
    expect(direct).toMatchObject({ kind: "dependency", task: { uuid: review, state: "waits_for_review" } });
    expect(direct).not.toHaveProperty("task.reviewers");
    expect(nested).toMatchObject({
      kind: "dependency", task: { uuid: intermediate, state: "waiting" },
      clearFirst: [{ uuid: review, state: "waits_for_review" }],
    });
    expect(nested).not.toHaveProperty("clearFirst.0.reviewers");
  });

  it.each(["task", "comment"])("returns a non-blocking mention on a %s with the same Queue fields", async (sourceType) => {
    const taskUuid = await newTask("Mentioned task");
    const comment = sourceType === "comment" ? await db.comment.create({ data: {
      companyUuid, targetType: "task", targetUuid: taskUuid, content: "Please review this",
      authorType: "agent", authorUuid: worker.actorUuid,
    } }) : null;
    const mention = await db.mention.create({ data: {
      companyUuid, sourceType, sourceUuid: comment?.uuid ?? taskUuid,
      actorType: "agent", actorUuid: worker.actorUuid, mentionedType: "user", mentionedUuid: owner.actorUuid,
    } });
    const queue = await read(worker);
    expect(queue.nextUp[0]).toMatchObject({ ready: true });
    expect(queue.nextUp[0].blockers).toEqual([{
      uuid: mention.uuid, kind: "mention", item: {
        type: "task", uuid: taskUuid, title: "Mentioned task", projectUuid: openProject,
      },
      waitingFor: [{ type: "user", uuid: owner.actorUuid, name: "Owner" }],
      since: (comment?.createdAt ?? mention.createdAt).toISOString(), holdsStart: false, questionCount: null,
    }]);
  });

  it("returns every wait through the service, web route and MCP and skips held tasks on every page", async () => {
    const now = await newTask("now", { status: "in_progress" });
    await checkIn(now);
    const working = await newTask("working", { status: "in_progress" });
    const questionHeld = await newTask("question held", { priority: "high" });
    const approvalHeld = await newTask("approval held");
    const mentioned = await newTask("mention alone");
    const ready = await newTask("ready", { priority: "low" });
    const hidden = await newTask("hidden held", { projectUuid: privateProject, priority: "high" });
    const verification = await newTask("verification", { status: "to_verify", updatedAt: new Date("2026-01-02") });
    const addressees = [{ type: "user", uuid: owner.actorUuid }];
    const questionOn = (targetUuid: string) => db.questionRound.create({ data: {
      companyUuid, targetType: "task", targetUuid, roundNumber: 1,
      createdByType: "agent", createdByUuid: worker.actorUuid, addressees,
    } });
    const approvalOn = (targetType: string, targetUuid: string) => db.approvalRequest.create({ data: {
      companyUuid, targetType, targetUuid, addressees, question: "Which choice?",
      options: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
      createdByUuid: worker.actorUuid, createdAt: new Date("2026-01-03"),
    } });
    const mentionOn = (targetUuid: string) => db.mention.create({ data: {
      companyUuid, sourceType: "task", sourceUuid: targetUuid,
      actorType: "agent", actorUuid: worker.actorUuid, mentionedType: "user", mentionedUuid: owner.actorUuid,
    } });
    const proposal = await db.proposal.create({ data: {
      companyUuid, projectUuid: openProject, status: "pending", title: "Proposal", inputType: "idea", inputUuids: [],
      createdByType: "agent", createdByUuid: worker.actorUuid, updatedAt: new Date("2026-01-01"),
    } });
    const document = await db.document.create({ data: {
      companyUuid, projectUuid: privateProject, title: "Private document", type: "prd", createdByUuid: worker.actorUuid,
    } });
    const [nowGate, workingGate, heldQuestion, heldApproval, mention, hiddenQuestion, documentRequest] = await Promise.all([
      questionOn(now), approvalOn("task", working), questionOn(questionHeld), approvalOn("task", approvalHeld),
      mentionOn(mentioned), questionOn(hidden), approvalOn("document", document.uuid),
    ]);

    const queue = await read(worker);
    const service = await getAgentQueue(worker, worker.actorUuid);
    state.auth = owner;
    const { body: { data } } = await callRoute(getQueueRoute, { uuid: worker.actorUuid }, undefined, "GET");
    expect({ ...queue, generatedAt: null }).toEqual({ ...service, generatedAt: null });
    expect({ ...queue, generatedAt: null }).toEqual({ ...data, generatedAt: null });
    expect(queue.now[0].blockers).toEqual([expect.objectContaining({ uuid: nowGate.uuid, kind: "questions", holdsStart: false, questionCount: 0 })]);
    expect(queue.inProgress[0].blockers).toEqual([expect.objectContaining({ uuid: workingGate.uuid, kind: "approval_request", holdsStart: false })]);
    const next = queue.nextUp.map((entry) => [entry.taskUuid, entry.ready, entry.blockers.map((blocker) => "uuid" in blocker ? blocker.uuid : blocker.kind)]);
    expect(next).toEqual(expect.arrayContaining([
      [questionHeld, false, [heldQuestion.uuid]], [approvalHeld, false, [heldApproval.uuid]],
      [mentioned, true, [mention.uuid]], [hidden, false, [hiddenQuestion.uuid]], [ready, true, []],
    ]));
    expect(queue.nextUp[0].priority).toBe("high");
    expect(queue.waiting.map(({ uuid, kind }) => [uuid, kind])).toEqual([
      [proposal.uuid, "proposal_approval"], [verification, "verification"], [documentRequest.uuid, "approval_request"],
    ]);
    expect(queue).toMatchObject({ totals: { waiting: 3 }, waitingLeftOut: 0 });

    const limited = await read({ ...worker, projectUuids: [openProject] });
    expect(limited.nextUp).toEqual(queue.nextUp.filter((entry) => entry.projectUuid === openProject));
    expect(limited.waiting).toEqual(queue.waiting.slice(0, 2));
    // The excluded task is outside the connection’s groups, so its agent-authored
    // question and the document approval both count as waits outside the filter.
    expect(limited).toMatchObject({ totals: { waiting: 2 }, waitingLeftOut: 2 });

    const reader = await newAgent("Outside PM", otherOwner, "pm_agent");
    const outside = await read(reader, { agentUuid: worker.actorUuid });
    expect(outside.nextUp.find((entry) => entry.taskUuid === hidden)).toMatchObject({ title: null, ready: false, blockers: [] });
    expect(outside.waiting).toEqual(queue.waiting.slice(0, 2));
    expect(outside.waitingLeftOut).toBe(0);

    const readyUuids = queue.nextUp.filter((entry) => entry.ready).map((entry) => entry.taskUuid).sort();
    const listed: string[] = [];
    for (const page of [1, 2, 3]) {
      const result = await call(worker, { projectUuid: openProject, page, pageSize: 1 }, "chorus_get_unblocked_tasks");
      expect(result.isError, result.text).toBe(false);
      const { tasks, total } = JSON.parse(result.text);
      expect(total).toBe(2);
      expect(tasks).toHaveLength(page <= 2 ? 1 : 0);
      listed.push(...tasks.map((entry: { uuid: string }) => entry.uuid));
    }
    expect(listed.sort()).toEqual(readyUuids);

    for (const taskUuid of [questionHeld, approvalHeld]) {
      const start = await call(worker, { taskUuid, status: "in_progress" }, "chorus_update_task");
      expect(start.isError, start.text).toBe(false);
      expect((await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } })).status).toBe("in_progress");
    }
  });

  it("caps standalone waits and cuts them from the end before dropping tasks", async () => {
    await fillQueue();
    const proposals = Array.from({ length: 101 }, (_, i) => ({
      uuid: randomUUID(), companyUuid, projectUuid: i % 2 ? openProject : privateProject,
      status: "pending", title: "界".repeat(256), inputType: "idea", inputUuids: [],
      createdByType: "agent", createdByUuid: worker.actorUuid, updatedAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
    }));
    await db.proposal.createMany({ data: proposals });
    const service = await getAgentQueue(worker, worker.actorUuid);
    expect(service?.waiting.map((gate) => gate.uuid)).toEqual(proposals.slice(0, 100).map((p) => p.uuid));
    const { text } = await call(worker);
    const queue: AgentQueue = JSON.parse(text);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_COLLECTION_JSON_BYTES);
    expect(titles(queue)).toEqual(FULL);
    expect(queue.totals).toEqual({ now: 1, inProgress: 1, nextUp: 2, waiting: 101 });
    expect(queue.waiting.length).toBeGreaterThan(0);
    expect(queue.waiting.length).toBeLessThan(100);
    expect(queue.waiting).toEqual(service?.waiting.slice(0, queue.waiting.length));
  });

  it("shortens a wide dependency graph before dropping any ready task", async () => {
    const blocked = await newTask("blocked first", { priority: "high" });
    const ready = await newTask("ready afterwards");
    const branch = Array.from({ length: 11 }, () => randomUUID());
    const roots = Array.from({ length: 11 }, () => randomUUID());
    await db.task.createMany({ data: [...branch, ...roots].map((uuid) => ({
      uuid, companyUuid, projectUuid: openProject, title: "界".repeat(256), status: "open", createdByUuid: owner.actorUuid,
    })) });
    await db.taskDependency.createMany({ data: branch.flatMap((uuid) => [
      { taskUuid: blocked, dependsOnUuid: uuid }, ...roots.map((root) => ({ taskUuid: uuid, dependsOnUuid: root })),
    ]) });
    const { text } = await call(worker);
    const queue = JSON.parse(text);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_COLLECTION_JSON_BYTES);
    expect(queue.nextUp.map((entry: AgentQueue["nextUp"][number]) => [entry.taskUuid, entry.ready])).toEqual([[blocked, false], [ready, true]]);
    expect(queue.totals.nextUp).toBe(2);
    const first = queue.nextUp[0];
    expect(first.blockersLeftOut).toBeGreaterThan(0);
    expect(first.blockers.length + first.blockersLeftOut).toBe(11);
    expect(first.blockers[0].clearFirstLeftOut).toBeGreaterThan(0);
    expect(first.blockers[0].clearFirst.length + first.blockers[0].clearFirstLeftOut).toBe(11);
  });

  it("shortens large reviewer lists while keeping the blocked task and the ready task after it", async () => {
    const base = { companyUuid, projectUuid: openProject };
    const reviewers = Array.from({ length: 300 }, () => ({
      uuid: randomUUID(), companyUuid, oidcSub: randomUUID(), name: "界".repeat(250),
    }));
    await db.user.createMany({ data: reviewers });
    const ideas = reviewers.map((reviewer) => ({
      ...base, uuid: randomUUID(), title: "Idea", createdByUuid: reviewer.uuid,
    }));
    await db.idea.createMany({ data: ideas });
    const proposal = await db.proposal.create({ data: {
      ...base, title: "Plan", status: "approved", inputType: "idea", inputUuids: ideas.map((idea) => idea.uuid),
      createdByUuid: owner.actorUuid,
    } });
    const review = await newTask("Review", { status: "to_verify", proposalUuid: proposal.uuid, assigneeType: null, assigneeUuid: null });
    const blocked = await newTask("Blocked", { priority: "high" });
    const ready = await newTask("Ready");
    await db.taskDependency.create({ data: { taskUuid: blocked, dependsOnUuid: review } });

    const { text } = await call(worker);
    const queue = JSON.parse(text);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_COLLECTION_JSON_BYTES);
    expect(queue.nextUp.map((entry: AgentQueue["nextUp"][number]) => entry.taskUuid)).toEqual([blocked, ready]);
    const task = queue.nextUp[0].blockers[0].task;
    expect(task.reviewers).toHaveLength(32);
    expect(task.reviewersLeftOut).toBeGreaterThan(0);
    expect(task.reviewers.length + task.reviewersLeftOut).toBe(reviewers.length);
    expect(task.reviewers[0].name).toBe(`${"界".repeat(61)}...`);

    // Reusing one large reviewer list across many queue entries must still keep the ready task in the response.
    const moreBlocked = await Promise.all(Array.from({ length: 10 }, (_, i) => newTask(`Also blocked ${i}`, { priority: "high" })));
    await db.taskDependency.createMany({ data: moreBlocked.map((taskUuid) => ({ taskUuid, dependsOnUuid: review })) });
    const trimmed = await call(worker);
    expect(Buffer.byteLength(trimmed.text)).toBeLessThanOrEqual(MAX_COLLECTION_JSON_BYTES);
    const trimmedNextUp: Array<{ taskUuid: string; blockers: Array<{ task: typeof task }> }> = JSON.parse(trimmed.text).nextUp;
    expect(trimmedNextUp.map((entry) => entry.taskUuid).sort()).toEqual([blocked, ...moreBlocked, ready].sort());
    for (const entry of trimmedNextUp.filter((entry) => entry.taskUuid !== ready)) {
      const { reviewers: kept, reviewersLeftOut } = entry.blockers[0].task;
      expect(kept.length).toBeLessThan(32);
      expect(kept.length + reviewersLeftOut).toBe(reviewers.length);
    }
  });

  it("keeps queue entries when agent and recipient names and many flag reasons are long", async () => {
    const longName = "界".repeat(MAX_COLLECTION_JSON_BYTES);
    await db.agent.update({ where: { uuid: worker.actorUuid }, data: { name: longName } });
    await db.user.update({ where: { uuid: owner.actorUuid }, data: { name: longName } });
    await db.task.createMany({ data: Array.from({ length: 100 }, (_, i) => ({
      companyUuid, projectUuid: openProject, title: `Flagged ${i}`, status: "assigned", createdByUuid: owner.actorUuid,
      assigneeType: "agent", assigneeUuid: worker.actorUuid,
      blockedAt: new Date(), blockedByType: "user", blockedByUuid: owner.actorUuid, blockedReason: "界".repeat(500),
    })) });
    const { text } = await call(worker);
    const queue: AgentQueue = JSON.parse(text);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_COLLECTION_JSON_BYTES);
    expect(queue.agent.name).toBe(`${"界".repeat(61)}...`);
    expect(queue.totals.nextUp).toBe(100);
    expect(queue.nextUp.length).toBeGreaterThan(9);
    expect(queue.nextUp[0]).toMatchObject({ ready: false, blockers: [{
      kind: "manual_block", block: { reason: queue.agent.name, setBy: { name: queue.agent.name } },
    }] });
  });

  it("is not ready for a task the agent can no longer open, as the start of that task is refused", async () => {
    // Each request has its own auth object. The access check keeps its answers on it.
    const start = (taskUuid: string) => call({ ...worker }, { taskUuid, status: "in_progress" }, "chorus_update_task");
    const secret = await newTask("Secret", { projectUuid: privateProject, priority: "high" });
    await newTask("open");
    await db.projectMember.create({ data: { companyUuid, projectUuid: privateProject, userUuid: otherOwner.actorUuid, role: "admin" } });
    expect((await read(worker)).nextUp.map((e) => [e.title, e.ready])).toEqual([["Secret", true], ["open", true]]);

    // Removing the agent's owner from the project leaves the agent's task there assigned.
    await removeMember(otherOwner, privateProject, owner.actorUuid);
    expect(await db.task.findUniqueOrThrow({ where: { uuid: secret } })).toMatchObject({ status: "assigned", assigneeUuid: worker.actorUuid });
    expect((await read(worker)).nextUp.map((e) => [e.title, e.ready, e.blockers])).toEqual([[null, false, []], ["open", true, []]]);
    expect(await start(secret)).toEqual({ isError: true, text: "Task not found" });
    expect((await db.task.findUniqueOrThrow({ where: { uuid: secret } })).status).toBe("assigned");

    // A viewer's agent can read the task and still can't start it.
    await db.projectMember.create({ data: { companyUuid, projectUuid: privateProject, userUuid: owner.actorUuid, role: "viewer" } });
    expect((await read(worker)).nextUp.map((e) => [e.title, e.ready])).toEqual([["Secret", false], ["open", true]]);
    expect(await start(secret)).toEqual({ isError: true, text: "Insufficient project access" });

    await db.projectMember.updateMany({ where: { projectUuid: privateProject, userUuid: owner.actorUuid }, data: { role: "editor" } });
    expect((await read(worker)).nextUp.map((e) => [e.title, e.ready])).toEqual([["Secret", true], ["open", true]]);
    expect(await start(secret)).toMatchObject({ isError: false });
  });

  it("retains newer waits when an older approval has many fallback recipients", async () => {
    await db.user.createMany({ data: Array.from({ length: 250 }, () => ({
      companyUuid, name: "界".repeat(64), oidcSub: randomUUID(),
      authType: "local", workspaceAdmin: true, status: "active",
    })) });
    const document = await db.document.create({ data: {
      companyUuid, projectUuid: openProject, title: "Document", type: "prd", createdByUuid: worker.actorUuid,
    } });
    const approval = await db.approvalRequest.create({ data: {
      companyUuid, targetType: "document", targetUuid: document.uuid, addressees: [],
      question: "Which choice?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
      createdByUuid: worker.actorUuid, createdAt: new Date("2025-01-01"),
    } });
    const round = await db.questionRound.create({ data: {
      companyUuid, targetType: "document", targetUuid: document.uuid, roundNumber: 1,
      createdByType: "agent", createdByUuid: worker.actorUuid,
      addressees: [{ type: "user", uuid: owner.actorUuid }],
    } });

    const queue = await read(worker);
    expect(queue.totals.waiting).toBe(2);
    expect(queue.waiting.map((gate) => gate.uuid)).toEqual([approval.uuid, round.uuid]);
    const older = queue.waiting[0];
    expect(older).toHaveProperty("waitingForLeftOut", 250 - older.waitingFor.length);
    expect(older.waitingFor.length).toBeGreaterThan(0);
    expect(older.waitingFor.length).toBeLessThan(250);
  });

  it("cuts a queue with blockers that is too large from the end and keeps the full counts", async () => {
    const title = (name: string, i: number) => `${name} ${String(i).padStart(2, "0")} ${"界".repeat(60)}`;
    const base = { companyUuid, projectUuid: openProject, createdByUuid: owner.actorUuid };
    const tasks = (name: string, status: string, data: object = {}) => Array.from({ length: 60 }, (_, i) => ({
      ...base, uuid: randomUUID(), title: title(name, i), status, ...data,
    }));
    const next = tasks("next", "assigned", { assigneeType: "agent", assigneeUuid: worker.actorUuid })
      .map((task, i) => ({ ...task, assignedAt: new Date(Date.UTC(2026, 0, 1, 0, i)) }));
    const waiting = tasks("waiting", "open");
    const moving = tasks("moving", "in_progress", { assigneeType: "user", assigneeUuid: owner.actorUuid });
    await db.task.createMany({ data: [...next, ...waiting, ...moving] });
    await db.taskDependency.createMany({ data: next.flatMap((task, i) => [
      { taskUuid: task.uuid, dependsOnUuid: waiting[i].uuid }, { taskUuid: waiting[i].uuid, dependsOnUuid: moving[i].uuid },
    ]) });

    const { text } = await call(worker);
    const queue: AgentQueue = JSON.parse(text);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_COLLECTION_JSON_BYTES);
    expect(queue.totals).toEqual({ now: 0, inProgress: 0, nextUp: 60, waiting: 0 });
    expect(queue.nextUp.length).toBeGreaterThan(0);
    expect(queue.nextUp.length).toBeLessThan(60);
    // The entries that are left are the first ones, each whole.
    expect(queue.nextUp.map((e) => [e.title, e.ready, e.blockers])).toEqual(queue.nextUp.map((_, i) => [title("next", i), false, [{
      kind: "dependency",
      task: { uuid: waiting[i].uuid, projectUuid: openProject, title: title("waiting", i), state: "waiting", assignee: null },
      clearFirst: [{
        uuid: moving[i].uuid, projectUuid: openProject, title: title("moving", i), state: "in_progress",
        assignee: { type: "user", uuid: owner.actorUuid, name: "Owner", avatarSeed: expect.any(String) },
      }],
    }]]));
    // The same queue without blockers fits whole, so it is the blockers that made it too large.
    await db.taskDependency.deleteMany({ where: { taskUuid: { in: next.map((task) => task.uuid) } } });
    expect((await read(worker)).nextUp).toHaveLength(60);
  });

  it("cuts a queue that is too large from the end and keeps the full counts", async () => {
    const title = (name: string, i: number) => `${name} ${String(i).padStart(2, "0")} ${"界".repeat(150)}`;
    const base = { companyUuid, projectUuid: openProject, createdByUuid: owner.actorUuid, assigneeType: "agent", assigneeUuid: worker.actorUuid };
    const tasks = (name: string, status: string) => Array.from({ length: 60 }, (_, i) => ({
      ...base, uuid: randomUUID(), title: title(name, i), status, assignedAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
    }));
    const now = tasks("now", "in_progress");
    await db.task.createMany({ data: [...now, ...tasks("active", "in_progress"), ...tasks("next", "assigned")] });
    const session = await db.agentSession.create({ data: { companyUuid, agentUuid: worker.actorUuid, name: "s", lastActiveAt: new Date() } });
    await db.sessionTaskCheckin.createMany({ data: now.map((task) => ({ sessionUuid: session.uuid, taskUuid: task.uuid })) });

    const { text } = await call(worker);
    const queue: AgentQueue = JSON.parse(text);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_COLLECTION_JSON_BYTES);
    expect(queue.totals).toEqual({ now: 60, inProgress: 60, nextUp: 60, waiting: 0 });
    // Now fits whole, In progress in part, and Next up went first.
    expect(queue.now).toHaveLength(60);
    expect(queue.nextUp).toEqual([]);
    expect(queue.inProgress.length).toBeGreaterThan(0);
    expect(queue.inProgress.length).toBeLessThan(60);
    expect(queue.inProgress.map((e) => e.title)).toEqual(queue.inProgress.map((_, i) => title("active", i)));
  });
});
