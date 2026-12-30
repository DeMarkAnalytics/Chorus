import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  agent: { findMany: vi.fn() },
  agentInstance: { findMany: vi.fn() },
  task: { findMany: vi.fn() },
  idea: { findMany: vi.fn() },
  proposal: { findMany: vi.fn() },
  daemonSessionTurn: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const getReported = vi.hoisted(() => vi.fn());
vi.mock("@/services/session.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/session.service")>(),
  getReportedActivitiesForAgents: getReported,
}));
const getMembers = vi.hoisted(() => vi.fn());
const getMemberMap = vi.hoisted(() => vi.fn());
vi.mock("@/services/project-access.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/project-access.service")>(),
  privateProjectMemberUuids: getMembers,
  privateProjectMembers: getMemberMap,
}));

const getLimits = vi.hoisted(() => vi.fn());
vi.mock("@/services/plan-limit.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/plan-limit.service")>(),
  agentTokenLimits: getLimits,
}));

const resolveScope = vi.hoisted(() => vi.fn());
const listProjects = vi.hoisted(() => vi.fn());
vi.mock("@/services/workspace-scope.service", () => ({
  resolveWorkspaceScopeProjects: resolveScope,
  listWorkspaceScopeProjects: listProjects,
}));

import {
  getActiveProjectUuids,
  getAgentActivities,
  getWorkspaceAgents,
  listWorkspaceScopeOptions,
} from "@/services/agent-activity.service";

const now = new Date("2026-12-08T12:00:00Z");
const company = "company-1";
// What makes an agent online: a fresh session, an online daemon connection, or a CLI lease.
const onlineAgents = [
  { sessions: { some: { companyUuid: company, status: "active", lastActiveAt: { gt: new Date("2026-12-08T11:00:00Z") } } } },
  { daemonConnections: { some: { companyUuid: company, status: "online", lastSeenAt: { gte: new Date("2026-12-08T11:58:30Z") } } } },
  { daemonSessions: { some: { companyUuid: company, cliLeaseHolder: { not: null }, cliLeaseExpiresAt: { gt: now } } } },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.agentInstance.findMany.mockResolvedValue([]);
  mockPrisma.task.findMany.mockResolvedValue([]);
  mockPrisma.idea.findMany.mockResolvedValue([]);
  mockPrisma.proposal.findMany.mockResolvedValue([]);
  mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([]);
  getReported.mockResolvedValue(new Map());
  getLimits.mockResolvedValue(new Map());
});

