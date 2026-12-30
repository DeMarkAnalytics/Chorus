import { CLEAR_TASK_BLOCK } from "../task-block-fields";
import { vi, describe, it, expect, beforeEach } from "vitest";
import {
  makeTask,
  makeAcceptanceCriterion,
  authContexts,
  resetFixtureCounter,
} from "@/__test-utils__/fixtures";

// ===== Module mocks (hoisted) =====

const mockPrisma = vi.hoisted(() => {
  const txProxy = new Proxy(
    {},
    {
      get(_target, prop) {
        // Return the same mock objects as the top-level prisma mock
        // so that transaction callbacks use the same mocked methods
        return (mockPrisma as Record<string, unknown>)[prop as string];
      },
    },
  );

  return {
    task: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
    },
    questionRound: { findMany: vi.fn() },
    approvalRequest: { findMany: vi.fn() },
    comment: {
      count: vi.fn(),
    },
    acceptanceCriterion: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    taskDependency: {
      findMany: vi.fn(async (): Promise<unknown[]> => []),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    sessionTaskCheckin: {
      findMany: vi.fn(),
    },
    // AgentInstance lookups back the optional instance-override pin on claimTask
    // (add-agent-instance-addressing). findFirst is company-scoped: a foreign /
    // missing instance resolves to null and the claim is rejected.
    agentInstance: {
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
    },
    user: { findFirst: vi.fn() },
    agent: { findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    $queryRaw: vi.fn().mockResolvedValue([]),
    $executeRaw: vi.fn(),
    activity: { create: vi.fn(), createMany: vi.fn(), findMany: vi.fn() },
    // findMany reads the sets of a proposal: these proposals have none.
    proposal: { findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    idea: { findMany: vi.fn(), findFirst: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txProxy)),
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockEventBus = vi.hoisted(() => ({
  emitChange: vi.fn(), emitDependencyChanged: vi.fn(),
}));
vi.mock("@/lib/event-bus", () => ({ eventBus: mockEventBus }));

const mockUuidResolver = vi.hoisted(() => ({
  formatAssigneeComplete: vi.fn().mockResolvedValue(null),
  formatCreatedBy: vi.fn().mockResolvedValue({ type: "user", uuid: "u1", name: "Test User" }),
  batchGetActorNames: vi.fn().mockResolvedValue(new Map()),
  batchResolveActorIdentities: vi.fn().mockResolvedValue(new Map()),
  batchFormatCreatedBy: vi.fn().mockResolvedValue(new Map()),
  batchResolveAssignmentActors: vi.fn().mockImplementation(
    async (_companyUuid: string, assignments: Array<{ assignedByUuid: string | null }>) =>
      assignments.map(() => null),
  ),
}));
vi.mock("@/lib/uuid-resolver", () => mockUuidResolver);

const mockCommentService = vi.hoisted(() => ({
  batchCommentCounts: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/services/comment.service", () => mockCommentService);

const mockMentionService = vi.hoisted(() => ({
  parseMentions: vi.fn().mockReturnValue([]),
  createMentions: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/services/mention.service", () => mockMentionService);

const mockActivityService = vi.hoisted(() => ({
  createActivity: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/services/activity.service", () => mockActivityService);

// Assignee project-access check (add-private-project-access). Default: allowed;
// the access matrix itself is covered in task-assignment-access.test.ts.
const mockProjectAccess = vi.hoisted(() => ({
  canActorAccessProject: vi.fn().mockResolvedValue(true),
  computeProjectAccess: vi.fn().mockResolvedValue({ level: "viewer" }),
}));
vi.mock("@/services/project-access.service", () => mockProjectAccess);

// ===== Import under test (after mocks) =====

import {
  listTasks,
  getTask,
  createTask,
  createTaskBatch,
  claimTask,
  releaseTask,
  deleteTask,
  updateTask,
  markAcceptanceCriteria,
  reportCriteriaSelfCheck,
  assertRequiredCriteriaPassed,
  listAcceptanceCriteriaStatus,
  createAcceptanceCriteria,
  assertReplacementCriteria,
  AssigneeAccessError,
  assertValidTaskIdeaLink,
  getUnblockedTasks,
} from "@/services/task.service";
import { AlreadyClaimedError, NotClaimedError } from "@/lib/errors";

// ===== Helpers =====

const COMPANY_UUID = authContexts.user.companyUuid;
const viewer = authContexts.user;
const PROJECT_UUID = "00000000-0000-0000-0000-000000000010";
const TASK_UUID = "00000000-0000-0000-0000-000000000099";

function rawTask(overrides: Record<string, unknown> = {}) {
  return makeTask({
    uuid: TASK_UUID,
    companyUuid: COMPANY_UUID,
    projectUuid: PROJECT_UUID,
    ...overrides,
  });
}

function rawTaskWithRelations(overrides: Record<string, unknown> = {}) {
  return {
    ...rawTask(overrides),
    project: { uuid: PROJECT_UUID, name: "Test Project" },
    dependsOn: [],
    dependedBy: [],
    acceptanceCriteriaItems: [],
  };
}

// ===== Tests =====

beforeEach(() => {
  vi.clearAllMocks();
  resetFixtureCounter();
  // Criteria writes read the status from the row they lock.
  mockPrisma.$queryRaw.mockResolvedValue([{ status: rawTask().status }]);
});

// ---------- listTasks ----------

describe("listTasks", () => {
  it("returns paginated tasks with total count", async () => {
    const task1 = rawTask({ uuid: "t1" });
    const task2 = rawTask({ uuid: "t2" });
    mockPrisma.task.findMany.mockResolvedValue([task1, task2]);
    mockPrisma.task.count.mockResolvedValue(5);
    mockCommentService.batchCommentCounts.mockResolvedValue({});
    mockUuidResolver.batchGetActorNames.mockResolvedValue(new Map());
    mockUuidResolver.batchFormatCreatedBy.mockResolvedValue(
      new Map([
        [task1.createdByUuid, { type: "user", uuid: task1.createdByUuid, name: "User" }],
        [task2.createdByUuid, { type: "user", uuid: task2.createdByUuid, name: "User" }],
      ]),
    );

    const result = await listTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      skip: 0,
      take: 10,
    });

    expect(result.total).toBe(5);
    expect(result.tasks).toHaveLength(2);
    expect(mockPrisma.task.findMany).toHaveBeenCalledOnce();
    expect(mockPrisma.task.count).toHaveBeenCalledOnce();
  });

  it("passes status filter to prisma where clause", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.task.count.mockResolvedValue(0);

    await listTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      skip: 0,
      take: 10,
      status: "in_progress",
    });

    const whereArg = mockPrisma.task.findMany.mock.calls[0][0].where;
    expect(whereArg.status).toBe("in_progress");
  });

  it("passes priority filter to prisma where clause", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.task.count.mockResolvedValue(0);

    await listTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      skip: 0,
      take: 10,
      priority: "high",
    });

    const whereArg = mockPrisma.task.findMany.mock.calls[0][0].where;
    expect(whereArg.priority).toBe("high");
  });

  it("does not include status/priority in where when not provided", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.task.count.mockResolvedValue(0);

    await listTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      skip: 0,
      take: 10,
    });

    const whereArg = mockPrisma.task.findMany.mock.calls[0][0].where;
    expect(whereArg).not.toHaveProperty("status");
    expect(whereArg).not.toHaveProperty("priority");
  });

  it("uses batch comment counts for all returned tasks", async () => {
    const task1 = rawTask({ uuid: "t1" });
    mockPrisma.task.findMany.mockResolvedValue([task1]);
    mockPrisma.task.count.mockResolvedValue(1);
    mockCommentService.batchCommentCounts.mockResolvedValue({ t1: 3 });
    mockUuidResolver.batchGetActorNames.mockResolvedValue(new Map());
    mockUuidResolver.batchFormatCreatedBy.mockResolvedValue(new Map());

    const result = await listTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      skip: 0,
      take: 10,
    });

    expect(mockCommentService.batchCommentCounts).toHaveBeenCalledWith(
      COMPANY_UUID,
      "task",
      ["t1"],
    );
    expect(result.tasks[0].commentCount).toBe(3);
  });

  it("passes proposalUuids filter to prisma where clause", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.task.count.mockResolvedValue(0);

    await listTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      skip: 0,
      take: 10,
      proposalUuids: ["proposal-1", "proposal-2"],
    });

    const whereArg = mockPrisma.task.findMany.mock.calls[0][0].where;
    expect(whereArg.proposalUuid).toEqual({ in: ["proposal-1", "proposal-2"] });
  });

  it("does not include proposalUuid filter when proposalUuids is undefined", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.task.count.mockResolvedValue(0);

    await listTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      skip: 0,
      take: 10,
    });

    const whereArg = mockPrisma.task.findMany.mock.calls[0][0].where;
    expect(whereArg).not.toHaveProperty("proposalUuid");
  });

  it("does not include proposalUuid filter when proposalUuids is empty array", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.task.count.mockResolvedValue(0);

    await listTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      skip: 0,
      take: 10,
      proposalUuids: [],
    });

    const whereArg = mockPrisma.task.findMany.mock.calls[0][0].where;
    expect(whereArg).not.toHaveProperty("proposalUuid");
  });
});

// ---------- getTask ----------

describe("getTask", () => {
  it("returns formatted task with deps and criteria when found", async () => {
    const task = rawTaskWithRelations();
    mockPrisma.task.findFirst.mockResolvedValue(task);
    mockPrisma.comment.count.mockResolvedValue(2);

    const result = await getTask(COMPANY_UUID, TASK_UUID, viewer);

    expect(result).not.toBeNull();
    expect(result!.uuid).toBe(TASK_UUID);
    expect(result!.commentCount).toBe(2);
    expect(result!.dependsOn).toEqual([]);
    expect(result!.dependedBy).toEqual([]);
    expect(result!.acceptanceCriteriaItems).toEqual([]);
  });

  it("returns null when task not found", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(null);

    const result = await getTask(COMPANY_UUID, "nonexistent", viewer);
    expect(result).toBeNull();
  });

  it("scopes query by companyUuid", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(null);

    await getTask(COMPANY_UUID, TASK_UUID, viewer);

    expect(mockPrisma.task.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uuid: TASK_UUID, companyUuid: COMPANY_UUID },
      }),
    );
  });

  it("formats dependency info from nested relations", async () => {
    const task = rawTaskWithRelations({
      dependsOn: [
        { dependsOn: { uuid: "dep1", title: "Dep Task", status: "done", projectUuid: PROJECT_UUID } },
      ],
      dependedBy: [
        { task: { uuid: "rev1", title: "Reverse Dep", status: "open", projectUuid: PROJECT_UUID } },
      ],
    });
    // Remove the overrides from the top-level so they only appear in the relation fields
    delete (task as Record<string, unknown>)["dependsOn"];
    delete (task as Record<string, unknown>)["dependedBy"];
    const taskWithDeps = {
      ...rawTask(),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
      dependsOn: [
        { dependsOn: { uuid: "dep1", title: "Dep Task", status: "done", projectUuid: PROJECT_UUID } },
      ],
      dependedBy: [
        { task: { uuid: "rev1", title: "Reverse Dep", status: "open", projectUuid: PROJECT_UUID } },
      ],
      acceptanceCriteriaItems: [],
    };
    mockPrisma.task.findFirst.mockResolvedValue(taskWithDeps);
    mockPrisma.comment.count.mockResolvedValue(0);

    const result = await getTask(COMPANY_UUID, TASK_UUID, viewer);

    expect(result!.dependsOn).toEqual([
      { uuid: "dep1", title: "Dep Task", status: "done" },
    ]);
    expect(result!.dependedBy).toEqual([
      { uuid: "rev1", title: "Reverse Dep", status: "open" },
    ]);
  });

  it("formats acceptance criteria items", async () => {
    const criterion = makeAcceptanceCriterion({
      taskUuid: TASK_UUID,
      status: "passed",
      markedAt: new Date("2026-02-01"),
      devMarkedAt: null,
    });
    const task = {
      ...rawTask(),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
      dependsOn: [],
      dependedBy: [],
      acceptanceCriteriaItems: [criterion],
    };
    mockPrisma.task.findFirst.mockResolvedValue(task);
    mockPrisma.comment.count.mockResolvedValue(0);

    const result = await getTask(COMPANY_UUID, TASK_UUID, viewer);

    expect(result!.acceptanceCriteriaItems).toHaveLength(1);
    expect(result!.acceptanceCriteriaItems[0].status).toBe("passed");
    expect(result!.acceptanceCriteriaItems[0].markedAt).toBe("2026-02-01T00:00:00.000Z");
    expect(result!.acceptanceCriteriaItems[0].devMarkedAt).toBeNull();
  });
});

