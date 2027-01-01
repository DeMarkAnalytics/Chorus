import { vi, describe, it, expect, beforeEach } from "vitest";

// ===== Module mocks (hoisted) =====

const mockProjectService = vi.hoisted(() => ({
  getProjectByUuid: vi.fn(),
  projectExists: vi.fn(),
}));

const mockTaskService = vi.hoisted(() => ({
  listTasks: vi.fn(),
  getUnblockedTasks: vi.fn(),
  createTaskBatch: vi.fn(),
  getTaskByUuid: vi.fn(),
  updateTask: vi.fn(),
  isValidTaskStatusTransition: vi.fn(),
  addTaskDependency: vi.fn(),
  removeTaskDependency: vi.fn(),
  assertReplacementCriteria: vi.fn(),
  assertValidTaskIdeaLink: vi.fn(),
  TaskUpdateParams: {},
}));

const mockProposalService = vi.hoisted(() => ({
  getProposalByUuid: vi.fn(),
}));

const mockActivityService = vi.hoisted(() => ({
  createActivity: vi.fn(),
}));

const mockSessionService = vi.hoisted(() => ({
  getSession: vi.fn(),
  heartbeatSession: vi.fn(),
}));

const mockPrisma = vi.hoisted(() => ({
  prisma: {
    agent: { update: vi.fn() },
    acceptanceCriterion: {
      createMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    // isAssignmentOwnedByActor → resolveAssigneeAgentUuid reads this for the
    // agent_instance ownership-gate path.
    agentInstance: { findFirst: vi.fn() },
  },
}));

vi.mock("@/services/project.service", () => mockProjectService);
vi.mock("@/services/task.service", () => mockTaskService);
vi.mock("@/services/proposal.service", () => mockProposalService);
vi.mock("@/services/activity.service", () => mockActivityService);
vi.mock("@/services/session.service", () => mockSessionService);
vi.mock("@/lib/prisma", () => mockPrisma);

vi.mock("@/services/idea.service", () => ({}));
vi.mock("@/services/document.service", () => ({}));
const mockComments = vi.hoisted(() => ({ createComment: vi.fn(), resolveProjectUuid: vi.fn() }));
vi.mock("@/services/comment.service", () => mockComments);
vi.mock("@/services/assignment.service", () => ({}));
vi.mock("@/services/notification.service", () => ({}));
vi.mock("@/services/elaboration.service", () => ({}));
vi.mock("@/services/project-group.service", () => ({}));
vi.mock("@/services/mention.service", () => ({}));
vi.mock("@/services/search.service", () => ({}));

// Capture tool handlers via a fake McpServer
type ToolHandler = (params: Record<string, unknown>) => Promise<unknown>;
const toolHandlers: Record<string, ToolHandler> = {};
const toolMetas: Record<string, { inputSchema?: { safeParse: (v: unknown) => { success: boolean; error?: { issues: { message: string; path: PropertyKey[] }[] } } } }> = {};

const fakeMcpServer = {
  registerTool: (name: string, meta: unknown, handler: ToolHandler) => {
    toolHandlers[name] = handler;
    toolMetas[name] = meta as (typeof toolMetas)[string];
  },
};

import type { AgentAuthContext } from "@/types/auth";
import { ApiError } from "@/lib/api-handler";
import { registerPublicTools, PER_TASK_IDEA_UUID_ERROR } from "@/mcp/tools/public";

const AUTH: AgentAuthContext = {
  type: "agent",
  companyUuid: "company-1",
  actorUuid: "agent-1",
  ownerUuid: "owner-1",
  roles: ["developer"],
  permissions: [],
  agentName: "Test Agent",
};

beforeEach(() => {
  vi.clearAllMocks();
  Object.keys(toolHandlers).forEach((k) => delete toolHandlers[k]);
  registerPublicTools(fakeMcpServer as never, AUTH);
});

it.each([true, false])("reports whether the Slack reply hint was used (%s)", async used => {
  const input = { targetType: "task", targetUuid: "task-1", content: "Answer", replyToCommentUuid: "comment-1" };
  const parsed = toolMetas.chorus_add_comment.inputSchema!.safeParse(input);
  expect(parsed).toMatchObject({ success: true, data: input });
  mockComments.createComment.mockResolvedValue({ uuid: "comment-2", replyToCommentUuidUsed: used });
  const result = await toolHandlers.chorus_add_comment(input) as { content: { text: string }[] };
  expect(JSON.parse(result.content[0].text)).toMatchObject({ uuid: "comment-2", replyToCommentUuidUsed: used });
  expect(mockComments.createComment).toHaveBeenCalledWith(expect.objectContaining(input));
});

// ===== chorus_create_tasks =====

describe("chorus_create_tasks", () => {
  const AC = [{ description: "It works", required: true }];

  it("creates a Quick Task (no proposalUuid) and logs activity", async () => {
    mockProjectService.projectExists.mockResolvedValue(true);
    mockTaskService.createTaskBatch.mockResolvedValue([{ uuid: "task-1", title: "Fix bug" }]);

    const result = await toolHandlers["chorus_create_tasks"]({
      projectUuid: "project-1",
      tasks: [{ title: "Fix bug", priority: "high", isDeploy: true, acceptanceCriteriaItems: AC }],
    });

    // The criteria travel with the task, so both are saved in one transaction.
    expect(mockTaskService.createTaskBatch).toHaveBeenCalledWith([
      expect.objectContaining({
        companyUuid: "company-1",
        projectUuid: "project-1",
        title: "Fix bug",
        isDeploy: true,
        proposalUuid: null,
        acceptanceCriteriaItems: [{ description: "It works", required: true }],
      }),
    ]);

    expect(mockActivityService.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "created",
        value: expect.objectContaining({ quickTask: true }),
      }),
    );


    const parsed = JSON.parse((result as { content: { text: string }[] }).content[0].text);
    expect(parsed.tasks).toHaveLength(1);
    expect(parsed.tasks[0].uuid).toBe("task-1");
  });

  it("creates a proposal-linked task and logs activity with proposalUuid", async () => {
    mockProjectService.projectExists.mockResolvedValue(true);
    mockProposalService.getProposalByUuid.mockResolvedValue({ uuid: "prop-1" });
    mockTaskService.createTaskBatch.mockResolvedValue([{ uuid: "task-2", title: "Feature" }]);

    await toolHandlers["chorus_create_tasks"]({
      projectUuid: "project-1",
      proposalUuid: "prop-1",
      tasks: [{ title: "Feature", acceptanceCriteriaItems: AC }],
    });

    expect(mockTaskService.createTaskBatch).toHaveBeenCalledWith([
      expect.objectContaining({ proposalUuid: "prop-1" }),
    ]);

    expect(mockActivityService.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "created",
        value: expect.objectContaining({ proposalUuid: "prop-1" }),
      }),
    );
  });

  it("returns error for nonexistent project", async () => {
    mockProjectService.projectExists.mockResolvedValue(false);

    const result = await toolHandlers["chorus_create_tasks"]({
      projectUuid: "nonexistent",
      tasks: [{ title: "Test", acceptanceCriteriaItems: AC }],
    });

    expect(result).toEqual(expect.objectContaining({ isError: true }));
    expect(mockTaskService.createTaskBatch).not.toHaveBeenCalled();
  });

  it("rejects the whole batch and creates no task when any task lacks acceptance criteria", async () => {
    mockProjectService.projectExists.mockResolvedValue(true);

    const result = await toolHandlers["chorus_create_tasks"]({
      projectUuid: "project-1",
      tasks: [
        { title: "Has AC", acceptanceCriteriaItems: AC },
        { title: "No AC" },
      ],
    });

    expect(result).toEqual(expect.objectContaining({ isError: true }));
    const text = (result as { content: { text: string }[] }).content[0].text;
    expect(text).toContain("No AC");
    expect(mockTaskService.createTaskBatch).not.toHaveBeenCalled();
  });

  it("rejects a task whose acceptance criteria are all blank", async () => {
    mockProjectService.projectExists.mockResolvedValue(true);

    const result = await toolHandlers["chorus_create_tasks"]({
      projectUuid: "project-1",
      tasks: [{ title: "Blank AC", acceptanceCriteriaItems: [{ description: "   " }] }],
    });

    expect(result).toEqual(expect.objectContaining({ isError: true }));
    expect(mockTaskService.createTaskBatch).not.toHaveBeenCalled();
  });
});