describe("getAgentActivities", () => {
  it("returns nothing for no agents without querying", async () => {
    expect((await getAgentActivities(company, [], { now })).size).toBe(0);
    expect(mockPrisma.task.findMany).not.toHaveBeenCalled();
  });

  it("marks an agent with nothing assigned idle", async () => {
    const r = await getAgentActivities(company, ["a1"], { now });
    expect(r.get("a1")).toEqual({ activity: "idle", source: "lifecycle" });
  });

  it("derives working, and waiting on review for a task in to_verify", async () => {
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "t1", title: "T1", status: "in_progress", assigneeType: "agent", assigneeUuid: "a1", sessionCheckins: [] },
      { uuid: "t2", title: "T2", status: "to_verify", assigneeType: "agent", assigneeUuid: "a2", sessionCheckins: [] },
    ]);
    const r = await getAgentActivities(company, ["a1", "a2"], { now });
    expect(r.get("a1")).toMatchObject({ activity: "working", entity: { uuid: "t1" } });
    expect(r.get("a2")).toMatchObject({
      activity: "waiting",
      wait: { on: "human", kind: "review" },
      entity: { uuid: "t2" },
    });
  });

  it("links current task check-ins even when the task is assigned to someone else", async () => {
    mockPrisma.task.findMany.mockResolvedValue([{
      uuid: "t1", title: "Task", status: "in_progress", assigneeType: "user", assigneeUuid: "person",
      sessionCheckins: [{ session: { agentUuid: "a1" } }],
    }]);
    const result = await getAgentActivities(company, ["a1"], { now, projectUuids: ["p1"] });
    expect(result.get("a1")).toMatchObject({ activity: "working", entity: { uuid: "t1" } });
    expect(result.has("person")).toBe(false);
    expect(mockPrisma.task.findMany.mock.calls[0][0].where.OR).toContainEqual({
      sessionCheckins: { some: {
        checkoutAt: null,
        session: { companyUuid: company, agentUuid: { in: ["a1"] }, status: "active",
          lastActiveAt: { gt: new Date("2026-12-08T11:00:00Z") } },
      } },
    });
  });

  it("counts a claimed but unstarted task as working, preferring in_progress", async () => {
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "t-claimed", title: "C", status: "assigned", assigneeType: "agent", assigneeUuid: "a1", sessionCheckins: [] },
      { uuid: "t-only", title: "O", status: "assigned", assigneeType: "agent", assigneeUuid: "a2", sessionCheckins: [] },
      { uuid: "t-active", title: "A", status: "in_progress", assigneeType: "agent", assigneeUuid: "a1", sessionCheckins: [] },
    ]);
    const r = await getAgentActivities(company, ["a1", "a2"], { now });
    expect(r.get("a1")).toMatchObject({ activity: "working", entity: { uuid: "t-active" } });
    expect(r.get("a2")).toMatchObject({ activity: "working", entity: { uuid: "t-only" } });
    expect(mockPrisma.task.findMany.mock.calls[0][0].where.status).toEqual({
      in: ["in_progress", "assigned", "to_verify"],
    });
  });

  it("queries only elaborating ideas and draft agent proposals", async () => {
    await getAgentActivities(company, ["a1"], { now });
    expect(mockPrisma.idea.findMany.mock.calls[0][0].where).toMatchObject({ status: "elaborating" });
    expect(mockPrisma.proposal.findMany.mock.calls[0][0].where).toMatchObject({
      status: "draft",
      createdByType: "agent",
      createdByUuid: { in: ["a1"] },
    });
    expect(mockPrisma.daemonSessionTurn.findMany.mock.calls[0][0].where).toMatchObject({
      status: "running",
      OR: [
        { trigger: { not: "cli_session" } },
        { session: { cliLeaseHolder: { not: null }, cliLeaseExpiresAt: { gt: now } } },
      ],
    });
  });

  it("resolves agent_instance assignees to their agent", async () => {
    mockPrisma.agentInstance.findMany.mockResolvedValue([{ uuid: "inst-1", agentUuid: "a1" }]);
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "t1", title: "T1", status: "in_progress", assigneeType: "agent_instance", assigneeUuid: "inst-1", sessionCheckins: [] },
    ]);
    const r = await getAgentActivities(company, ["a1"], { now, projectUuids: ["p1"] });
    expect(r.get("a1")?.activity).toBe("working");
    const where = mockPrisma.task.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ companyUuid: company, projectUuid: { in: ["p1"] } });
    expect(where.OR).toContainEqual({ assigneeType: "agent_instance", assigneeUuid: { in: ["inst-1"] } });
  });

  it("derives planning from an elaborating idea or a draft proposal", async () => {
    mockPrisma.idea.findMany.mockResolvedValue([
      { uuid: "i1", title: "Idea", assigneeType: "agent", assigneeUuid: "a1" },
    ]);
    mockPrisma.proposal.findMany.mockResolvedValue([{ uuid: "p1", title: "Prop", createdByUuid: "a2" }]);
    const r = await getAgentActivities(company, ["a1", "a2"], { now });
    expect(r.get("a1")).toMatchObject({ activity: "planning", entity: { type: "idea", uuid: "i1" } });
    expect(r.get("a2")).toMatchObject({ activity: "planning", entity: { type: "proposal", uuid: "p1" } });
  });

  it("derives researching from a running research turn in scope", async () => {
    const turn = (agentUuid: string, ideaUuid: string, status = "running") => ({
      status,
      trigger: "research_requested",
      startedAt: new Date(now.getTime() - 1000),
      endedAt: null,
      session: { sessionId: ideaUuid, agentUuid, directIdeaUuid: ideaUuid, cliLeaseExpiresAt: null },
    });
    mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([turn("a1", "i1"), turn("a2", "i-other-project")]);
    mockPrisma.idea.findMany.mockImplementation(async ({ where }) =>
      where.uuid ? [
        { uuid: "i1", title: "Idea", projectUuid: "p1" },
        { uuid: "i-other-project", title: "Other idea", projectUuid: "p2" },
      ] : [],
    );
    const r = await getAgentActivities(company, ["a1", "a2"], { now, projectUuids: ["p1"] });
    expect(r.get("a1")).toMatchObject({ activity: "researching", entity: { uuid: "i1" } });
    expect(r.get("a2")?.activity).toBe("idle");
  });

  it("keeps live project review and CLI work linked without counting an expired CLI lease", async () => {
    function turn(agentUuid: string, trigger: string, cliLeaseExpiresAt: Date | null, cliLeaseHolder: string | null = "lease") {
      return {
        status: "running", trigger, startedAt: new Date(now.getTime() - 1000), endedAt: null,
        session: { sessionId: `review:task:${agentUuid}`, agentUuid, directIdeaUuid: null, cliLeaseHolder, cliLeaseExpiresAt },
      };
    }
    mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([
      turn("a1", "review_requested", null),
      turn("a2", "cli_session", new Date(now.getTime() + 1000)),
      turn("a3", "cli_session", now),
      turn("a4", "review_requested", null),
      turn("a5", "cli_session", new Date(now.getTime() + 1000), null),
    ]);
    mockPrisma.task.findMany.mockImplementation(async ({ where }) => where.uuid ? [
      { uuid: "a1", title: "Review task", projectUuid: "p1" },
      { uuid: "a2", title: "CLI work", projectUuid: "p1" },
      { uuid: "a3", title: "Expired work", projectUuid: "p1" },
      { uuid: "a4", title: "Other project", projectUuid: "p2" },
      { uuid: "a5", title: "Incomplete lease", projectUuid: "p1" },
    ] : []);

    const result = await getAgentActivities(company, ["a1", "a2", "a3", "a4", "a5"], { now, projectUuids: ["p1"] });
    expect(result.get("a1")).toEqual({ activity: "working", source: "lifecycle",
      entity: { type: "task", uuid: "a1", title: "Review task", projectUuid: "p1" } });
    expect(result.get("a2")).toMatchObject({ activity: "working", entity: { uuid: "a2" } });
    expect(result.get("a3")).toEqual({ activity: "idle", source: "lifecycle" });
    expect(result.get("a4")).toEqual({ activity: "idle", source: "lifecycle" });
    expect(result.get("a5")).toEqual({ activity: "idle", source: "lifecycle" });
  });

  it("lets a fresh report override the lifecycle", async () => {
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "t1", title: "T1", status: "in_progress", assigneeType: "agent", assigneeUuid: "a1", sessionCheckins: [] },
    ]);
    getReported.mockResolvedValue(
      new Map([["a1", { activity: "waiting", waitingOn: "machine", reason: "ci", reportedAt: now }]]),
    );
    const r = await getAgentActivities(company, ["a1"], { now });
    expect(r.get("a1")).toMatchObject({ activity: "waiting", source: "reported", wait: { on: "machine" } });
    expect(getReported).toHaveBeenCalledWith(company, ["a1"], now);
  });
});