// ---------- createTask ----------

describe("createTask", () => {
  it("creates a task with correct defaults", async () => {
    const created = rawTask({ status: "open", priority: "medium" });
    mockPrisma.task.create.mockResolvedValue(created);

    const result = await createTask({
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      title: "New Task",
      createdByUuid: authContexts.user.actorUuid,
    });

    expect(result.uuid).toBe(TASK_UUID);
    expect(result.status).toBe("open");

    const createData = mockPrisma.task.create.mock.calls[0][0].data;
    expect(createData.status).toBe("open");
    expect(createData.priority).toBe("medium");
    expect(createData.companyUuid).toBe(COMPANY_UUID);
    expect(createData.projectUuid).toBe(PROJECT_UUID);
    expect(createData.title).toBe("New Task");
  });

  it("uses provided priority instead of default", async () => {
    mockPrisma.task.create.mockResolvedValue(rawTask({ priority: "high" }));

    await createTask({
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      title: "High Priority",
      priority: "high",
      createdByUuid: authContexts.user.actorUuid,
    });

    const createData = mockPrisma.task.create.mock.calls[0][0].data;
    expect(createData.priority).toBe("high");
  });

  it("emits a change event after creation", async () => {
    mockPrisma.task.create.mockResolvedValue(rawTask());

    await createTask({
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      title: "Task",
      createdByUuid: authContexts.user.actorUuid,
    });

    expect(mockEventBus.emitChange).toHaveBeenCalledWith(
      expect.objectContaining({
        companyUuid: COMPANY_UUID,
        projectUuid: PROJECT_UUID,
        entityType: "task",
        action: "created",
      }),
    );
  });

  it("passes optional fields (description, storyPoints, acceptanceCriteria, proposalUuid)", async () => {
    mockPrisma.$queryRaw.mockResolvedValueOnce([{ status: "approved" }]);
    mockPrisma.task.create.mockResolvedValue(rawTask());

    await createTask({
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      title: "Task",
      description: "Some desc",
      storyPoints: 5,
      acceptanceCriteria: "- [ ] criterion",
      proposalUuid: "prop-uuid",
      createdByUuid: authContexts.user.actorUuid,
    });

    const createData = mockPrisma.task.create.mock.calls[0][0].data;
    expect(createData.description).toBe("Some desc");
    expect(createData.storyPoints).toBe(5);
    expect(createData.acceptanceCriteria).toBe("- [ ] criterion");
    expect(createData.proposalUuid).toBe("prop-uuid");
  });
});

// ---------- claimTask ----------