// ===== chorus_update_task =====

describe("chorus_update_task", () => {
  const TASK = {
    uuid: "task-1",
    status: "assigned",
    projectUuid: "project-1",
    assigneeType: "agent",
    assigneeUuid: "agent-1",
  };

  it("updates fields without assignee check", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.updateTask.mockResolvedValue({ ...TASK, title: "New title", status: "assigned" });

    const result = await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1",
      title: "New title",
      priority: "high",
    });

    expect(mockTaskService.updateTask).toHaveBeenCalledWith(
      "task-1",
      expect.objectContaining({ title: "New title", priority: "high" }),
      expect.objectContaining({ actorType: "agent" }),
      "assigned",
      { criteria: undefined },
    );

    expect(mockActivityService.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        value: expect.objectContaining({ title: "New title", priority: "high" }),
      }),
    );

    const parsed = JSON.parse((result as { content: { text: string }[] }).content[0].text);
    expect(parsed.uuid).toBe("task-1");
  });

  it.each([true, false])("updates the deploy flag to %s by itself", async (isDeploy) => {
    mockTaskService.getTaskByUuid.mockResolvedValue({ ...TASK, isDeploy: !isDeploy });
    mockTaskService.updateTask.mockResolvedValue({ ...TASK, isDeploy });

    const result = await toolHandlers["chorus_update_task"]({ taskUuid: TASK.uuid, isDeploy });

    expect(mockTaskService.updateTask).toHaveBeenCalledWith(
      TASK.uuid, { isDeploy }, { actorType: "agent", actorUuid: AUTH.actorUuid, auth: AUTH }, TASK.status, { criteria: undefined },
    );
    const parsed = JSON.parse((result as { content: { text: string }[] }).content[0].text);
    expect(parsed).toMatchObject({ uuid: TASK.uuid, isDeploy });
  });

  it("checks assignee for status update", async () => {
    const nonAssigneeTask = { ...TASK, assigneeUuid: "other-agent" };
    mockTaskService.getTaskByUuid.mockResolvedValue(nonAssigneeTask);

    const result = await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1",
      status: "in_progress",
    });

    expect(result).toEqual(expect.objectContaining({ isError: true }));
    expect(mockTaskService.updateTask).not.toHaveBeenCalled();
  });

  it("permits status update on an agent_instance task owned by the acting agent", async () => {
    const instanceTask = { ...TASK, assigneeType: "agent_instance", assigneeUuid: "inst-1" };
    mockTaskService.getTaskByUuid.mockResolvedValue(instanceTask);
    // The instance resolves to the acting agent (agent-1).
    mockPrisma.prisma.agentInstance.findFirst.mockResolvedValue({ agentUuid: "agent-1" });
    mockTaskService.isValidTaskStatusTransition.mockReturnValue(true);
    mockTaskService.updateTask.mockResolvedValue({ ...instanceTask, status: "in_progress" });

    const result = await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1",
      status: "in_progress",
    });

    expect(result).not.toEqual(expect.objectContaining({ isError: true }));
    expect(mockTaskService.updateTask).toHaveBeenCalled();
    const updateArgs = mockTaskService.updateTask.mock.calls[0];
    expect(updateArgs[0]).toBe("task-1");
    expect(updateArgs[1]).toEqual(expect.objectContaining({ status: "in_progress" }));
    expect(mockPrisma.prisma.agentInstance.findFirst).toHaveBeenCalledWith({
      where: { uuid: "inst-1", companyUuid: "company-1" },
      select: { agentUuid: true },
    });
  });

  it("rejects status update on an agent_instance task owned by a DIFFERENT agent", async () => {
    const instanceTask = { ...TASK, assigneeType: "agent_instance", assigneeUuid: "inst-2" };
    mockTaskService.getTaskByUuid.mockResolvedValue(instanceTask);
    mockPrisma.prisma.agentInstance.findFirst.mockResolvedValue({ agentUuid: "other-agent" });

    const result = await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1",
      status: "in_progress",
    });

    expect(result).toEqual(expect.objectContaining({ isError: true }));
    expect(mockTaskService.updateTask).not.toHaveBeenCalled();
  });

  it("merges status + field changes into one activity", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.isValidTaskStatusTransition.mockReturnValue(true);
    mockTaskService.updateTask.mockResolvedValue({ ...TASK, status: "in_progress" });

    await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1",
      status: "in_progress",
      title: "Updated title",
      priority: "low",
    });

    expect(mockActivityService.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "status_changed",
        value: expect.objectContaining({
          status: "in_progress",
          title: "Updated title",
          priority: "low",
        }),
      }),
    );
  });

  it("manages dependencies via addDependsOn/removeDependsOn", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);

    await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1",
      addDependsOn: ["dep-1", "dep-2"],
      removeDependsOn: ["dep-3"],
    });

    expect(mockTaskService.addTaskDependency).toHaveBeenCalledTimes(2);
    expect(mockTaskService.addTaskDependency).toHaveBeenCalledWith("company-1", "task-1", "dep-1");
    expect(mockTaskService.addTaskDependency).toHaveBeenCalledWith("company-1", "task-1", "dep-2");
    expect(mockTaskService.removeTaskDependency).toHaveBeenCalledTimes(1);
    expect(mockTaskService.removeTaskDependency).toHaveBeenCalledWith("company-1", "task-1", "dep-3");
  });

  it("returns error for nonexistent task", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(null);

    const result = await toolHandlers["chorus_update_task"]({
      taskUuid: "nonexistent",
      title: "Nope",
    });

    expect(result).toEqual(expect.objectContaining({ isError: true }));
  });

  it("replaces acceptance criteria in the same save as the fields and the status", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.isValidTaskStatusTransition.mockReturnValue(true);
    mockTaskService.updateTask.mockResolvedValue({ ...TASK, status: "in_progress" });
    const acceptanceCriteriaItems = [{ description: "  new crit  ", required: false }, { description: "   " }];

    await toolHandlers["chorus_update_task"]({ taskUuid: "task-1", title: "New title", status: "in_progress", acceptanceCriteriaItems });

    expect(mockTaskService.updateTask).toHaveBeenCalledTimes(1);
    expect(mockTaskService.updateTask).toHaveBeenCalledWith(
      "task-1",
      { title: "New title", status: "in_progress" },
      { actorType: "agent", actorUuid: "agent-1", auth: AUTH },
      "assigned",
      { criteria: acceptanceCriteriaItems },
    );
    expect(mockActivityService.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "status_changed",
        value: expect.objectContaining({ acceptanceCriteriaReplaced: true }),
      }),
    );
  });

  it("replaces acceptance criteria by themselves", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.updateTask.mockResolvedValue(TASK);

    await toolHandlers["chorus_update_task"]({ taskUuid: "task-1", acceptanceCriteriaItems: [{ description: "works" }] });

    expect(mockTaskService.updateTask).toHaveBeenCalledWith(
      "task-1", {}, expect.objectContaining({ actorType: "agent" }), "assigned", { criteria: [{ description: "works" }] },
    );
    expect(mockActivityService.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({ action: "updated", value: { acceptanceCriteriaReplaced: true } }),
    );
  });

  it.each(["getSession", "heartbeatSession"] as const)("continues a saved update when %s fails", async (method) => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.updateTask.mockResolvedValue(TASK);
    if (method === "getSession") {
      mockSessionService.getSession.mockRejectedValueOnce(new Error("session unavailable"));
    } else {
      mockSessionService.getSession.mockResolvedValueOnce({ name: "Worker", agentUuid: AUTH.actorUuid });
      mockSessionService.heartbeatSession.mockRejectedValueOnce(new Error("session unavailable"));
    }

    const result = await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1", title: "New title", sessionUuid: "session-1", addDependsOn: ["dep-1"],
    });

    expect(result).toEqual({ content: [{
      type: "text",
      text: JSON.stringify({ uuid: TASK.uuid, status: TASK.status, warnings: ["Could not refresh task update session."] }, null, 2),
    }] });
    expect(mockTaskService.addTaskDependency).toHaveBeenCalledWith("company-1", "task-1", "dep-1");
    expect(mockActivityService.createActivity).toHaveBeenCalledOnce();
    const [activity] = mockActivityService.createActivity.mock.calls[0];
    if (method === "heartbeatSession") {
      expect(activity).toMatchObject({ sessionUuid: "session-1", sessionName: "Worker" });
    } else {
      expect(activity).not.toHaveProperty("sessionUuid");
    }
  });

  it("changes no dependency and logs no activity when the save is refused", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.updateTask.mockRejectedValue(new ApiError("CONFLICT", "Task changed during update. Refresh and try again.", 409));

    const result = await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1", title: "New title", acceptanceCriteriaItems: [{ description: "works" }],
      addDependsOn: ["dep-1"], removeDependsOn: ["dep-2"], sessionUuid: "session-1",
    });

    expect(result).toEqual({ content: [{ type: "text", text: "Task changed during update. Refresh and try again." }], isError: true });
    expect(mockTaskService.addTaskDependency).not.toHaveBeenCalled();
    expect(mockTaskService.removeTaskDependency).not.toHaveBeenCalled();
    expect(mockSessionService.getSession).not.toHaveBeenCalled();
    expect(mockActivityService.createActivity).not.toHaveBeenCalled();
  });

  it("rejects empty/all-blank acceptance criteria and touches no AC rows", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);

    const result = await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1",
      acceptanceCriteriaItems: [],
    });

    expect(result).toEqual(expect.objectContaining({ isError: true }));
    expect(mockTaskService.updateTask).not.toHaveBeenCalled();
  });

  it("refuses criteria the service refuses, before any field of the call is saved", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.assertReplacementCriteria.mockRejectedValueOnce(new ApiError("BAD_REQUEST", "Too long", 400));
    const call = () => toolHandlers["chorus_update_task"]({ taskUuid: "task-1", title: "New title", acceptanceCriteriaItems: [{ description: "works" }] });

    expect(await call()).toEqual({ content: [{ type: "text", text: "Too long" }], isError: true });
    expect(mockTaskService.assertReplacementCriteria).toHaveBeenCalledWith("company-1", "task-1", [{ description: "works" }]);

    // Another failure of the check is not turned into a refusal.
    mockTaskService.assertReplacementCriteria.mockRejectedValueOnce(new Error("database is down"));
    await expect(call()).rejects.toThrow("database is down");

    expect(mockTaskService.updateTask).not.toHaveBeenCalled();
  });

  it("does not touch acceptance criteria during a status-only transition", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.isValidTaskStatusTransition.mockReturnValue(true);
    mockTaskService.updateTask.mockResolvedValue({ ...TASK, status: "in_progress" });

    await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1",
      status: "in_progress",
    });

    expect(mockTaskService.updateTask.mock.calls[0][4]).toEqual({ criteria: undefined });
  });

  it("does not touch acceptance criteria during dependency-only edits", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);

    await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1",
      addDependsOn: ["dep-1"],
    });

    expect(mockTaskService.addTaskDependency).toHaveBeenCalledWith("company-1", "task-1", "dep-1");
    expect(mockTaskService.updateTask).not.toHaveBeenCalled();
  });
});