describe("getWorkspaceAgents", () => {
  const auth = { type: "user" as const, companyUuid: company, actorUuid: "viewer" };
  const working = (agentUuid: string, taskUuid: string) => ({
    uuid: taskUuid, title: taskUuid, status: "in_progress", assigneeType: "agent", assigneeUuid: agentUuid, sessionCheckins: [],
  });

  beforeEach(() => {
    getMembers.mockResolvedValue(null);
    resolveScope.mockResolvedValue(["p1", "p2"]);
    mockPrisma.agent.findMany.mockResolvedValue([
      { uuid: "a1", name: "Busy", ownerUuid: "o1" },
      { uuid: "a2", name: "Idle", ownerUuid: "o2" },
    ]);
    mockPrisma.task.findMany.mockResolvedValue([working("a1", "t1")]);
  });

  it("scopes presence to private project members and work to the project, and links entities to their project", async () => {
    getMembers.mockResolvedValue(["owner-1"]);
    resolveScope.mockResolvedValue(["p1"]);
    mockPrisma.task.findMany.mockResolvedValue([{ ...working("a1", "t1"), projectUuid: "p1" }]);

    const agents = await getWorkspaceAgents(company, { kind: "project", projectUuid: "p1" }, { auth, now });
    expect(agents).toEqual([
      { key: "a1", name: "Busy", activity: "working", source: "lifecycle",
        entity: { type: "task", uuid: "t1", title: "t1", projectUuid: "p1" } },
    ]);
    expect(mockPrisma.agent.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        companyUuid: company,
        ownerUuid: { in: ["owner-1"] },
        OR: onlineAgents,
      },
    }));
    expect(mockPrisma.task.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyUuid: company, projectUuid: { in: ["p1"] } }),
    }));
  });

  it("shares the wait category and keeps unscoped reason text with the agent owner", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: "a1", name: "One", ownerUuid: "owner" }]);
    getReported.mockResolvedValue(new Map([
      ["a1", { activity: "waiting", waitingOn: "human", reason: "Private review details", reportedAt: now }],
    ]));
    const [shared] = await getWorkspaceAgents(company, { kind: "all" }, { auth, now });
    expect(shared).toMatchObject({ activity: "waiting", source: "reported", wait: { on: "human" } });
    expect(shared).not.toHaveProperty("reason");
    const [owned] = await getWorkspaceAgents(company, { kind: "all" }, { auth: { ...auth, actorUuid: "owner" }, now });
    expect(owned.reason).toBe("Private review details");
  });

  it("lists every online agent for all, resolving work against the accessible projects only", async () => {
    const agents = await getWorkspaceAgents(company, { kind: "all" }, { auth, now });
    expect(agents.map((a) => [a.key, a.activity])).toEqual([["a1", "working"], ["a2", "idle"]]);
    expect(resolveScope).toHaveBeenCalledWith(auth, { kind: "all" });
    expect(mockPrisma.task.findMany.mock.calls[0][0].where.projectUuid).toEqual({ in: ["p1", "p2"] });
    expect(getMembers).not.toHaveBeenCalled();
  });

  it.each([
    [{ kind: "group" as const, groupUuid: "g1" }],
    [{ kind: "project" as const, projectUuid: "p1" }],
  ])("keeps only agents with work in the %j scope", async (scope) => {
    const agents = await getWorkspaceAgents(company, scope, { auth, now });
    expect(agents.map((a) => a.key)).toEqual(["a1"]);
  });

  it("narrows a project scope to private project members and leaves group and all alone", async () => {
    getMembers.mockResolvedValue(["o1"]);
    await getWorkspaceAgents(company, { kind: "project", projectUuid: "p1" }, { auth, now });
    expect(getMembers).toHaveBeenCalledWith(company, "p1");
    expect(mockPrisma.agent.findMany.mock.calls[0][0].where.ownerUuid).toEqual({ in: ["o1"] });

    mockPrisma.agent.findMany.mockClear();
    await getWorkspaceAgents(company, { kind: "group", groupUuid: "g1" }, { auth, now });
    expect(mockPrisma.agent.findMany.mock.calls[0][0].where).not.toHaveProperty("ownerUuid");
  });

  it("hides a reported-only agent in project and group scopes but lists it in all", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    getReported.mockResolvedValue(new Map([
      ["a2", { activity: "working", reason: "private", reportedAt: now }],
    ]));
    const all = await getWorkspaceAgents(company, { kind: "all" }, { auth, now });
    expect(all.find((a) => a.key === "a2")).toMatchObject({ activity: "working", source: "reported" });
    for (const scope of [{ kind: "group" as const, groupUuid: "g1" }, { kind: "project" as const, projectUuid: "p1" }]) {
      expect(await getWorkspaceAgents(company, scope, { auth, now })).toEqual([]);
    }
  });

  it("keeps an agent that has a lifecycle signal in scope even when a report overrides its activity", async () => {
    getReported.mockResolvedValue(new Map([["a1", { activity: "waiting", waitingOn: "machine", reportedAt: now }]]));
    const agents = await getWorkspaceAgents(company, { kind: "group", groupUuid: "g1" }, { auth, now });
    expect(agents).toMatchObject([{ key: "a1", activity: "waiting", source: "reported" }]);
  });

  it("counts a planning idea or draft proposal as a signal", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.idea.findMany.mockResolvedValue([
      { uuid: "i1", title: "Idea", assigneeType: "agent", assigneeUuid: "a2" },
    ]);
    const agents = await getWorkspaceAgents(company, { kind: "group", groupUuid: "g1" }, { auth, now });
    expect(agents).toMatchObject([{ key: "a2", activity: "planning" }]);
    expect(mockPrisma.idea.findMany.mock.calls[0][0].where.projectUuid).toEqual({ in: ["p1", "p2"] });
  });

  it("ignores a live turn on a project outside the accessible set", async () => {
    mockPrisma.task.findMany.mockImplementation(async ({ where }) => where.uuid
      ? [{ uuid: "hidden-task", title: "Hidden", projectUuid: "private-hidden" }] : []);
    mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([{
      status: "running", trigger: "review_requested", startedAt: new Date(now.getTime() - 1000), endedAt: null,
      session: { sessionId: "review:hidden-task:a1", agentUuid: "a1", directIdeaUuid: null, cliLeaseHolder: null, cliLeaseExpiresAt: null },
    }]);
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: "a1", name: "Busy", ownerUuid: "o1" }]);
    expect(await getWorkspaceAgents(company, { kind: "group", groupUuid: "g1" }, { auth, now })).toEqual([]);
    const [idle] = await getWorkspaceAgents(company, { kind: "all" }, { auth, now });
    expect(idle).toEqual({ key: "a1", name: "Busy", activity: "idle", source: "lifecycle" });
  });

  it("matches nothing in a scope whose accessible project set is empty", async () => {
    resolveScope.mockResolvedValue([]);
    mockPrisma.task.findMany.mockResolvedValue([]);
    expect(await getWorkspaceAgents(company, { kind: "group", groupUuid: "g1" }, { auth, now })).toEqual([]);
    expect(mockPrisma.task.findMany.mock.calls[0][0].where.projectUuid).toEqual({ in: [] });
  });

  it("propagates a denied scope without reading agents", async () => {
    resolveScope.mockRejectedValue(new Error("denied"));
    await expect(getWorkspaceAgents(company, { kind: "group", groupUuid: "g1" }, { auth, now })).rejects.toThrow("denied");
    expect(mockPrisma.agent.findMany).not.toHaveBeenCalled();
  });

  it("rejects an auth context from another company", async () => {
    await expect(getWorkspaceAgents("other", { kind: "all" }, { auth, now })).rejects.toThrow();
    expect(resolveScope).not.toHaveBeenCalled();
  });

  it("shows report reason text only to the agent's owner", async () => {
    getReported.mockResolvedValue(new Map([["a1", { activity: "working", reason: "secret", reportedAt: now }]]));
    const [shared] = await getWorkspaceAgents(company, { kind: "all" }, { auth, now });
    expect(shared).not.toHaveProperty("reason");
    const [owned] = await getWorkspaceAgents(company, { kind: "all" }, { auth: { ...auth, actorUuid: "o1" }, now });
    expect(owned.reason).toBe("secret");
  });
});