describe("claimTask", () => {
  beforeEach(() => {
    // The claim reads the task from the row it locks.
    mockPrisma.$queryRaw.mockResolvedValue([
      { companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, status: "open", assigneeType: null, assigneeUuid: null },
    ]);
    mockProjectAccess.canActorAccessProject.mockResolvedValue(true);
  });

  it("checks the assignee (not the caller) has editor access to the task's project", async () => {
    mockPrisma.task.update.mockResolvedValue({
      ...rawTask({ status: "assigned", assigneeType: "agent", assigneeUuid: "a1" }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    });

    await claimTask({
      taskUuid: TASK_UUID,
      companyUuid: COMPANY_UUID,
      assigneeType: "agent",
      assigneeUuid: "a1",
      assignedByType: "user",
      assignedByUuid: "user-123",
    });

    // One transaction: the agent, then the task row are locked in the company, and every read after it uses the same client.
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    const [[agentSql, ...agentValues], [sql, ...values]] = mockPrisma.$queryRaw.mock.calls;
    expect(agentSql.join("?")).toMatch(/FROM "Agent" WHERE "uuid" = \? AND "companyUuid" = \? FOR KEY SHARE/);
    expect(agentValues).toEqual(["a1", COMPANY_UUID]);
    expect(sql.join("?")).toMatch(/FROM "Task"\s+WHERE "uuid" = \? AND "companyUuid" = \? FOR UPDATE/);
    expect(values).toEqual([TASK_UUID, COMPANY_UUID]);
    expect(mockPrisma.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(mockPrisma.task.update.mock.invocationCallOrder[0]);
    expect(mockProjectAccess.canActorAccessProject).toHaveBeenCalledWith(
      COMPANY_UUID,
      { type: "agent", uuid: "a1" },
      PROJECT_UUID,
      "editor",
      expect.anything(),
    );
    const client = mockProjectAccess.canActorAccessProject.mock.calls[0][4] as typeof mockPrisma;
    expect(client.task).toBe(mockPrisma.task);
  });

  it("rejects with AssigneeAccessError when the assignee lacks project access", async () => {
    mockProjectAccess.canActorAccessProject.mockResolvedValue(false);

    const err = await claimTask({
      taskUuid: TASK_UUID,
      companyUuid: COMPANY_UUID,
      assigneeType: "user",
      assigneeUuid: "outsider",
    }).catch((e) => e);

    expect(err).toBeInstanceOf(AssigneeAccessError);
    expect(err.message).toBe("Assignee does not have access to this project");
    expect(err.status).toBe(403);
    expect(err.code).toBe("FORBIDDEN");
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  it("refuses an agent that no longer exists before it looks at the task", async () => {
    mockPrisma.$queryRaw.mockResolvedValue([]);

    await expect(claimTask({ taskUuid: TASK_UUID, companyUuid: COMPANY_UUID, assigneeType: "agent", assigneeUuid: "gone" }))
      .rejects.toMatchObject({ code: "NOT_FOUND", status: 404, message: "Agent not found" });
    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  it("throws AlreadyClaimedError when the task is not in the company", async () => {
    mockPrisma.$queryRaw.mockResolvedValueOnce([{ uuid: "a1" }]).mockResolvedValue([]);

    await expect(
      claimTask({
        taskUuid: TASK_UUID,
        companyUuid: COMPANY_UUID,
        assigneeType: "agent",
        assigneeUuid: "a1",
      }),
    ).rejects.toThrow(AlreadyClaimedError);
    expect(mockProjectAccess.canActorAccessProject).not.toHaveBeenCalled();
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  it("claims an open task (sets status to assigned)", async () => {
    const claimed = {
      ...rawTask({ status: "assigned", assigneeType: "agent", assigneeUuid: "a1" }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.update.mockResolvedValue(claimed);

    const result = await claimTask({
      taskUuid: TASK_UUID,
      companyUuid: COMPANY_UUID,
      assigneeType: "agent",
      assigneeUuid: "a1",
    });

    expect(result.status).toBe("assigned");
    const update = mockPrisma.task.update.mock.calls[0][0];
    expect(update).toEqual(
      expect.objectContaining({
        where: { uuid: TASK_UUID, status: { in: ["open", "assigned"] } },
        data: expect.objectContaining({
          status: "assigned",
          assigneeType: "agent",
          assigneeUuid: "a1",
        }),
      }),
    );
    expect(update.data).not.toHaveProperty("assignedByType");
    expect(update.data).not.toHaveProperty("assignedByUuid");
  });

  it("preserves an orchestrator when the assigned worker claims without provenance", async () => {
    const claimed = {
      ...rawTask({
        status: "assigned",
        assigneeType: "agent",
        assigneeUuid: "worker-agent",
        assignedByType: "agent",
        assignedByUuid: "orchestrator-agent",
      }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.update.mockResolvedValue(claimed);

    await claimTask({
      taskUuid: TASK_UUID,
      companyUuid: COMPANY_UUID,
      assigneeType: "agent",
      assigneeUuid: "worker-agent",
    });

    const updateData = mockPrisma.task.update.mock.calls[0][0].data;
    expect(updateData).not.toHaveProperty("assignedByType");
    expect(updateData).not.toHaveProperty("assignedByUuid");
  });

  it("reassigns an already-assigned task to a different agent", async () => {
    const reassigned = {
      ...rawTask({ status: "assigned", assigneeType: "agent", assigneeUuid: "a2" }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.update.mockResolvedValue(reassigned);

    const result = await claimTask({
      taskUuid: TASK_UUID,
      companyUuid: COMPANY_UUID,
      assigneeType: "agent",
      assigneeUuid: "a2",
      assignedByType: "user",
      assignedByUuid: "user-123",
    });

    expect(result.status).toBe("assigned");
    expect(mockPrisma.task.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uuid: TASK_UUID, status: { in: ["open", "assigned"] } },
        data: expect.objectContaining({
          assigneeType: "agent",
          assigneeUuid: "a2",
          assignedByType: "user",
          assignedByUuid: "user-123",
        }),
      }),
    );
  });

  it("throws AlreadyClaimedError when task is not open or assigned (Prisma P2025)", async () => {
    mockPrisma.task.update.mockRejectedValue({ code: "P2025" });

    await expect(
      claimTask({
        taskUuid: TASK_UUID,
        companyUuid: COMPANY_UUID,
        assigneeType: "agent",
        assigneeUuid: "a1",
      }),
    ).rejects.toThrow(AlreadyClaimedError);
  });

  it("re-throws non-P2025 errors", async () => {
    const dbError = new Error("DB connection lost");
    mockPrisma.task.update.mockRejectedValue(dbError);

    await expect(
      claimTask({
        taskUuid: TASK_UUID,
        companyUuid: COMPANY_UUID,
        assigneeType: "agent",
        assigneeUuid: "a1",
      }),
    ).rejects.toThrow("DB connection lost");
  });

  it("emits change event on successful claim", async () => {
    const claimed = {
      ...rawTask({ status: "assigned" }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.update.mockResolvedValue(claimed);

    await claimTask({
      taskUuid: TASK_UUID,
      companyUuid: COMPANY_UUID,
      assigneeType: "agent",
      assigneeUuid: "a1",
    });

    expect(mockEventBus.emitChange).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "task",
        action: "updated",
      }),
    );
  });

  it("passes assignedByUuid when provided", async () => {
    const claimed = {
      ...rawTask({ status: "assigned" }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.update.mockResolvedValue(claimed);

    await claimTask({
      taskUuid: TASK_UUID,
      companyUuid: COMPANY_UUID,
      assigneeType: "agent",
      assigneeUuid: "a1",
      assignedByType: "user",
      assignedByUuid: "user-123",
    });

    const updateData = mockPrisma.task.update.mock.calls[0][0].data;
    expect(updateData.assignedByType).toBe("user");
    expect(updateData.assignedByUuid).toBe("user-123");
  });

  it("rejects a provenance UUID without its actor type", async () => {
    await expect(
      claimTask({
        taskUuid: TASK_UUID,
        companyUuid: COMPANY_UUID,
        assigneeType: "agent",
        assigneeUuid: "a1",
        assignedByUuid: "legacy-writer",
      }),
    ).rejects.toThrow("Assignment provenance type and UUID must be provided together");
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  it.each([undefined, "", "   "])(
    "stores a null cwd source when runtime cwd exists but source is %j",
    async (cwdSource) => {
      const claimed = {
        ...rawTask({ status: "assigned", assigneeUuid: "a1" }),
        project: { uuid: PROJECT_UUID, name: "Test Project" },
      };
      mockPrisma.task.update.mockResolvedValue(claimed);

      await claimTask({
        taskUuid: TASK_UUID,
        companyUuid: COMPANY_UUID,
        assigneeType: "agent",
        assigneeUuid: "a1",
        runtimeCwd: "/workspace/project",
        cwdSource,
      });

      expect(mockPrisma.task.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ cwdSource: null }),
        }),
      );
    },
  );

  // add-agent-instance-addressing: an optional instance override persists the
  // pin as the TASK ROW's own agent_instance assignment (assigneeType=
  // "agent_instance", assigneeUuid=<instance uuid>), overriding the passed-in
  // agent assignee. The instance is validated company-scoped before the write.
  const INSTANCE_UUID = "00000000-0000-0000-0000-0000000000aa";

  it("persists an instance override as the task row's own agent_instance assignment", async () => {
    mockPrisma.agentInstance.findFirst.mockResolvedValue({ uuid: INSTANCE_UUID, agentUuid: "a1" });
    const claimed = {
      ...rawTask({
        status: "assigned",
        assigneeType: "agent_instance",
        assigneeUuid: INSTANCE_UUID,
      }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.update.mockResolvedValue(claimed);

    const result = await claimTask({
      taskUuid: TASK_UUID,
      companyUuid: COMPANY_UUID,
      assigneeType: "agent",
      assigneeUuid: "a1",
      instanceUuid: INSTANCE_UUID,
    });

    // The instance is validated against the company before persisting.
    expect(mockPrisma.agentInstance.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uuid: INSTANCE_UUID, companyUuid: COMPANY_UUID, agentUuid: "a1" },
      }),
    );
    const updateData = mockPrisma.task.update.mock.calls[0][0].data;
    // The polymorphic assignee is promoted to the instance — NOT the plain agent.
    expect(updateData.assigneeType).toBe("agent_instance");
    expect(updateData.assigneeUuid).toBe(INSTANCE_UUID);
    expect(result.assignee?.type).toBeUndefined();
    // No targetHost/targetCwd are ever written (the columns are gone from the service).
    expect(updateData).not.toHaveProperty("targetHost");
    expect(updateData).not.toHaveProperty("targetCwd");
  });

  it("rejects an instance override for a foreign / missing company instance", async () => {
    // Company-scoped findFirst returns null for an instance of another company.
    mockPrisma.agentInstance.findFirst.mockResolvedValue(null);

    await expect(
      claimTask({
        taskUuid: TASK_UUID,
        companyUuid: COMPANY_UUID,
        assigneeType: "agent",
        assigneeUuid: "a1",
        instanceUuid: "instance-of-another-company",
      }),
    ).rejects.toThrow("Agent instance not found");

    // The task row is never touched when the instance validation fails.
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  // No override → the task stays a plain agent assignment (default). Inheritance
  // from the root idea is resolved later by the wake path (T6), not here.
  it("persists a plain agent assignment when no instance override is given", async () => {
    const claimed = {
      ...rawTask({ status: "assigned", assigneeType: "agent", assigneeUuid: "a2" }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.update.mockResolvedValue(claimed);

    await claimTask({
      taskUuid: TASK_UUID,
      companyUuid: COMPANY_UUID,
      assigneeType: "agent",
      assigneeUuid: "a2",
      // no instanceUuid
    });

    // No instance lookup happens on the un-pinned path.
    expect(mockPrisma.agentInstance.findFirst).not.toHaveBeenCalled();
    const updateData = mockPrisma.task.update.mock.calls[0][0].data;
    expect(updateData.assigneeType).toBe("agent");
    expect(updateData.assigneeUuid).toBe("a2");
    expect(updateData).not.toHaveProperty("targetHost");
    expect(updateData).not.toHaveProperty("targetCwd");
  });
});

// ---------- releaseTask ----------

describe("releaseTask", () => {
  const HELD = { uuid: TASK_UUID, assigneeType: "agent", assigneeUuid: "a1" };
  beforeEach(() => {
    mockPrisma.questionRound.findMany.mockResolvedValue([]);
    mockPrisma.approvalRequest.findMany.mockResolvedValue([]);
    mockPrisma.$queryRaw.mockResolvedValue([{ companyUuid: COMPANY_UUID, status: "assigned", assigneeType: "agent", assigneeUuid: "a1" }]);
  });

  it("releases an assigned task (reverts to open, clears assignee)", async () => {
    const released = {
      ...rawTask({ status: "open", assigneeType: null, assigneeUuid: null }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.update.mockResolvedValue(released);

    const result = await releaseTask(HELD);

    expect(result.status).toBe("open");
    expect(mockPrisma.task.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uuid: TASK_UUID, status: "assigned" },
        data: expect.objectContaining({
          status: "open",
          assigneeType: null,
          assigneeUuid: null,
          assignedAt: null,
          assignedByType: null,
          assignedByUuid: null,
        }),
      }),
    );
    // The release no longer writes targetHost/targetCwd — clearing the assignee
    // (assigneeType/assigneeUuid → null) is the sole un-pin (the columns are gone
    // from the service; add-agent-instance-addressing).
    const releaseData = mockPrisma.task.update.mock.calls[0][0].data;
    expect(releaseData).not.toHaveProperty("targetHost");
    expect(releaseData).not.toHaveProperty("targetCwd");
  });

  it.each([
    { what: "gone", rows: [] },
    { what: "not assigned", rows: [{ companyUuid: COMPANY_UUID, status: "in_progress", assigneeType: "agent", assigneeUuid: "a1" }] },
  ])("throws NotClaimedError when the task is $what", async ({ rows }) => {
    mockPrisma.$queryRaw.mockResolvedValue(rows);

    await expect(releaseTask(HELD)).rejects.toThrow(NotClaimedError);
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  it("throws NotClaimedError when the update finds no assigned task (Prisma P2025)", async () => {
    mockPrisma.task.update.mockRejectedValue({ code: "P2025" });

    await expect(releaseTask(HELD)).rejects.toThrow(NotClaimedError);
  });

  it("re-throws non-P2025 errors", async () => {
    const dbError = new Error("Timeout");
    mockPrisma.task.update.mockRejectedValue(dbError);

    await expect(releaseTask(HELD)).rejects.toThrow("Timeout");
  });

  it("emits change event on successful release", async () => {
    const released = {
      ...rawTask({ status: "open" }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.update.mockResolvedValue(released);

    await releaseTask(HELD);

    expect(mockEventBus.emitChange).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "task",
        action: "updated",
      }),
    );
  });
});

// ---------- deleteTask ----------

describe("deleteTask", () => {
  beforeEach(() => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask());
    mockPrisma.activity.findMany.mockResolvedValue([]);
    mockPrisma.proposal.findFirst.mockResolvedValue(null);
  });

  it("deletes the task by uuid", async () => {
    const task = rawTask();
    mockPrisma.task.delete.mockResolvedValue(task);

    const result = await deleteTask(TASK_UUID);

    expect(result.uuid).toBe(TASK_UUID);
    expect(mockPrisma.task.delete).toHaveBeenCalledWith({ where: { uuid: TASK_UUID } });
  });

  it("emits change event with action deleted", async () => {
    const task = rawTask();
    mockPrisma.task.delete.mockResolvedValue(task);

    await deleteTask(TASK_UUID);

    expect(mockEventBus.emitChange).toHaveBeenCalledWith(
      expect.objectContaining({
        companyUuid: COMPANY_UUID,
        entityType: "task",
        action: "deleted",
      }),
    );
  });

  it("still deletes and refreshes the others when a waiting task is deleted while it is looked up", async () => {
    mockPrisma.task.delete.mockResolvedValue(rawTask());
    const waiting = { uuid: "waiting", projectUuid: "other-project" };
    const dependsOn = { projectUuid: PROJECT_UUID };
    mockPrisma.taskDependency.findMany.mockResolvedValueOnce([{ task: null, dependsOn }, { task: waiting, dependsOn }]);

    await deleteTask(TASK_UUID);

    expect(mockEventBus.emitDependencyChanged).toHaveBeenCalledExactlyOnceWith(
      { companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, waitingTasks: [waiting] },
    );
  });

  it("reads legacy execution after taking the project lock and anchors it before deleting", async () => {
    const task = rawTask({ status: "open", proposalUuid: "proposal" });
    mockPrisma.task.findUnique.mockResolvedValue(task);
    mockPrisma.task.delete.mockResolvedValue(task);
    mockPrisma.activity.findMany.mockResolvedValue([{ targetUuid: TASK_UUID, action: "force_status_change", value: { from: "done", to: "open" } }]);
    mockPrisma.proposal.findFirst.mockResolvedValue({ inputUuids: ["idea", "other-idea"] });
    mockPrisma.idea.findMany.mockResolvedValue([{ uuid: "idea" }, { uuid: "other-idea" }]);
    await deleteTask(TASK_UUID);
    expect(mockPrisma.activity.findMany).toHaveBeenCalledWith({
      where: { companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, targetType: "task", targetUuid: { in: [TASK_UUID] } },
      select: { targetUuid: true, action: true, value: true },
    });
    expect(mockPrisma.proposal.findFirst).toHaveBeenCalledWith({
      where: { uuid: "proposal", companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, inputType: "idea" },
      select: { inputUuids: true },
    });
    expect(mockPrisma.idea.findMany).toHaveBeenCalledWith({
      where: { companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, uuid: { in: ["idea", "other-idea"] } },
      select: { uuid: true },
    });
    expect(mockPrisma.activity.createMany.mock.calls[0][0].data).toEqual(
      ["idea", "other-idea"].map((targetUuid) => expect.objectContaining({
        companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, targetType: "idea", targetUuid,
        action: "execution_started", value: { taskUuid: TASK_UUID, proposalUuid: "proposal" },
      })),
    );
    expect(mockPrisma.$queryRaw.mock.invocationCallOrder[0])
      .toBeLessThan(mockPrisma.task.findUnique.mock.invocationCallOrder[1]);
    expect(mockPrisma.activity.createMany.mock.invocationCallOrder[0])
      .toBeLessThan(mockPrisma.task.delete.mock.invocationCallOrder[0]);
  });

  it("does not delete or emit success when preserving execution fails", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ status: "in_progress", proposalUuid: "proposal" }));
    mockPrisma.proposal.findFirst.mockResolvedValue({ inputUuids: ["idea"] });
    mockPrisma.idea.findMany.mockResolvedValue([{ uuid: "idea" }]);
    mockPrisma.activity.createMany.mockRejectedValueOnce(new Error("history unavailable"));
    await expect(deleteTask(TASK_UUID)).rejects.toThrow("history unavailable");
    expect(mockPrisma.task.delete).not.toHaveBeenCalled();
    expect(mockEventBus.emitChange).not.toHaveBeenCalled();
  });
});

// ---------- markAcceptanceCriteria ----------

describe("markAcceptanceCriteria", () => {
  const criterionUuid = "crit-0001";

  it("validates task belongs to company and updates criteria", async () => {
    const task = rawTask();
    mockPrisma.task.findFirst
      .mockResolvedValueOnce(task)   // validation in markAcceptanceCriteria
      .mockResolvedValueOnce(task);  // validation in getAcceptanceStatus
    mockPrisma.acceptanceCriterion.findMany
      .mockResolvedValueOnce([{ uuid: criterionUuid }])
      .mockResolvedValueOnce([                            // getAcceptanceStatus return
        makeAcceptanceCriterion({ uuid: criterionUuid, status: "passed", taskUuid: TASK_UUID }),
      ]);
    mockPrisma.acceptanceCriterion.update.mockResolvedValue({});

    const result = await markAcceptanceCriteria(
      COMPANY_UUID,
      TASK_UUID,
      [{ uuid: criterionUuid, status: "passed", evidence: "Looks good" }],
      { type: "user", actorUuid: authContexts.user.actorUuid },
    );

    expect(result.items).toHaveLength(1);
    expect(mockPrisma.acceptanceCriterion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uuid: criterionUuid },
        data: expect.objectContaining({
          status: "passed",
          evidence: "Looks good",
          markedByType: "user",
          markedBy: authContexts.user.actorUuid,
        }),
      }),
    );
  });

  it("throws when task not found for company", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(null);

    await expect(
      markAcceptanceCriteria(
        COMPANY_UUID,
        TASK_UUID,
        [{ uuid: criterionUuid, status: "passed" }],
        { type: "user", actorUuid: "u1" },
      ),
    ).rejects.toThrow("Task not found");
  });

  it("throws when criterion does not belong to task", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(rawTask());
    mockPrisma.acceptanceCriterion.findMany.mockResolvedValue([]);

    await expect(
      markAcceptanceCriteria(
        COMPANY_UUID,
        TASK_UUID,
        [{ uuid: "wrong-crit", status: "passed" }],
        { type: "user", actorUuid: "u1" },
      ),
    ).rejects.toThrow(/does not belong to task/);
  });

  it("emits change event after marking", async () => {
    const task = rawTask();
    mockPrisma.task.findFirst
      .mockResolvedValueOnce(task)
      .mockResolvedValueOnce(task);
    mockPrisma.acceptanceCriterion.findMany
      .mockResolvedValueOnce([{ uuid: criterionUuid }])
      .mockResolvedValueOnce([
        makeAcceptanceCriterion({ uuid: criterionUuid, status: "passed", taskUuid: TASK_UUID }),
      ]);
    mockPrisma.acceptanceCriterion.update.mockResolvedValue({});

    await markAcceptanceCriteria(
      COMPANY_UUID,
      TASK_UUID,
      [{ uuid: criterionUuid, status: "passed" }],
      { type: "user", actorUuid: "u1" },
    );

    expect(mockEventBus.emitChange).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: "task",
        entityUuid: TASK_UUID,
        action: "updated",
      }),
    );
  });
});