// ===== Direct Idea link (link-quick-task-to-idea D3) =====

describe("chorus_create_tasks — ideaUuid", () => {
  const AC = [{ description: "It works", required: true }];

  it("applies a top-level ideaUuid to every task and records it in activity", async () => {
    mockProjectService.projectExists.mockResolvedValue(true);
    mockTaskService.assertValidTaskIdeaLink.mockResolvedValue(undefined);
    mockTaskService.createTaskBatch.mockResolvedValue([{ uuid: "task-1", title: "A" }, { uuid: "task-2", title: "B" }]);

    const result = await toolHandlers["chorus_create_tasks"]({
      projectUuid: "project-1",
      ideaUuid: "idea-1",
      tasks: [
        { title: "A", acceptanceCriteriaItems: AC },
        { title: "B", acceptanceCriteriaItems: AC },
      ],
    });

    expect(result).not.toEqual(expect.objectContaining({ isError: true }));
    expect(mockTaskService.assertValidTaskIdeaLink).toHaveBeenCalledWith("company-1", {
      projectUuid: "project-1", proposalUuid: undefined, ideaUuid: "idea-1",
    }, AUTH);
    expect(mockTaskService.createTaskBatch).toHaveBeenCalledTimes(1);
    expect(mockTaskService.createTaskBatch.mock.calls[0][0]).toEqual([
      expect.objectContaining({ title: "A", ideaUuid: "idea-1", proposalUuid: null }),
      expect.objectContaining({ title: "B", ideaUuid: "idea-1", proposalUuid: null }),
    ]);
    expect(mockActivityService.createActivity).toHaveBeenCalledTimes(2);
    for (const call of mockActivityService.createActivity.mock.calls) {
      expect(call[0].value).toEqual(expect.objectContaining({ quickTask: true, ideaUuid: "idea-1" }));
    }
  });

  it("passes ideaUuid null and skips validation when omitted", async () => {
    mockProjectService.projectExists.mockResolvedValue(true);
    mockTaskService.createTaskBatch.mockResolvedValue([{ uuid: "task-1", title: "A" }]);

    await toolHandlers["chorus_create_tasks"]({
      projectUuid: "project-1",
      tasks: [{ title: "A", acceptanceCriteriaItems: AC }],
    });

    expect(mockTaskService.assertValidTaskIdeaLink).not.toHaveBeenCalled();
    expect(mockTaskService.createTaskBatch).toHaveBeenCalledWith([expect.objectContaining({ ideaUuid: null })]);
    expect(mockActivityService.createActivity.mock.calls[0][0].value).not.toHaveProperty("ideaUuid");
  });

  it("rejects ideaUuid combined with proposalUuid and creates nothing", async () => {
    mockProjectService.projectExists.mockResolvedValue(true);
    mockProposalService.getProposalByUuid.mockResolvedValue({ uuid: "prop-1" });
    mockTaskService.assertValidTaskIdeaLink.mockRejectedValue(
      new ApiError("BAD_REQUEST", "A task linked to a proposal cannot also link to an idea directly", 400),
    );

    const result = await toolHandlers["chorus_create_tasks"]({
      projectUuid: "project-1",
      proposalUuid: "prop-1",
      ideaUuid: "idea-1",
      tasks: [{ title: "A", acceptanceCriteriaItems: AC }],
    }) as { isError?: boolean; content: { text: string }[] };

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("cannot also link to an idea");
    expect(mockTaskService.assertValidTaskIdeaLink).toHaveBeenCalledWith("company-1", {
      projectUuid: "project-1", proposalUuid: "prop-1", ideaUuid: "idea-1",
    }, AUTH);
    expect(mockTaskService.createTaskBatch).not.toHaveBeenCalled();
  });

  it("rejects an invalid idea link (e.g. theme idea) before creating any task", async () => {
    mockProjectService.projectExists.mockResolvedValue(true);
    mockTaskService.assertValidTaskIdeaLink.mockRejectedValue(
      new ApiError("BAD_REQUEST", "Theme ideas cannot have tasks; link a child idea", 400),
    );

    const result = await toolHandlers["chorus_create_tasks"]({
      projectUuid: "project-1",
      ideaUuid: "theme-1",
      tasks: [{ title: "A", acceptanceCriteriaItems: AC }],
    }) as { isError?: boolean; content: { text: string }[] };

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Theme ideas");
    expect(mockTaskService.createTaskBatch).not.toHaveBeenCalled();
  });
});