describe("getWorkspaceAgents: token limits", () => {
  const auth = { type: "user" as const, companyUuid: company, actorUuid: "viewer" };
  const H = 60 * 60 * 1000;
  const resetsAt = new Date(now.getTime() + 2 * H);
  const observedAt = new Date(now.getTime() - H);
  const limited = (state: "out" | "near") => new Map([["a1", { state, resetsAt, observedAt }], ["a2", null]]);
  const shown = (state: "out" | "near") => ({ state, resetsAt: resetsAt.toISOString() });
  const t1 = { type: "task", uuid: "t1", title: "t1", projectUuid: "p1" };
  // A run for a task of project p2, which the scopes below do not hold.
  const runElsewhere = (startedAt: Date, agentUuid = "a1") => ({
    status: "running", trigger: "task_assigned", startedAt, endedAt: null,
    session: { sessionId: `task:elsewhere:${agentUuid}`, agentUuid, directIdeaUuid: null, cliLeaseHolder: null, cliLeaseExpiresAt: null },
  });
  const projectP1 = { kind: "project" as const, projectUuid: "p1" };

  beforeEach(() => {
    getMembers.mockResolvedValue(null);
    resolveScope.mockResolvedValue(["p1"]);
    mockPrisma.agent.findMany.mockResolvedValue([
      { uuid: "a1", name: "Ember", ownerUuid: "o1" },
      { uuid: "a2", name: "Onyx", ownerUuid: "o2" },
    ]);
    // The task list of the scope, and the lookup of a run's task.
    mockPrisma.task.findMany.mockImplementation(async ({ where }) => where.uuid
      ? [{ uuid: "elsewhere", title: "Elsewhere", projectUuid: "p2" }]
      : [{ uuid: "t1", title: "t1", projectUuid: "p1", status: "in_progress", assigneeType: "agent", assigneeUuid: "a1", sessionCheckins: [] }]);
  });

  it("reads the limits of the online agents at the time of the view", async () => {
    await getWorkspaceAgents(company, { kind: "all" }, { auth, now });
    expect(getLimits).toHaveBeenCalledTimes(1);
    expect(getLimits).toHaveBeenCalledWith(company, ["a1", "a2"], now);
  });

  it("sends an agent that is out of tokens to the arcade with its work, and leaves the others alone", async () => {
    getLimits.mockResolvedValue(limited("out"));
    expect(await getWorkspaceAgents(company, { kind: "all" }, { auth, now })).toEqual([
      { key: "a1", name: "Ember", activity: "idle", source: "lifecycle", limit: shown("out"), relatedEntity: t1 },
      { key: "a2", name: "Onyx", activity: "idle", source: "lifecycle" },
    ]);
  });

  it("keeps an agent in the arcade in the view of the project and the group it has work in", async () => {
    getLimits.mockResolvedValue(limited("out"));
    for (const scope of [projectP1, { kind: "group" as const, groupUuid: "g1" }]) {
      expect(await getWorkspaceAgents(company, scope, { auth, now })).toEqual([
        { key: "a1", name: "Ember", activity: "idle", source: "lifecycle", limit: shown("out"), relatedEntity: t1 },
      ]);
    }
  });

  it("leaves a limited agent without work in the scope out of a project's view, as an idle agent is", async () => {
    getLimits.mockResolvedValue(new Map([["a1", null], ["a2", { state: "out", resetsAt, observedAt }]]));
    expect((await getWorkspaceAgents(company, projectP1, { auth, now })).map((agent) => agent.key)).toEqual(["a1"]);
    expect(await getWorkspaceAgents(company, { kind: "all" }, { auth, now })).toContainEqual(
      { key: "a2", name: "Onyx", activity: "idle", source: "lifecycle", limit: shown("out") },
    );
  });

  it("keeps an agent near its limit in its place while it has a run in another project", async () => {
    getLimits.mockResolvedValue(limited("near"));
    const working = { key: "a1", name: "Ember", activity: "working", source: "lifecycle", entity: t1 };
    expect(await getWorkspaceAgents(company, projectP1, { auth, now })).toEqual([
      { key: "a1", name: "Ember", activity: "idle", source: "lifecycle", limit: shown("near"), relatedEntity: t1 },
    ]);
    mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([runElsewhere(new Date(now.getTime() - 3 * H))]);
    expect(await getWorkspaceAgents(company, projectP1, { auth, now })).toEqual([working]);
    // Another agent's run does not count.
    mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([runElsewhere(new Date(now.getTime() - 3 * H), "a2")]);
    expect(await getWorkspaceAgents(company, projectP1, { auth, now })).toMatchObject([{ activity: "idle", limit: shown("near") }]);
  });

  it("keeps an agent that is out of tokens in its place only for a run that started after the reading", async () => {
    getLimits.mockResolvedValue(limited("out"));
    mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([runElsewhere(new Date(now.getTime() - 3 * H))]);
    expect(await getWorkspaceAgents(company, projectP1, { auth, now })).toMatchObject([{ activity: "idle", limit: shown("out") }]);
    // The newest of its runs decides.
    mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([
      runElsewhere(new Date(now.getTime() - 60_000)), runElsewhere(new Date(now.getTime() - 3 * H)),
    ]);
    const [agent] = await getWorkspaceAgents(company, projectP1, { auth, now });
    expect(agent).toEqual({ key: "a1", name: "Ember", activity: "working", source: "lifecycle", entity: t1 });
  });

  it("does not take a run that has ended, or a self-report, for a live run", async () => {
    getLimits.mockResolvedValue(limited("near"));
    mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([
      { ...runElsewhere(new Date(now.getTime() - 60_000)), endedAt: new Date(now.getTime() - 1000) },
    ]);
    getReported.mockResolvedValue(new Map([["a1", { activity: "working", reason: "Still at it", reportedAt: now }]]));
    expect(await getWorkspaceAgents(company, projectP1, { auth, now })).toEqual([
      { key: "a1", name: "Ember", activity: "idle", source: "lifecycle", limit: shown("near"), relatedEntity: t1 },
    ]);
  });

  it("gives the state and the time to a viewer who is not the owner, and nothing else of the reading", async () => {
    getLimits.mockResolvedValue(new Map([
      ["a1", { state: "out", resetsAt, observedAt, usedPercent: 100, credentialKey: "Ember:daemon", account: "acct-1", plan: "max" }],
    ]));
    getReported.mockResolvedValue(new Map([["a1", { activity: "working", reason: "secret", reportedAt: now }]]));
    const [shared] = await getWorkspaceAgents(company, { kind: "all" }, { auth, now });
    expect(shared).toEqual({ key: "a1", name: "Ember", activity: "idle", source: "lifecycle", limit: shown("out"), relatedEntity: t1 });
    expect(shared).not.toHaveProperty("reason");
    expect(JSON.stringify(shared)).not.toMatch(/usedPercent|credentialKey|acct-1|max|observedAt|secret/);
    const [owned] = await getWorkspaceAgents(company, { kind: "all" }, { auth: { ...auth, actorUuid: "o1" }, now });
    expect(owned).toEqual(shared);
  });
});