// ---------- criteria replaced by updateTask ----------

describe("updateTask with new criteria", () => {
  it("throws and writes nothing when the task is not found", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(null);

    await expect(updateTask(TASK_UUID, {}, undefined, undefined, { criteria: [{ description: "x" }] })).rejects.toThrow("Task not found");
    expect(mockPrisma.acceptanceCriterion.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });
});

// ---------- size limits when tasks are created ----------

describe("createTaskBatch size limits", () => {
  const task = (criteria: number, description = "works") => ({
    companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, title: "Task", createdByUuid: "u1",
    acceptanceCriteriaItems: Array.from({ length: criteria }, () => ({ description })),
  });

  it.each([
    ["51 tasks", Array.from({ length: 51 }, () => task(1)), "Create at most 50 tasks in one call."],
    ["a task with 201 criteria", [task(201)], "A task can be created with at most 200 acceptance criteria."],
    ["501 criteria in total", [task(200), task(200), task(101)], "Create at most 500 acceptance criteria in one call."],
    ["a description of 10,001 characters", [task(2), task(1, "d".repeat(10_001))], "An acceptance criterion's description can be at most 10000 characters."],
  ])("refuses %s before the transaction opens", async (_label, inputs, message) => {
    await expect(createTaskBatch(inputs)).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400, message });

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.task.create).not.toHaveBeenCalled();
  });

  it("does not count rows with a blank description", async () => {
    const blank = { description: "  " };
    const inputs = [{ ...task(200), acceptanceCriteriaItems: [...task(200).acceptanceCriteriaItems, blank] }];
    mockPrisma.$transaction.mockResolvedValueOnce([]);

    await expect(createTaskBatch(inputs)).resolves.toEqual([]);
  });
});

// ---------- description length when criteria are replaced ----------

describe("assertReplacementCriteria", () => {
  const stored = "s".repeat(20_000);
  const storedRead = { where: { taskUuid: TASK_UUID, task: { companyUuid: COMPANY_UUID } }, select: { description: true } };

  it("allows a description of 10,000 characters without reading the stored ones", async () => {
    await expect(assertReplacementCriteria(COMPANY_UUID, TASK_UUID, [{ description: "d".repeat(10_000) }])).resolves.toHaveLength(1);

    expect(mockPrisma.acceptanceCriterion.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ["a new description", "d".repeat(10_001)],
    ["a stored description that was changed", `${stored}s`],
  ])("refuses %s over 10,000 characters", async (_label, description) => {
    mockPrisma.acceptanceCriterion.findMany.mockResolvedValue([{ description: stored }]);

    await expect(assertReplacementCriteria(COMPANY_UUID, TASK_UUID, [{ description: "short" }, { description }]))
      .rejects.toMatchObject({ code: "BAD_REQUEST", status: 400, message: "An acceptance criterion's description can be at most 10000 characters." });

    expect(mockPrisma.acceptanceCriterion.findMany).toHaveBeenCalledWith(storedRead);
  });

  it("allows a stored longer description as often as the task stores it", async () => {
    const twice = [{ description: stored }, { description: stored }];

    mockPrisma.acceptanceCriterion.findMany.mockResolvedValueOnce([{ description: stored }]);
    await expect(assertReplacementCriteria(COMPANY_UUID, TASK_UUID, twice)).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });

    mockPrisma.acceptanceCriterion.findMany.mockResolvedValue([{ description: stored }, { description: stored }]);
    await expect(assertReplacementCriteria(COMPANY_UUID, TASK_UUID, twice)).resolves.toHaveLength(2);
  });

  // Callers that save other fields in the same request run this check first.
  it.each([
    ["a set without a description", [{ description: "  " }], "At least one acceptance criterion with a non-empty description is required."],
    ["201 criteria", Array.from({ length: 201 }, () => ({ description: "works" })), "Send at most 200 acceptance criteria in one call."],
  ])("the up-front check refuses %s without a read", async (_label, items, message) => {
    await expect(assertReplacementCriteria(COMPANY_UUID, TASK_UUID, items)).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400, message });
    expect(mockPrisma.acceptanceCriterion.findMany).not.toHaveBeenCalled();
  });

  it("the up-front check returns the normalized set", async () => {
    expect(await assertReplacementCriteria(COMPANY_UUID, TASK_UUID, [{ description: " works " }, { description: " " }]))
      .toEqual([{ description: "works", required: true }]);
  });

  it("allows a longer description that the task already stores, also when it is stored with spaces around it", async () => {
    mockPrisma.acceptanceCriterion.findMany.mockResolvedValue([{ description: ` ${stored} ` }]);

    expect(await assertReplacementCriteria(COMPANY_UUID, TASK_UUID, [{ description: stored }, { description: "new" }]))
      .toMatchObject([{ description: stored }, { description: "new" }]);
  });
});

// ---------- criteria evidence length ----------

describe("criteria evidence length", () => {
  const tooLong = "e".repeat(10_001);

  it.each([
    ["a mark", () => markAcceptanceCriteria(COMPANY_UUID, TASK_UUID, [{ uuid: "c1", status: "passed" }, { uuid: "c2", status: "passed", evidence: tooLong }], { type: "user", actorUuid: "u1" })],
    ["a self-check", () => reportCriteriaSelfCheck(COMPANY_UUID, TASK_UUID, [{ uuid: "c1", devStatus: "passed" }, { uuid: "c2", devStatus: "passed", devEvidence: tooLong }], { type: "agent", actorUuid: "a1" })],
  ])("refuses %s with evidence over 10,000 characters before it reads or locks anything", async (_label, write) => {
    await expect(write()).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });

    expect(mockPrisma.task.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.acceptanceCriterion.update).not.toHaveBeenCalled();
  });

  // The service checks types as well as length.
  it.each([
    ["evidence that is not text", { status: "passed", evidence: { set: "short" } }, { devStatus: "passed", devEvidence: { set: "short" } }],
    ["a result other than passed or failed", { status: "p".repeat(50) }, { devStatus: { set: "passed" } }],
  ])("refuses %s before it reads or locks anything", async (_label, mark, selfCheck) => {
    await expect(markAcceptanceCriteria(COMPANY_UUID, TASK_UUID, [{ uuid: "c1", ...mark } as never], { type: "user", actorUuid: "u1" }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    await expect(reportCriteriaSelfCheck(COMPANY_UUID, TASK_UUID, [{ uuid: "c1", ...selfCheck } as never], { type: "agent", actorUuid: "a1" }))
      .rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });

    expect(mockPrisma.task.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("stores no evidence when it is given as null", async () => {
    const task = rawTask();
    mockPrisma.task.findFirst.mockResolvedValue(task);
    mockPrisma.acceptanceCriterion.findMany
      .mockResolvedValueOnce([{ uuid: "c1" }])
      .mockResolvedValueOnce([makeAcceptanceCriterion({ uuid: "c1", status: "passed", taskUuid: TASK_UUID })]);
    mockPrisma.acceptanceCriterion.update.mockResolvedValue({});

    await markAcceptanceCriteria(COMPANY_UUID, TASK_UUID, [{ uuid: "c1", status: "passed", evidence: null } as never], { type: "user", actorUuid: "u1" });

    expect(mockPrisma.acceptanceCriterion.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ evidence: null }) }));
  });
});

// ---------- reportCriteriaSelfCheck ----------

describe("reportCriteriaSelfCheck", () => {
  const criterionUuid = "crit-0002";

  it("updates devStatus fields on criteria", async () => {
    const task = rawTask();
    mockPrisma.task.findFirst
      .mockResolvedValueOnce(task)
      .mockResolvedValueOnce(task);
    mockPrisma.acceptanceCriterion.findMany
      .mockResolvedValueOnce([{ uuid: criterionUuid }])
      .mockResolvedValueOnce([
        makeAcceptanceCriterion({ uuid: criterionUuid, devStatus: "passed", taskUuid: TASK_UUID }),
      ]);
    mockPrisma.acceptanceCriterion.update.mockResolvedValue({});

    const result = await reportCriteriaSelfCheck(
      COMPANY_UUID,
      TASK_UUID,
      [{ uuid: criterionUuid, devStatus: "passed", devEvidence: "Tests pass" }],
      { type: "agent", actorUuid: authContexts.agent.actorUuid },
    );

    expect(result.items).toHaveLength(1);
    expect(mockPrisma.acceptanceCriterion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uuid: criterionUuid },
        data: expect.objectContaining({
          devStatus: "passed",
          devEvidence: "Tests pass",
          devMarkedByType: "agent",
          devMarkedBy: authContexts.agent.actorUuid,
        }),
      }),
    );
  });

  it("throws when task not found", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(null);

    await expect(
      reportCriteriaSelfCheck(
        COMPANY_UUID,
        TASK_UUID,
        [{ uuid: "c1", devStatus: "passed" }],
        { type: "agent", actorUuid: "a1" },
      ),
    ).rejects.toThrow("Task not found");
  });

  it("throws when criterion does not belong to task", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(rawTask());
    mockPrisma.acceptanceCriterion.findMany.mockResolvedValue([]);

    await expect(
      reportCriteriaSelfCheck(
        COMPANY_UUID,
        TASK_UUID,
        [{ uuid: "wrong-crit", devStatus: "failed" }],
        { type: "agent", actorUuid: "a1" },
      ),
    ).rejects.toThrow(/does not belong to task/);
  });

  it("sets devEvidence to null when not provided", async () => {
    const task = rawTask();
    mockPrisma.task.findFirst
      .mockResolvedValueOnce(task)
      .mockResolvedValueOnce(task);
    mockPrisma.acceptanceCriterion.findMany
      .mockResolvedValueOnce([{ uuid: "c1" }])
      .mockResolvedValueOnce([
        makeAcceptanceCriterion({ uuid: "c1", devStatus: "passed", taskUuid: TASK_UUID }),
      ]);
    mockPrisma.acceptanceCriterion.update.mockResolvedValue({});

    await reportCriteriaSelfCheck(
      COMPANY_UUID,
      TASK_UUID,
      [{ uuid: "c1", devStatus: "passed" }],
      { type: "agent", actorUuid: "a1" },
    );

    const updateData = mockPrisma.acceptanceCriterion.update.mock.calls[0][0].data;
    expect(updateData.devEvidence).toBeNull();
  });
});

// ---------- listAcceptanceCriteriaStatus ----------

describe("listAcceptanceCriteriaStatus", () => {
  it("selects only required + status for the task", async () => {
    mockPrisma.acceptanceCriterion.findMany.mockResolvedValue([{ required: true, status: "passed" }]);
    expect(await listAcceptanceCriteriaStatus(TASK_UUID)).toEqual([{ required: true, status: "passed" }]);
    expect(mockPrisma.acceptanceCriterion.findMany).toHaveBeenCalledWith({
      where: { taskUuid: TASK_UUID },
      select: { required: true, status: true },
    });
  });
});

// ---------- assertRequiredCriteriaPassed ----------

