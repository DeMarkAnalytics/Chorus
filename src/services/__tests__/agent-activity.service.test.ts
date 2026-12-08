import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  agentInstance: { findMany: vi.fn() },
  task: { findMany: vi.fn() },
  idea: { findMany: vi.fn() },
  proposal: { findMany: vi.fn() },
  daemonSessionTurn: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const getReported = vi.hoisted(() => vi.fn());
vi.mock("@/services/session.service", () => ({ getReportedActivitiesForAgents: getReported }));

import { getAgentActivities } from "@/services/agent-activity.service";

const now = new Date("2026-12-08T12:00:00Z");
const company = "company-1";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.agentInstance.findMany.mockResolvedValue([]);
  mockPrisma.task.findMany.mockResolvedValue([]);
  mockPrisma.idea.findMany.mockResolvedValue([]);
  mockPrisma.proposal.findMany.mockResolvedValue([]);
  mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([]);
  getReported.mockResolvedValue(new Map());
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
      { uuid: "t1", title: "T1", status: "in_progress", assigneeType: "agent", assigneeUuid: "a1" },
      { uuid: "t2", title: "T2", status: "to_verify", assigneeType: "agent", assigneeUuid: "a2" },
    ]);
    const r = await getAgentActivities(company, ["a1", "a2"], { now });
    expect(r.get("a1")).toMatchObject({ activity: "working", entity: { uuid: "t1" } });
    expect(r.get("a2")).toMatchObject({
      activity: "waiting",
      wait: { on: "human", kind: "review" },
      entity: { uuid: "t2" },
    });
  });

  it("counts a claimed but unstarted task as working, preferring in_progress", async () => {
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "t-claimed", title: "C", status: "assigned", assigneeType: "agent", assigneeUuid: "a1" },
      { uuid: "t-only", title: "O", status: "assigned", assigneeType: "agent", assigneeUuid: "a2" },
      { uuid: "t-active", title: "A", status: "in_progress", assigneeType: "agent", assigneeUuid: "a1" },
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
      trigger: "research_requested",
    });
  });

  it("resolves agent_instance assignees to their agent", async () => {
    mockPrisma.agentInstance.findMany.mockResolvedValue([{ uuid: "inst-1", agentUuid: "a1" }]);
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "t1", title: "T1", status: "in_progress", assigneeType: "agent_instance", assigneeUuid: "inst-1" },
    ]);
    const r = await getAgentActivities(company, ["a1"], { now, projectUuid: "p1" });
    expect(r.get("a1")?.activity).toBe("working");
    const where = mockPrisma.task.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ companyUuid: company, projectUuid: "p1" });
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
      session: { agentUuid, directIdeaUuid: ideaUuid },
    });
    mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([turn("a1", "i1"), turn("a2", "i-other-project")]);
    mockPrisma.idea.findMany.mockImplementation(async ({ where }) =>
      where.uuid ? [{ uuid: "i1", title: "Idea" }] : [],
    );
    const r = await getAgentActivities(company, ["a1", "a2"], { now, projectUuid: "p1" });
    expect(r.get("a1")).toMatchObject({ activity: "researching", entity: { uuid: "i1" } });
    expect(r.get("a2")?.activity).toBe("idle");
  });

  it("lets a fresh report override the lifecycle", async () => {
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "t1", title: "T1", status: "in_progress", assigneeType: "agent", assigneeUuid: "a1" },
    ]);
    getReported.mockResolvedValue(
      new Map([["a1", { activity: "waiting", waitingOn: "machine", reason: "ci", reportedAt: now }]]),
    );
    const r = await getAgentActivities(company, ["a1"], { now });
    expect(r.get("a1")).toMatchObject({ activity: "waiting", source: "reported", wait: { on: "machine" } });
    expect(getReported).toHaveBeenCalledWith(company, ["a1"], now);
  });
});