describe("getActiveProjectUuids", () => {
  const visible = ["p1", "p2", "p3"];
  const inProgress = (projectUuid: string, assigneeType: string, assigneeUuid: string, checkedIn: string[] = []) => ({
    projectUuid, assigneeType, assigneeUuid,
    sessionCheckins: checkedIn.map((agentUuid) => ({ session: { agentUuid } })),
  });
  const active = async (projects = visible) => [...await getActiveProjectUuids(company, projects, now)].sort();

  beforeEach(() => {
    getMemberMap.mockResolvedValue(new Map());
    mockPrisma.agent.findMany.mockResolvedValue([
      { uuid: "a1", ownerUuid: "o1" },
      { uuid: "a2", ownerUuid: "o2" },
    ]);
  });

  it("lists a project where an online agent is the assignee of a task in progress", async () => {
    mockPrisma.task.findMany.mockResolvedValue([inProgress("p2", "agent", "a1")]);
    expect(await active()).toEqual(["p2"]);
  });

  it("reads online agents as the scene does, and only tasks in progress in the given projects", async () => {
    await active();
    expect(mockPrisma.agent.findMany.mock.calls[0][0].where).toEqual({
      companyUuid: company,
      OR: onlineAgents,
    });
    const liveCheckin = {
      checkoutAt: null,
      session: { companyUuid: company, agentUuid: { in: ["a1", "a2"] }, status: "active",
        lastActiveAt: { gt: new Date("2026-12-08T11:00:00Z") } },
    };
    // Assigned, to verify, done, closed and open tasks never reach the list: the status is in_progress alone.
    expect(mockPrisma.task.findMany.mock.calls[0][0].where).toEqual({
      companyUuid: company,
      projectUuid: { in: visible },
      status: "in_progress",
      OR: [{ assigneeType: "agent", assigneeUuid: { in: ["a1", "a2"] } }, { sessionCheckins: { some: liveCheckin } }],
    });
    expect(mockPrisma.idea.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.proposal.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.daemonSessionTurn.findMany).not.toHaveBeenCalled();
  });

  it("resolves an agent instance assignee to its online agent", async () => {
    mockPrisma.agentInstance.findMany.mockResolvedValue([{ uuid: "inst-1", agentUuid: "a2" }]);
    mockPrisma.task.findMany.mockResolvedValue([inProgress("p1", "agent_instance", "inst-1")]);
    expect(await active()).toEqual(["p1"]);
    expect(mockPrisma.agentInstance.findMany.mock.calls[0][0].where).toEqual({ companyUuid: company, agentUuid: { in: ["a1", "a2"] } });
    expect(mockPrisma.task.findMany.mock.calls[0][0].where.OR)
      .toContainEqual({ assigneeType: "agent_instance", assigneeUuid: { in: ["inst-1"] } });
  });

  it("counts a person's task only when an online agent is checked in to it", async () => {
    mockPrisma.task.findMany.mockResolvedValue([
      inProgress("p1", "user", "person", ["a1"]),
      inProgress("p2", "user", "person"),
      // A person whose UUID happens to equal an online agent's is still a person.
      inProgress("p3", "user", "a2"),
    ]);
    expect(await active()).toEqual(["p1"]);
  });

  it("does not count an agent that is offline, or an instance of one", async () => {
    mockPrisma.task.findMany.mockResolvedValue([
      inProgress("p1", "agent", "offline"),
      inProgress("p2", "agent_instance", "offline-instance"),
    ]);
    expect(await active()).toEqual([]);
  });

  it("lists nothing, and reads no tasks, when no agent is online or no project is visible", async () => {
    expect(await active([])).toEqual([]);
    expect(mockPrisma.agent.findMany).not.toHaveBeenCalled();
    mockPrisma.agent.findMany.mockResolvedValue([]);
    expect(await active()).toEqual([]);
    expect(mockPrisma.task.findMany).not.toHaveBeenCalled();
    expect(getMemberMap).not.toHaveBeenCalled();
  });

  it("lists nothing when agents are online but none has a task in progress", async () => {
    expect(await active()).toEqual([]);
    expect(getMemberMap).toHaveBeenCalledWith(company, []);
  });

  it("counts only members' agents in a private project, as its scene does", async () => {
    mockPrisma.agent.findMany.mockResolvedValue([
      { uuid: "member-agent", ownerUuid: "member" },
      { uuid: "outsider-agent", ownerUuid: "outsider" },
      { uuid: "ownerless-agent", ownerUuid: null },
    ]);
    mockPrisma.task.findMany.mockResolvedValue([
      inProgress("priv-member", "agent", "member-agent"),
      inProgress("priv-outsider", "agent", "outsider-agent"),
      inProgress("priv-ownerless", "agent", "ownerless-agent"),
      inProgress("priv-both", "agent", "outsider-agent", ["member-agent"]),
      inProgress("priv-nobody-allowed", "agent", "member-agent"),
      inProgress("public", "agent", "outsider-agent"),
    ]);
    getMemberMap.mockResolvedValue(new Map([
      ["priv-member", ["member"]],
      ["priv-outsider", ["member"]],
      ["priv-ownerless", ["member", ""]],
      ["priv-both", ["member"]],
      ["priv-nobody-allowed", []],
    ]));
    const projects = ["priv-member", "priv-outsider", "priv-ownerless", "priv-both", "priv-nobody-allowed", "public"];
    expect(await active(projects)).toEqual(["priv-both", "priv-member", "public"]);
    // One batch, for the projects that have a worker.
    expect(getMemberMap).toHaveBeenCalledTimes(1);
    expect(getMemberMap).toHaveBeenCalledWith(company, projects);
  });

  it("runs the same number of queries for one project as for hundreds, private ones included", async () => {
    const queries = () => Object.values(mockPrisma).reduce((n, model) => n + model.findMany.mock.calls.length, 0)
      + getMemberMap.mock.calls.length;
    mockPrisma.task.findMany.mockResolvedValue([inProgress("p0", "agent", "a1")]);
    expect(await active(["p0"])).toEqual(["p0"]);
    const forOne = queries();
    expect(forOne).toBe(4);

    vi.clearAllMocks();
    const many = Array.from({ length: 300 }, (_, i) => `p${i}`);
    mockPrisma.task.findMany.mockResolvedValue(many.map((p) => inProgress(p, "agent", "a1")));
    getMemberMap.mockResolvedValue(new Map(many.filter((_, i) => i % 2).map((p) => [p, ["o1"]])));
    expect(await active(many)).toHaveLength(300);
    expect(queries()).toBe(forOne);
  });
});