describe("assertRequiredCriteriaPassed", () => {
  const check = (items: Array<{ uuid?: string; required: boolean; status: string }>) => {
    mockPrisma.task.findFirst.mockResolvedValue({ acceptanceCriteriaItems: items.map((item) => makeAcceptanceCriterion(item)) });
    return assertRequiredCriteriaPassed(COMPANY_UUID, TASK_UUID, mockPrisma as never);
  };

  it("refuses a task the company does not have", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(null);
    await expect(assertRequiredCriteriaPassed(COMPANY_UUID, TASK_UUID, mockPrisma as never)).rejects.toMatchObject({ status: 404 });
    expect(mockPrisma.task.findFirst.mock.lastCall![0].where).toEqual({ uuid: TASK_UUID, companyUuid: COMPANY_UUID });
  });

  it.each([
    ["there are no criteria", []],
    ["every required criterion has passed", [{ required: true, status: "passed" }, { required: false, status: "pending" }, { required: false, status: "failed" }]],
  ])("allows done when %s", async (_label, items) => {
    await expect(check(items)).resolves.toBeUndefined();
  });

  it("lists the required criteria that have not passed", async () => {
    await expect(check([
      { uuid: "c-passed", required: true, status: "passed" },
      { uuid: "c-pending", required: true, status: "pending" },
      { uuid: "c-failed", required: true, status: "failed" },
      { uuid: "c-optional", required: false, status: "failed" },
    ])).rejects.toMatchObject({
      code: "BAD_REQUEST",
      status: 400,
      message: "Not all required acceptance criteria are passed. Required: 3, Passed: 1, Failed: 1, Pending: 1",
      details: { unresolvedCriteria: [{ uuid: "c-pending" }, { uuid: "c-failed" }] },
    });
  });
});

// ---------- addTaskDependency ----------

describe("addTaskDependency", () => {
  const taskUuid1 = "task-0001";
  const taskUuid2 = "task-0002";
  const taskUuid3 = "task-0003";

  it("should throw when task depends on itself", async () => {
    await expect(
      (await import("@/services/task.service")).addTaskDependency(
        COMPANY_UUID,
        taskUuid1,
        taskUuid1,
      ),
    ).rejects.toThrow("A task cannot depend on itself");
  });

  it("should throw when task not found", async () => {
    mockPrisma.task.findFirst
      .mockResolvedValueOnce(null) // task not found
      .mockResolvedValueOnce(rawTask({ uuid: taskUuid2 })); // dependsOn exists

    await expect(
      (await import("@/services/task.service")).addTaskDependency(
        COMPANY_UUID,
        "nonexistent",
        taskUuid2,
      ),
    ).rejects.toThrow("Task not found");
  });

  it("should throw when dependency task not found", async () => {
    mockPrisma.task.findFirst
      .mockResolvedValueOnce(rawTask({ uuid: taskUuid1 }))
      .mockResolvedValueOnce(null); // dependsOn not found

    await expect(
      (await import("@/services/task.service")).addTaskDependency(
        COMPANY_UUID,
        taskUuid1,
        "nonexistent",
      ),
    ).rejects.toThrow("Dependency task not found");
  });

  it("should throw when tasks belong to different projects", async () => {
    mockPrisma.task.findFirst
      .mockResolvedValueOnce(rawTask({ uuid: taskUuid1, projectUuid: "proj-a" }))
      .mockResolvedValueOnce(rawTask({ uuid: taskUuid2, projectUuid: "proj-b" }));

    await expect(
      (await import("@/services/task.service")).addTaskDependency(
        COMPANY_UUID,
        taskUuid1,
        taskUuid2,
      ),
    ).rejects.toThrow("Tasks must belong to the same project");
  });

  it("should throw when adding dependency would create a cycle", async () => {
    // Task1 -> Task2 -> Task3, trying to add Task3 -> Task1 (cycle)
    mockPrisma.task.findFirst
      .mockResolvedValueOnce(rawTask({ uuid: taskUuid3, projectUuid: PROJECT_UUID }))
      .mockResolvedValueOnce(rawTask({ uuid: taskUuid1, projectUuid: PROJECT_UUID }));

    // Existing edges: task1 -> task2, task2 -> task3
    mockPrisma.taskDependency.findMany.mockResolvedValue([
      { taskUuid: taskUuid1, dependsOnUuid: taskUuid2 },
      { taskUuid: taskUuid2, dependsOnUuid: taskUuid3 },
    ]);

    await expect(
      (await import("@/services/task.service")).addTaskDependency(
        COMPANY_UUID,
        taskUuid3,
        taskUuid1,
      ),
    ).rejects.toThrow("Adding this dependency would create a cycle");
  });

  it("should create dependency when no cycle detected", async () => {
    mockPrisma.task.findFirst
      .mockResolvedValueOnce(rawTask({ uuid: taskUuid1, projectUuid: PROJECT_UUID }))
      .mockResolvedValueOnce(rawTask({ uuid: taskUuid2, projectUuid: PROJECT_UUID }));
    mockPrisma.taskDependency.findMany.mockResolvedValue([]);
    mockPrisma.taskDependency.create.mockResolvedValue({
      taskUuid: taskUuid1,
      dependsOnUuid: taskUuid2,
      createdAt: new Date("2026-03-01"),
    });

    const result = await (await import("@/services/task.service")).addTaskDependency(
      COMPANY_UUID,
      taskUuid1,
      taskUuid2,
    );

    expect(result.taskUuid).toBe(taskUuid1);
    expect(result.dependsOnUuid).toBe(taskUuid2);
    expect(mockPrisma.taskDependency.create).toHaveBeenCalledWith({
      data: { taskUuid: taskUuid1, dependsOnUuid: taskUuid2 },
    });
  });
});

// ---------- removeTaskDependency ----------

describe("removeTaskDependency", () => {
  it("should throw when task not found", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(null);

    await expect(
      (await import("@/services/task.service")).removeTaskDependency(
        COMPANY_UUID,
        "nonexistent",
        "dep-uuid",
      ),
    ).rejects.toThrow("Task not found");
  });

  it("should delete dependency", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(rawTask({ uuid: "t1" }));
    mockPrisma.taskDependency.deleteMany.mockResolvedValue({ count: 1 });

    await (await import("@/services/task.service")).removeTaskDependency(
      COMPANY_UUID,
      "t1",
      "dep-uuid",
    );

    expect(mockPrisma.taskDependency.deleteMany).toHaveBeenCalledWith({
      where: { taskUuid: "t1", dependsOnUuid: "dep-uuid" },
    });
  });
});

// ---------- computeAcceptanceStatus ----------

describe("computeAcceptanceStatus", () => {
  it("should return not_started when no items", async () => {
    const { computeAcceptanceStatus } = await import("@/services/task.service");
    const result = computeAcceptanceStatus([]);
    expect(result.status).toBe("not_started");
    expect(result.summary.total).toBe(0);
  });

  it("should return failed when any required criterion failed", async () => {
    const { computeAcceptanceStatus } = await import("@/services/task.service");
    const result = computeAcceptanceStatus([
      { required: true, status: "passed" },
      { required: true, status: "failed" },
    ]);
    expect(result.status).toBe("failed");
    expect(result.summary.requiredFailed).toBe(1);
  });

  it("should return passed when all required criteria passed", async () => {
    const { computeAcceptanceStatus } = await import("@/services/task.service");
    const result = computeAcceptanceStatus([
      { required: true, status: "passed" },
      { required: true, status: "passed" },
      { required: false, status: "pending" },
    ]);
    expect(result.status).toBe("passed");
    expect(result.summary.requiredPassed).toBe(2);
  });

  it("should return in_progress when some criteria evaluated but not all required passed", async () => {
    const { computeAcceptanceStatus } = await import("@/services/task.service");
    const result = computeAcceptanceStatus([
      { required: true, status: "passed" },
      { required: true, status: "pending" },
      { required: false, status: "failed" },
    ]);
    expect(result.status).toBe("in_progress");
  });

  it("should return not_started when all criteria pending", async () => {
    const { computeAcceptanceStatus } = await import("@/services/task.service");
    const result = computeAcceptanceStatus([
      { required: true, status: "pending" },
      { required: false, status: "pending" },
    ]);
    expect(result.status).toBe("not_started");
  });
});

// ---------- getTaskDependencies ----------

describe("getTaskDependencies", () => {
  it("should return dependencies for a task", async () => {
    const task = {
      ...rawTask({ uuid: "t1" }),
      dependsOn: [
        { dependsOn: { uuid: "dep1", title: "Dep 1", status: "done", projectUuid: PROJECT_UUID } },
      ],
      dependedBy: [
        { task: { uuid: "rev1", title: "Rev 1", status: "open", projectUuid: PROJECT_UUID } },
      ],
      acceptanceCriteriaItems: [],
    };
    mockPrisma.task.findFirst.mockResolvedValue(task);

    const result = await (await import("@/services/task.service")).getTaskDependencies(
      COMPANY_UUID,
      "t1",
      viewer,
    );

    expect(result.dependsOn).toHaveLength(1);
    expect(result.dependsOn[0]).toMatchObject({ uuid: "dep1" });
    expect(result.dependedBy).toHaveLength(1);
    expect(result.dependedBy[0]).toMatchObject({ uuid: "rev1" });
  });

  it("should throw when task not found", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(null);

    await expect(
      (await import("@/services/task.service")).getTaskDependencies(
        COMPANY_UUID,
        "nonexistent",
        viewer
      ),
    ).rejects.toThrow("Task not found");
  });
});

// ---------- getUnblockedTasks ----------

describe("getUnblockedTasks", () => {
  it("should return tasks without unresolved dependencies", async () => {
    const task1 = rawTask({ uuid: "t1", status: "open" });
    mockPrisma.task.findMany.mockResolvedValueOnce([]).mockResolvedValue([task1]);
    mockPrisma.task.groupBy.mockResolvedValue([{ taskSetUuid: null, _count: 1 }]);
    mockCommentService.batchCommentCounts.mockResolvedValue({});
    mockUuidResolver.batchGetActorNames.mockResolvedValue(new Map());
    mockUuidResolver.batchFormatCreatedBy.mockResolvedValue(
      new Map([[task1.createdByUuid, { type: "user", uuid: task1.createdByUuid, name: "User" }]]),
    );

    const result = await (await import("@/services/task.service")).getUnblockedTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
    });

    expect(result.tasks).toHaveLength(1);
    expect(result.total).toBe(1);
  });

  it("should filter for open/assigned status", async () => {
    mockPrisma.task.findMany.mockResolvedValueOnce([]).mockResolvedValue([]);
    mockPrisma.task.groupBy.mockResolvedValue([]);

    await (await import("@/services/task.service")).getUnblockedTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
    });

    const whereArg = mockPrisma.task.findMany.mock.calls[1][0].where;
    expect(whereArg.status.in).toEqual(["open", "assigned"]);
  });

  it("should pass proposalUuids filter to where clause", async () => {
    mockPrisma.task.findMany.mockResolvedValueOnce([]).mockResolvedValue([]);
    mockPrisma.task.groupBy.mockResolvedValue([]);

    await (await import("@/services/task.service")).getUnblockedTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
      proposalUuids: ["prop-1", "prop-2"],
    });

    const whereArg = mockPrisma.task.findMany.mock.calls[1][0].where;
    expect(whereArg.proposalUuid).toEqual({ in: ["prop-1", "prop-2"] });
  });

  it("should not include proposalUuid filter when proposalUuids is not provided", async () => {
    mockPrisma.task.findMany.mockResolvedValueOnce([]).mockResolvedValue([]);
    mockPrisma.task.groupBy.mockResolvedValue([]);

    await (await import("@/services/task.service")).getUnblockedTasks({
      viewer,
      companyUuid: COMPANY_UUID,
      projectUuid: PROJECT_UUID,
    });

    const whereArg = mockPrisma.task.findMany.mock.calls[1][0].where;
    expect(whereArg).not.toHaveProperty("proposalUuid");
  });
});

// ---------- Unresolved dependencies ----------