describe("chorus_create_tasks — per-task ideaUuid", () => {
  const AC = [{ description: "It works", required: true }];
  const schema = () => toolMetas["chorus_create_tasks"].inputSchema!;

  it("rejects ideaUuid inside tasks[] with an error pointing to the top-level field", () => {
    const parsed = schema().safeParse({
      projectUuid: "project-1",
      tasks: [{ title: "A", acceptanceCriteriaItems: AC, ideaUuid: "idea-1" }],
    });

    expect(parsed.success).toBe(false);
    const issue = parsed.error!.issues.find((i) => i.path.join(".") === "tasks.0.ideaUuid");
    expect(issue?.message).toBe(PER_TASK_IDEA_UUID_ERROR);
    expect(issue?.message).toContain("top-level ideaUuid");
  });

  it("still accepts the top-level ideaUuid and tasks without a per-task ideaUuid", () => {
    const parsed = schema().safeParse({
      projectUuid: "project-1",
      ideaUuid: "idea-1",
      tasks: [{ title: "A", acceptanceCriteriaItems: AC }],
    });

    expect(parsed.success).toBe(true);
  });
});

describe("chorus_update_task — ideaUuid", () => {
  const TASK = {
    uuid: "task-1",
    status: "assigned",
    projectUuid: "project-1",
    assigneeType: "agent",
    assigneeUuid: "agent-1",
  };

  it.each([
    ["sets", "idea-1", "idea-1"],
    ["changes", "idea-2", "idea-2"],
    ["clears", null, null],
  ])("%s the link as a field update and logs activity", async (_label, input, expected) => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.updateTask.mockResolvedValue(TASK);

    const result = await toolHandlers["chorus_update_task"]({ taskUuid: "task-1", ideaUuid: input });

    expect(result).not.toEqual(expect.objectContaining({ isError: true }));
    expect(mockTaskService.updateTask).toHaveBeenCalledWith(
      "task-1",
      { ideaUuid: expected },
      { actorType: "agent", actorUuid: "agent-1", auth: AUTH },
      "assigned",
      { criteria: undefined },
    );
    expect(mockActivityService.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({ action: "updated", value: { ideaUuid: expected } }),
    );
  });

  it("does not touch the link when ideaUuid is omitted", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.updateTask.mockResolvedValue(TASK);

    await toolHandlers["chorus_update_task"]({ taskUuid: "task-1", title: "New" });

    expect(mockTaskService.updateTask.mock.calls[0][1]).not.toHaveProperty("ideaUuid");
  });

  it("returns isError and logs no activity when the service rejects the link", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.updateTask.mockRejectedValue(
      new ApiError("BAD_REQUEST", "Idea must be in the same project as the task", 400),
    );

    const result = await toolHandlers["chorus_update_task"]({
      taskUuid: "task-1",
      ideaUuid: "other-project-idea",
    }) as { isError?: boolean; content: { text: string }[] };

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("Idea must be in the same project as the task");
    expect(mockActivityService.createActivity).not.toHaveBeenCalled();
  });

  it("rethrows non-ApiError failures", async () => {
    mockTaskService.getTaskByUuid.mockResolvedValue(TASK);
    mockTaskService.updateTask.mockRejectedValue(new Error("db down"));

    await expect(
      toolHandlers["chorus_update_task"]({ taskUuid: "task-1", ideaUuid: "idea-1" }),
    ).rejects.toThrow("db down");
  });
});