describe("listWorkspaceScopeOptions", () => {
  const auth = { type: "user" as const, companyUuid: company, actorUuid: "viewer" };
  const visible = {
    groups: [{ uuid: "g1", name: "Group", projects: [{ uuid: "p1", name: "One" }, { uuid: "p2", name: "Two" }] }],
    ungrouped: [{ uuid: "p3", name: "Three" }],
  };

  beforeEach(() => {
    listProjects.mockResolvedValue(visible);
    getMemberMap.mockResolvedValue(new Map());
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: "a1", ownerUuid: "o1" }]);
  });

  it("returns every visible project, marked by whether an online agent has a task in progress there", async () => {
    mockPrisma.task.findMany.mockResolvedValue([
      { projectUuid: "p2", assigneeType: "agent", assigneeUuid: "a1", sessionCheckins: [] },
      { projectUuid: "p3", assigneeType: "agent", assigneeUuid: "a1", sessionCheckins: [] },
    ]);
    await expect(listWorkspaceScopeOptions(auth, now)).resolves.toEqual({
      groups: [{ uuid: "g1", name: "Group", projects: [
        { uuid: "p1", name: "One", active: false },
        { uuid: "p2", name: "Two", active: true },
      ] }],
      ungrouped: [{ uuid: "p3", name: "Three", active: true }],
    });
    expect(listProjects).toHaveBeenCalledWith(auth);
    // Only the projects the viewer can see are checked, so no other project can be marked or returned.
    expect(mockPrisma.task.findMany.mock.calls[0][0].where.projectUuid).toEqual({ in: ["p1", "p2", "p3"] });
  });

  it("marks nothing active when nobody is working anywhere", async () => {
    const options = await listWorkspaceScopeOptions(auth, now);
    expect([...options.groups.flatMap((g) => g.projects), ...options.ungrouped].map((p) => p.active))
      .toEqual([false, false, false]);
  });
});