describe("a start with unresolved dependencies", () => {
  it("reads the assignees and sessions of this company, after the transaction has ended", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ status: "assigned" }));
    mockPrisma.taskDependency.findMany.mockResolvedValue([
      { dependsOn: { projectUuid: PROJECT_UUID, uuid: "d1", title: "Blocker", status: "in_progress", assigneeType: "agent", assigneeUuid: "a1" } },
    ]);
    let ended = false;
    mockPrisma.$transaction.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) => {
      try { return await fn(mockPrisma); } finally { ended = true; }
    });
    mockPrisma.sessionTaskCheckin.findMany.mockImplementation(async () => {
      expect(ended).toBe(true);
      return [{ taskUuid: "d1", sessionUuid: "s1", session: { name: "worker-1" } }];
    });
    mockUuidResolver.batchResolveActorIdentities.mockResolvedValueOnce(new Map([["agent:a1", { type: "agent", uuid: "a1", name: "Agent 1" }]]));

    await expect(updateTask(TASK_UUID, { status: "in_progress" })).rejects.toMatchObject({
      code: "DEPENDENCIES_NOT_RESOLVED", status: 409,
      blockers: [{
        uuid: "d1", title: "Blocker", status: "in_progress",
        assignee: { type: "agent", uuid: "a1", name: "Agent 1" }, sessionCheckin: { sessionUuid: "s1", sessionName: "worker-1" },
      }],
    });
    expect(mockPrisma.sessionTaskCheckin.findMany.mock.lastCall![0].where).toMatchObject({ session: { companyUuid: COMPANY_UUID } });
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
    expect(mockEventBus.emitChange).not.toHaveBeenCalled();
  });
});

// ---------- getProjectTaskDependencies ----------

describe("getProjectTaskDependencies", () => {
  it("should return nodes and edges for project DAG", async () => {
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "t1", title: "Task 1", status: "open", priority: "high", proposalUuid: "p1" },
      { uuid: "t2", title: "Task 2", status: "done", priority: "medium", proposalUuid: "p1" },
    ]);
    mockPrisma.taskDependency.findMany.mockResolvedValue([
      { taskUuid: "t2", dependsOnUuid: "t1", dependsOn: { projectUuid: PROJECT_UUID } },
    ]);

    const result = await (await import("@/services/task.service")).getProjectTaskDependencies(
      COMPANY_UUID,
      PROJECT_UUID,
      viewer,
    );

    expect(result.nodes).toHaveLength(2);
    expect(result.nodes[0].uuid).toBe("t1");
    expect(result.nodes[0].proposalUuid).toBe("p1");
    expect(result.edges).toHaveLength(1);
    expect(result.edges[0]).toEqual({ from: "t2", to: "t1" });
  });

  it("should return empty arrays when no tasks", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.taskDependency.findMany.mockResolvedValue([]);

    const result = await (await import("@/services/task.service")).getProjectTaskDependencies(
      COMPANY_UUID,
      PROJECT_UUID,
      viewer,
    );

    expect(result.nodes).toEqual([]);
    expect(result.edges).toEqual([]);
  });
});

// ---------- resetAcceptanceCriterion ----------

describe("resetAcceptanceCriterion", () => {
  it("should reset criterion to pending", async () => {
    const task = rawTask();
    mockPrisma.task.findFirst.mockResolvedValue(task);
    mockPrisma.acceptanceCriterion.updateMany.mockResolvedValue({ count: 1 });

    await (await import("@/services/task.service")).resetAcceptanceCriterion(
      COMPANY_UUID,
      TASK_UUID,
      "c1",
    );

    expect(mockPrisma.acceptanceCriterion.updateMany).toHaveBeenCalledWith({
      where: { uuid: "c1", taskUuid: TASK_UUID },
      data: expect.objectContaining({
        status: "pending",
        evidence: null,
        markedByType: null,
        markedBy: null,
        markedAt: null,
      }),
    });
    expect(mockEventBus.emitChange).toHaveBeenCalled();
  });

  it("should throw when task not found", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(null);

    await expect(
      (await import("@/services/task.service")).resetAcceptanceCriterion(
        COMPANY_UUID,
        "nonexistent",
        "c1",
      ),
    ).rejects.toThrow("Task not found");
  });

  it("should throw when criterion not found for task", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(rawTask());
    mockPrisma.acceptanceCriterion.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      (await import("@/services/task.service")).resetAcceptanceCriterion(
        COMPANY_UUID,
        TASK_UUID,
        "wrong-crit",
      ),
    ).rejects.toThrow("Criterion not found for this task");
  });
});

// ---------- getAcceptanceStatus ----------

describe("getAcceptanceStatus", () => {
  it("should return acceptance status and criteria items", async () => {
    const task = rawTask();
    mockPrisma.task.findFirst.mockResolvedValue(task);
    mockPrisma.acceptanceCriterion.findMany.mockResolvedValue([
      makeAcceptanceCriterion({ required: true, status: "passed" }),
      makeAcceptanceCriterion({ required: true, status: "pending" }),
    ]);

    const result = await (await import("@/services/task.service")).getAcceptanceStatus(
      COMPANY_UUID,
      TASK_UUID,
    );

    expect(result.items).toHaveLength(2);
    expect(result.status).toBe("in_progress");
    expect(result.summary.required).toBe(2);
  });

  it("should throw when task not found", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(null);

    await expect(
      (await import("@/services/task.service")).getAcceptanceStatus(
        COMPANY_UUID,
        "nonexistent",
      ),
    ).rejects.toThrow("Task not found");
  });
});

// ---------- createAcceptanceCriteria ----------

describe("createAcceptanceCriteria", () => {
  it("should create multiple acceptance criteria", async () => {
    mockPrisma.acceptanceCriterion.create
      .mockResolvedValueOnce(makeAcceptanceCriterion({ uuid: "c1", description: "Criterion 1" }))
      .mockResolvedValueOnce(makeAcceptanceCriterion({ uuid: "c2", description: "Criterion 2" }));

    const result = await createAcceptanceCriteria(TASK_UUID, [
      { description: "Criterion 1", required: true },
      { description: "Criterion 2", required: false },
    ], mockPrisma as never);

    expect(result).toHaveLength(2);
    expect(mockPrisma.acceptanceCriterion.create).toHaveBeenCalledTimes(2);
  });

  it("should return empty array when no items provided", async () => {
    const result = await createAcceptanceCriteria(TASK_UUID, [], mockPrisma as never);
    expect(result).toEqual([]);
  });

  it("should use default required=true when not specified", async () => {
    mockPrisma.acceptanceCriterion.create.mockResolvedValue(
      makeAcceptanceCriterion({ uuid: "c1" })
    );

    await createAcceptanceCriteria(TASK_UUID, [{ description: "Test" }], mockPrisma as never);

    const createData = mockPrisma.acceptanceCriterion.create.mock.calls[0][0].data;
    expect(createData.required).toBe(true);
  });

  it("should use index as sortOrder when not specified", async () => {
    mockPrisma.acceptanceCriterion.create
      .mockResolvedValueOnce(makeAcceptanceCriterion({ uuid: "c1" }))
      .mockResolvedValueOnce(makeAcceptanceCriterion({ uuid: "c2" }));

    await createAcceptanceCriteria(TASK_UUID, [
      { description: "First" },
      { description: "Second" },
    ], mockPrisma as never);

    expect(mockPrisma.acceptanceCriterion.create.mock.calls[0][0].data.sortOrder).toBe(0);
    expect(mockPrisma.acceptanceCriterion.create.mock.calls[1][0].data.sortOrder).toBe(1);
  });
});

// ---------- updateTask (mention processing) ----------

describe("updateTask", () => {
  it.each(["", "unknown", "constructor", { set: "done" }])("rejects malformed status %j before writing", async (status) => {
    await expect(updateTask(TASK_UUID, { status: status as string })).rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  it.each([
    ["to_verify", "done", { completedAt: expect.any(Date) }],
    ["open", "closed", { completedAt: expect.any(Date) }],
    ["done", "closed", {}],
    ["closed", "in_progress", { completedAt: null }],
  ] as const)("writes the completion patch for %s → %s", async (previous, status, patch) => {
    mockPrisma.task.findFirst.mockResolvedValue({ acceptanceCriteriaItems: [] });
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ status: previous, proposalUuid: null }));
    mockPrisma.task.update.mockResolvedValue({
      ...rawTask({ status }), project: { uuid: PROJECT_UUID, name: "Test Project" },
    });

    await updateTask(TASK_UUID, { status });

    expect(mockPrisma.task.update.mock.calls[0][0].where).toEqual({ uuid: TASK_UUID, projectUuid: PROJECT_UUID, status: previous });
    expect(mockPrisma.task.update.mock.calls[0][0].data).toEqual({ status, ...patch, ...(["done", "closed"].includes(status) && CLEAR_TASK_BLOCK) });
  });

  it("rejects a project move before recording history, even if a later write could succeed", async () => {
    mockPrisma.task.findUnique
      .mockResolvedValueOnce(rawTask({ projectUuid: PROJECT_UUID, status: "to_verify" }))
      .mockResolvedValueOnce(rawTask({ projectUuid: PROJECT_UUID, status: "to_verify" }))
      .mockResolvedValueOnce(rawTask({ projectUuid: "destination", status: "to_verify", proposalUuid: null }));
    mockPrisma.task.update.mockResolvedValue(rawTaskWithRelations({ status: "done" }));

    await expect(updateTask(TASK_UUID, { status: "done" })).rejects.toMatchObject({ status: 409 });
    expect(mockPrisma.$queryRaw.mock.calls[1][0].join("?")).toMatch(/FROM "Task"[\s\S]*FOR UPDATE/);
    expect(mockPrisma.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(mockPrisma.task.findUnique.mock.invocationCallOrder[2]);
    expect(mockPrisma.activity.create).not.toHaveBeenCalled();
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
    expect(mockEventBus.emitChange).not.toHaveBeenCalled();
  });

  it("reports a conflict when the status read under the project lock has changed", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ status: "open" }));
    mockPrisma.task.update.mockRejectedValueOnce({ code: "P2025" });
    await expect(updateTask(TASK_UUID, { status: "assigned" })).rejects.toMatchObject({ status: 409 });
    expect(mockEventBus.emitChange).not.toHaveBeenCalled();
  });

  it("should update task fields", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(null);
    const updated = {
      ...rawTask({ title: "Updated Title", status: "in_progress" }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.update.mockResolvedValue(updated);

    const result = await updateTask(TASK_UUID, {
      title: "Updated Title",
      status: "in_progress",
    });

    expect(result.title).toBe("Updated Title");
    expect(result.status).toBe("in_progress");
    expect(mockEventBus.emitChange).toHaveBeenCalled();
  });

  it("should reset acceptance criteria when moving from to_verify to other status", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(null);
    const updated = {
      ...rawTask({ status: "in_progress" }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.findUnique.mockResolvedValue({ status: "to_verify" });
    mockPrisma.task.update.mockResolvedValue(updated);
    mockPrisma.acceptanceCriterion.updateMany.mockResolvedValue({ count: 2 });

    await updateTask(TASK_UUID, { status: "in_progress" });

    expect(mockPrisma.acceptanceCriterion.updateMany).toHaveBeenCalledWith({
      where: { taskUuid: TASK_UUID },
      data: expect.objectContaining({
        status: "pending",
        devStatus: "pending",
      }),
    });
  });

  it("should NOT reset criteria when moving from to_verify to done", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(null);
    const updated = {
      ...rawTask({ status: "done" }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.findUnique.mockResolvedValue({ status: "to_verify" });
    mockPrisma.task.findFirst.mockResolvedValue({ acceptanceCriteriaItems: [] });
    mockPrisma.task.update.mockResolvedValue(updated);

    await updateTask(TASK_UUID, { status: "done" });

    expect(mockPrisma.acceptanceCriterion.updateMany).not.toHaveBeenCalled();
  });

  it("should process new mentions when description updated with actor context", async () => {
    const oldDesc = "Old description";
    const newDesc = "New description with @user[uuid1]";

    mockPrisma.task.findUnique.mockResolvedValue({ description: oldDesc });
    const updated = {
      ...rawTask({ description: newDesc }),
      project: { uuid: PROJECT_UUID, name: "Test Project" },
    };
    mockPrisma.task.update.mockResolvedValue(updated);

    mockMentionService.parseMentions
      .mockReturnValueOnce([]) // old mentions
      .mockReturnValueOnce([{ type: "user", uuid: "uuid1", displayName: "User 1" }]); // new mentions

    await updateTask(
      TASK_UUID,
      { description: newDesc },
      { actorType: "agent", actorUuid: "agent1" },
    );

    // Wait for async processing to complete
    await new Promise(resolve => setTimeout(resolve, 10));

    expect(mockMentionService.parseMentions).toHaveBeenCalledWith(oldDesc, Infinity);
    expect(mockMentionService.parseMentions).toHaveBeenCalledWith(newDesc);
    expect(mockMentionService.createMentions).toHaveBeenCalledWith(expect.objectContaining({
      content: newDesc,
      excludeMentions: [],
      actorType: "agent",
      actorUuid: "agent1",
    }));
    expect(mockActivityService.createActivity).toHaveBeenCalled();
  });
});

describe("task update actor and mention regression", () => {
  it.each(["user", "agent", "super_admin"])("persists the supplied %s actor in execution history", async (actorType) => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ status: "to_verify", proposalUuid: null }));
    mockPrisma.task.findFirst.mockResolvedValue({ acceptanceCriteriaItems: [] });
    mockPrisma.task.update.mockResolvedValue(rawTaskWithRelations({ status: "done" }));

    await updateTask(TASK_UUID, { status: "done" }, { actorType, actorUuid: "acting-identity" });

    expect(mockPrisma.activity.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      targetUuid: TASK_UUID,
      action: "execution_started",
      actorType,
      actorUuid: "acting-identity",
      value: { from: "to_verify", to: "done" },
    }) });
  });

  it("excludes old recipients when an edit mixes old and new mentions", async () => {
    const oldMention = { type: "user", uuid: "old-user", displayName: "Old user" };
    const newMention = { type: "user", uuid: "new-user", displayName: "New user" };
    const oldDescription = "@[Old user](user:old-user)";
    const newDescription = `${oldDescription} @[New user](user:new-user)`;
    mockPrisma.task.findUnique.mockResolvedValue({ description: oldDescription });
    mockPrisma.task.update.mockResolvedValue(rawTaskWithRelations({ description: newDescription }));
    mockMentionService.parseMentions.mockReset()
      .mockReturnValueOnce([oldMention])
      .mockReturnValueOnce([oldMention, newMention]);

    await updateTask(TASK_UUID, { description: newDescription }, { actorType: "user", actorUuid: "editor" });

    await vi.waitFor(() => expect(mockActivityService.createActivity).toHaveBeenCalledTimes(1));
    expect(mockMentionService.createMentions).toHaveBeenCalledWith(expect.objectContaining({
      content: newDescription, excludeMentions: [oldMention], actorType: "user", actorUuid: "editor",
    }));
    expect(mockActivityService.createActivity).toHaveBeenCalledWith(expect.objectContaining({
      action: "mentioned", actorType: "user", actorUuid: "editor",
      value: expect.objectContaining({ mentionedUuid: "new-user" }),
    }));
  });

  it("does not deliver unchanged mentions", async () => {
    const mention = { type: "user", uuid: "old-user", displayName: "Old user" };
    mockPrisma.task.findUnique.mockResolvedValue({ description: "Old description" });
    mockPrisma.task.update.mockResolvedValue(rawTaskWithRelations({ description: "Updated prose" }));
    mockMentionService.parseMentions.mockReset().mockReturnValue([mention]);

    await updateTask(TASK_UUID, { description: "Updated prose" }, { actorType: "user", actorUuid: "editor" });

    expect(mockMentionService.parseMentions).toHaveBeenCalledTimes(2);
    expect(mockMentionService.createMentions).not.toHaveBeenCalled();
    expect(mockActivityService.createActivity).not.toHaveBeenCalled();
  });
});