describe("chorus_list_tasks — ideaUuid filter", () => {
  it("passes ideaUuid through to listTasks", async () => {
    mockProjectService.getProjectByUuid.mockResolvedValue({ uuid: "project-1" });
    mockTaskService.listTasks.mockResolvedValue({ tasks: [], total: 0 });

    const result = await toolHandlers["chorus_list_tasks"]({ projectUuid: "project-1", ideaUuid: "idea-1" });

    expect(result).not.toEqual(expect.objectContaining({ isError: true }));
    expect(mockTaskService.listTasks).toHaveBeenCalledWith(
      expect.objectContaining({ companyUuid: "company-1", projectUuid: "project-1", ideaUuid: "idea-1" }),
    );
  });
});

describe("chorus_update_task — session activity", () => {
  it.each([
    ["records activity on the agent's own session", AUTH.actorUuid, 1],
    ["leaves another agent's session alone", "agent-other", 0],
  ])("%s", async (_name, agentUuid, calls) => {
    mockTaskService.getTaskByUuid.mockResolvedValue({ uuid: "task-1", status: "in_progress", projectUuid: "project-1", assigneeType: "agent", assigneeUuid: AUTH.actorUuid });
    mockTaskService.updateTask.mockResolvedValue({ uuid: "task-1", status: "in_progress" });
    mockSessionService.getSession.mockResolvedValue({ uuid: "session-1", name: "worker", agentUuid });

    const result = await toolHandlers["chorus_update_task"]({ taskUuid: "task-1", title: "New", sessionUuid: "session-1" });

    expect((result as { isError?: boolean }).isError).toBeFalsy();
    expect(mockSessionService.heartbeatSession.mock.calls).toEqual(calls ? [["company-1", "session-1"]] : []);
  });
});