// ---------- Direct Idea link (link-quick-task-to-idea) ----------

describe("assertValidTaskIdeaLink", () => {
  const IDEA = "idea-linked";

  it("accepts a null / undefined ideaUuid without reading the idea", async () => {
    await expect(assertValidTaskIdeaLink(COMPANY_UUID, { projectUuid: PROJECT_UUID, ideaUuid: null }, viewer)).resolves.toBeUndefined();
    await expect(assertValidTaskIdeaLink(COMPANY_UUID, { projectUuid: PROJECT_UUID, proposalUuid: "p" }, viewer)).resolves.toBeUndefined();
    expect(mockPrisma.idea.findFirst).not.toHaveBeenCalled();
  });

  it("rejects a proposal task", async () => {
    await expect(
      assertValidTaskIdeaLink(COMPANY_UUID, { projectUuid: PROJECT_UUID, proposalUuid: "prop", ideaUuid: IDEA }, viewer),
    ).rejects.toMatchObject({ status: 400, message: "A task linked to a proposal cannot also link to an idea directly" });
    expect(mockPrisma.idea.findFirst).not.toHaveBeenCalled();
  });

  it("rejects a missing or cross-company idea (company-scoped lookup)", async () => {
    mockPrisma.idea.findFirst.mockResolvedValue(null);
    await expect(
      assertValidTaskIdeaLink(COMPANY_UUID, { projectUuid: PROJECT_UUID, ideaUuid: IDEA }, viewer),
    ).rejects.toMatchObject({ status: 404, message: "Idea not found" });
    expect(mockPrisma.idea.findFirst).toHaveBeenCalledWith({
      where: { uuid: IDEA, companyUuid: COMPANY_UUID },
      select: { projectUuid: true, isContainer: true },
    });
  });

  it("rejects a cross-project idea", async () => {
    mockPrisma.idea.findFirst.mockResolvedValue({ projectUuid: "other-project", isContainer: false });
    await expect(
      assertValidTaskIdeaLink(COMPANY_UUID, { projectUuid: PROJECT_UUID, ideaUuid: IDEA }, viewer),
    ).rejects.toMatchObject({ status: 400, message: "Idea must be in the same project as the task" });
  });

  it("rejects a theme (container) idea", async () => {
    mockPrisma.idea.findFirst.mockResolvedValue({ projectUuid: PROJECT_UUID, isContainer: true });
    await expect(
      assertValidTaskIdeaLink(COMPANY_UUID, { projectUuid: PROJECT_UUID, ideaUuid: IDEA }, viewer),
    ).rejects.toMatchObject({ status: 400, message: "Theme ideas cannot have tasks; link a child idea" });
  });

  it.each(["open", "elaborating", "elaborated", "proposal_created", "completed", "closed"])(
    "accepts a same-project native idea regardless of status (%s) and never mutates it",
    async (status) => {
      mockPrisma.idea.findFirst.mockResolvedValue({ projectUuid: PROJECT_UUID, isContainer: false, status });
      await expect(
        assertValidTaskIdeaLink(COMPANY_UUID, { projectUuid: PROJECT_UUID, ideaUuid: IDEA }, viewer),
      ).resolves.toBeUndefined();
      // Status is not part of the check: the select never reads it.
      expect(mockPrisma.idea.findFirst.mock.calls[0][0].select).not.toHaveProperty("status");
    },
  );
});

describe("createTask — direct Idea link", () => {
  it("validates and persists ideaUuid, exposing it on the response", async () => {
    mockPrisma.idea.findFirst.mockResolvedValue({ projectUuid: PROJECT_UUID, isContainer: false });
    mockPrisma.task.create.mockResolvedValue(rawTask({ ideaUuid: "idea-1" }));

    const result = await createTask({
      companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, title: "Quick", ideaUuid: "idea-1",
      createdByUuid: authContexts.user.actorUuid,
      viewer,
    });

    expect(mockPrisma.idea.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { uuid: "idea-1", companyUuid: COMPANY_UUID },
    }));
    expect(mockPrisma.task.create.mock.calls[0][0].data.ideaUuid).toBe("idea-1");
    expect(mockPrisma.task.create.mock.calls[0][0].select.ideaUuid).toBe(true);
    expect(result.ideaUuid).toBe("idea-1");
  });

  it("defaults ideaUuid to null when not linked", async () => {
    mockPrisma.task.create.mockResolvedValue(rawTask());
    const result = await createTask({
      companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, title: "Plain", createdByUuid: authContexts.user.actorUuid,
    });
    expect(mockPrisma.task.create.mock.calls[0][0].data.ideaUuid).toBeNull();
    expect(result.ideaUuid).toBeNull();
  });

  it("rejects an invalid link before creating anything", async () => {
    mockPrisma.idea.findFirst.mockResolvedValue({ projectUuid: PROJECT_UUID, isContainer: true });
    await expect(createTask({
      companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, title: "Quick", ideaUuid: "theme",
      createdByUuid: authContexts.user.actorUuid,
      viewer,
    })).rejects.toMatchObject({ status: 400 });
    await expect(createTask({
      companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, title: "Mixed", ideaUuid: "idea-1", proposalUuid: "prop",
      createdByUuid: authContexts.user.actorUuid,
      viewer,
    })).rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.task.create).not.toHaveBeenCalled();
  });
});

describe("updateTask — an edit form's save", () => {
  const marked = new Date("2026-12-01T10:00:00.000Z");
  const storedCriteria = [
    { uuid: "c-1", description: " builds ", required: true, status: "passed", devStatus: "pending", markedAt: marked, devMarkedAt: null },
    { uuid: "c-2", description: "works", required: false, status: "pending", devStatus: "pending", markedAt: null, devMarkedAt: null },
  ];
  const loadedCriteria = [
    { uuid: "c-1", description: " builds ", required: true, status: "passed", devStatus: "pending", markedAt: marked.toISOString(), devMarkedAt: null },
    { uuid: "c-2", description: "works", required: false, status: "pending", devStatus: "pending", markedAt: null, devMarkedAt: null },
  ];
  const criteria = [{ description: " works " }];

  beforeEach(() => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ title: "Task", description: null, status: "open" }));
    mockPrisma.task.update.mockResolvedValue(rawTaskWithRelations());
    mockPrisma.task.findUniqueOrThrow.mockResolvedValue(rawTaskWithRelations());
    mockPrisma.acceptanceCriterion.findMany.mockResolvedValue(storedCriteria);
  });

  it("locks the task only, and saves a title and a text that are still as loaded", async () => {
    await updateTask(TASK_UUID, { title: "Mine", description: "My text" }, undefined, undefined, { loaded: { title: "Task", description: "" } });

    // No status and no criteria change, so the project is not locked.
    expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$queryRaw.mock.calls[0][0].join("?")).toMatch(/FROM "Task"[\s\S]*FOR UPDATE/);
    expect(mockPrisma.task.update.mock.calls[0][0].data).toEqual({ title: "Mine", description: "My text" });
  });

  it.each([
    ["title", { title: "Mine" }, { title: "Theirs" }],
    ["text", { description: "My text" }, { description: "Their text" }],
  ])("refuses a new %s when the stored one is not the loaded one", async (_field, data, stored) => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ title: "Task", description: "Text", ...stored }));

    await expect(updateTask(TASK_UUID, data, undefined, undefined, { loaded: { title: "Task", description: "Text" } }))
      .rejects.toMatchObject({ name: "EditConflictError", status: 409 });
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
    expect(mockEventBus.emitChange).not.toHaveBeenCalled();
  });

  it("saves a field the form did not load, and a loaded field the save leaves alone", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ title: "Theirs", description: "Their text" }));

    await updateTask(TASK_UUID, { priority: "high" }, undefined, undefined, { loaded: { title: "Task", description: "Text" } });
    await updateTask(TASK_UUID, { title: "Mine", description: "My text" }, undefined, undefined, { loaded: {} });

    expect(mockPrisma.task.update).toHaveBeenCalledTimes(2);
  });

  it("compares new mentions with the text it locked, without an earlier read", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ description: "locked text" }));
    mockMentionService.parseMentions.mockReturnValue([]);

    await updateTask(TASK_UUID, { description: "My text" }, { actorType: "user", actorUuid: "u1" }, undefined, { loaded: { description: "locked text" } });

    await vi.waitFor(() => expect(mockMentionService.parseMentions).toHaveBeenCalledWith("locked text", Infinity));
    expect(mockPrisma.task.findUnique).not.toHaveBeenCalledWith({ where: { uuid: TASK_UUID }, select: { description: true } });
  });

  it("replaces the criteria with the fields, under the project and task locks", async () => {
    await updateTask(TASK_UUID, { title: "Mine" }, undefined, "open", { criteria, loaded: { criteria: loadedCriteria } });

    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mockPrisma.$queryRaw.mock.calls.map(([sql]) => sql.join("?").match(/FROM "(\w+)"/)![1])).toEqual(["Project", "Task"]);
    expect(mockPrisma.acceptanceCriterion.deleteMany).toHaveBeenCalledWith({ where: { taskUuid: TASK_UUID } });
    expect(mockPrisma.acceptanceCriterion.createMany).toHaveBeenCalledWith({
      data: [{ taskUuid: TASK_UUID, description: "works", required: true, sortOrder: 0 }],
    });
    expect(mockPrisma.task.update.mock.calls[0][0].data).toEqual({ title: "Mine" });
  });

  it("replaces only the criteria without writing the task", async () => {
    await updateTask(TASK_UUID, { title: undefined }, undefined, "open", { criteria });

    expect(mockPrisma.acceptanceCriterion.createMany).toHaveBeenCalled();
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
    expect(mockEventBus.emitChange).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another criterion", [{ ...loadedCriteria[0], uuid: "c-0" }, loadedCriteria[1]]],
    ["a new description", [{ ...loadedCriteria[0], description: "compiles" }, loadedCriteria[1]]],
    ["a new required flag", [loadedCriteria[0], { ...loadedCriteria[1], required: true }]],
    ["a new verification", [{ ...loadedCriteria[0], markedAt: "2026-12-01T09:00:00.000Z" }, loadedCriteria[1]]],
    ["a removed verification", [loadedCriteria[0], { ...loadedCriteria[1], status: "passed" }]],
    ["a new self-check", [loadedCriteria[0], { ...loadedCriteria[1], devStatus: "failed" }]],
    ["a new self-check time", [loadedCriteria[0], { ...loadedCriteria[1], devMarkedAt: marked.toISOString() }]],
    ["fewer criteria", [loadedCriteria[0]]],
    ["one criterion twice", [loadedCriteria[0], loadedCriteria[0]]],
    ["an entry that is no criterion", [loadedCriteria[0], null]],
    ["a text", "c-1,c-2"],
    ["nothing", null],
  ])("refuses new criteria when the stored ones differ from the loaded ones by %s", async (_name, loaded) => {
    await expect(updateTask(TASK_UUID, { title: "Mine" }, undefined, "open", { criteria, loaded: { criteria: loaded as never } }))
      .rejects.toMatchObject({ name: "EditConflictError", status: 409 });

    expect(mockPrisma.acceptanceCriterion.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  it("accepts the loaded criteria in another order, since equal sort orders have none", async () => {
    await updateTask(TASK_UUID, { title: "Mine" }, undefined, "open", { criteria, loaded: { criteria: [loadedCriteria[1], loadedCriteria[0]] } });

    expect(mockPrisma.acceptanceCriterion.createMany).toHaveBeenCalled();
  });

  it("refuses new criteria in the call that marks the task done", async () => {
    await expect(updateTask(TASK_UUID, { status: "done" }, undefined, "to_verify", { criteria }))
      .rejects.toMatchObject({ status: 400 });

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses new criteria when the task left the status the caller read", async () => {
    await expect(updateTask(TASK_UUID, { title: "Mine" }, undefined, "to_verify", { criteria }))
      .rejects.toMatchObject({ status: 409, message: "Task changed during update. Refresh and try again." });

    expect(mockPrisma.acceptanceCriterion.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  it("checks the criteria before it reads or locks anything", async () => {
    await expect(updateTask(TASK_UUID, { title: "Mine" }, undefined, "open", { criteria: [{ description: "  " }] }))
      .rejects.toMatchObject({ status: 400 });

    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["is missing", [null]],
    ["was deleted before the lock", [rawTask(), null]],
  ])("refuses new criteria for a task that %s", async (_name, reads) => {
    mockPrisma.task.findUnique.mockReset();
    for (const read of reads) mockPrisma.task.findUnique.mockResolvedValueOnce(read);

    await expect(updateTask(TASK_UUID, {}, undefined, "open", { criteria })).rejects.toThrow("Task not found");

    expect(mockPrisma.acceptanceCriterion.deleteMany).not.toHaveBeenCalled();
  });
});

describe("updateTask — direct Idea link", () => {
  const actor = { actorType: viewer.type, actorUuid: viewer.actorUuid, auth: viewer };

  it("validates against the current row's project and persists the new link", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ proposalUuid: null }));
    mockPrisma.idea.findFirst.mockResolvedValue({ projectUuid: PROJECT_UUID, isContainer: false });
    mockPrisma.task.update.mockResolvedValue(rawTaskWithRelations({ ideaUuid: "idea-1" }));

    const result = await updateTask(TASK_UUID, { ideaUuid: "idea-1" }, actor);

    expect(mockPrisma.idea.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { uuid: "idea-1", companyUuid: COMPANY_UUID },
    }));
    expect(mockPrisma.task.update.mock.calls[0][0].data).toEqual({ ideaUuid: "idea-1" });
    expect(result.ideaUuid).toBe("idea-1");
  });

  it("rejects linking a proposal task (uses the current row's proposalUuid)", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ proposalUuid: "prop" }));
    await expect(updateTask(TASK_UUID, { ideaUuid: "idea-1" }, actor)).rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  it("rejects a cross-project idea on update", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask());
    mockPrisma.idea.findFirst.mockResolvedValue({ projectUuid: "elsewhere", isContainer: false });
    await expect(updateTask(TASK_UUID, { ideaUuid: "idea-1" }, actor)).rejects.toMatchObject({ status: 400 });
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  it("clears the link with null without an idea lookup", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ ideaUuid: "idea-1" }));
    mockPrisma.task.update.mockResolvedValue(rawTaskWithRelations({ ideaUuid: null }));
    const result = await updateTask(TASK_UUID, { ideaUuid: null });
    expect(mockPrisma.idea.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.task.update.mock.calls[0][0].data).toEqual({ ideaUuid: null });
    expect(result.ideaUuid).toBeNull();
  });

  it("skips validation when ideaUuid is absent from the update", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(null);
    mockPrisma.task.update.mockResolvedValue(rawTaskWithRelations({ title: "x" }));
    await updateTask(TASK_UUID, { title: "x" });
    expect(mockPrisma.idea.findFirst).not.toHaveBeenCalled();
  });
});

describe("preserveIdeaExecution — linked Quick Tasks", () => {
  beforeEach(() => {
    mockPrisma.$queryRaw.mockResolvedValue([{ uuid: "idea-1" }]);
    mockPrisma.idea.findFirst.mockResolvedValue({ uuid: "idea-1", title: "Idea", project: { featureBranchPerIdea: false } });
  });

  it("writes the idea execution_started activity when a linked task starts executing", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ status: "assigned", ideaUuid: "idea-1" }));
    mockPrisma.idea.findMany.mockResolvedValue([{ uuid: "idea-1" }]);
    mockPrisma.task.update.mockResolvedValue(rawTaskWithRelations({ status: "in_progress", ideaUuid: "idea-1" }));

    await updateTask(TASK_UUID, { status: "in_progress" }, { actorType: "agent", actorUuid: "agent-1" });

    expect(mockPrisma.proposal.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.idea.findMany).toHaveBeenCalledWith({
      where: { companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, uuid: { in: ["idea-1"] } },
      select: { uuid: true },
    });
    expect(mockPrisma.activity.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      targetType: "idea", targetUuid: "idea-1", action: "execution_started",
      actorType: "agent", actorUuid: "agent-1",
      value: { taskUuid: TASK_UUID, ideaUuid: "idea-1" },
    })] });
  });

  it("attributes to the post-update link when the same update sets ideaUuid", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ status: "assigned", ideaUuid: null }));
    mockPrisma.idea.findFirst.mockResolvedValue({ projectUuid: PROJECT_UUID, isContainer: false, title: "Idea", project: { featureBranchPerIdea: false } });
    mockPrisma.idea.findMany.mockResolvedValue([{ uuid: "idea-2" }]);
    mockPrisma.task.update.mockResolvedValue(rawTaskWithRelations({ status: "in_progress", ideaUuid: "idea-2" }));

    await updateTask(TASK_UUID, { status: "in_progress", ideaUuid: "idea-2" }, {
      actorType: viewer.type, actorUuid: viewer.actorUuid, auth: viewer,
    });

    expect(mockPrisma.activity.createMany.mock.calls[0][0].data[0]).toMatchObject({
      targetUuid: "idea-2", value: { taskUuid: TASK_UUID, ideaUuid: "idea-2" },
    });
  });

  it("writes nothing for an unlinked Quick Task", async () => {
    mockPrisma.task.findUnique.mockResolvedValue(rawTask({ status: "assigned" }));
    mockPrisma.task.update.mockResolvedValue(rawTaskWithRelations({ status: "in_progress" }));
    await updateTask(TASK_UUID, { status: "in_progress" });
    expect(mockPrisma.idea.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.activity.createMany).not.toHaveBeenCalled();
  });

  it("anchors execution on the linked idea before deleting an executed linked task", async () => {
    const task = rawTask({ status: "done", ideaUuid: "idea-1" });
    mockPrisma.task.findUnique.mockResolvedValue(task);
    mockPrisma.task.delete.mockResolvedValue(task);
    mockPrisma.activity.findMany.mockResolvedValue([]);
    mockPrisma.idea.findMany.mockResolvedValue([{ uuid: "idea-1" }]);

    await deleteTask(TASK_UUID);

    expect(mockPrisma.activity.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      targetType: "idea", targetUuid: "idea-1", action: "execution_started", actorType: "system",
      value: { taskUuid: TASK_UUID, ideaUuid: "idea-1" },
    })] });
    expect(mockPrisma.activity.createMany.mock.invocationCallOrder[0])
      .toBeLessThan(mockPrisma.task.delete.mock.invocationCallOrder[0]);
  });
});

describe("TaskResponse / listTasks — ideaUuid", () => {
  it("listTasks filters by ideaUuid, selects it, and exposes it in the batch response", async () => {
    mockPrisma.task.findMany.mockResolvedValue([rawTaskWithRelations({ uuid: "t1", ideaUuid: "idea-1" })]);
    mockPrisma.task.count.mockResolvedValue(1);

    const { tasks } = await listTasks({
      viewer,
      companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, skip: 0, take: 20, ideaUuid: "idea-1",
    });

    const args = mockPrisma.task.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({ companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, ideaUuid: "idea-1" });
    expect(args.select.ideaUuid).toBe(true);
    expect(mockPrisma.task.count).toHaveBeenCalledWith({ where: args.where });
    expect(tasks[0].ideaUuid).toBe("idea-1");
  });

  it("listTasks without the filter does not constrain ideaUuid", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.task.count.mockResolvedValue(0);
    await listTasks({ viewer, companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID, skip: 0, take: 20 });
    expect(mockPrisma.task.findMany.mock.calls[0][0].where).not.toHaveProperty("ideaUuid");
  });

  it("getTask (single response) exposes ideaUuid", async () => {
    mockPrisma.task.findFirst.mockResolvedValue(rawTaskWithRelations({ ideaUuid: "idea-1" }));
    mockPrisma.comment.count.mockResolvedValue(0);
    const task = await getTask(COMPANY_UUID, TASK_UUID, viewer);
    expect(task?.ideaUuid).toBe("idea-1");
  });

  it("getUnblockedTasks selects ideaUuid", async () => {
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.task.groupBy.mockResolvedValue([]);
    await getUnblockedTasks({ viewer, companyUuid: COMPANY_UUID, projectUuid: PROJECT_UUID });
    expect(mockPrisma.task.findMany.mock.calls[1][0].select.ideaUuid).toBe(true);
  });
});
