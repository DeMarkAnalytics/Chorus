// src/mcp/__tests__/report-work-open-round.test.ts
// chorus_report_work keeps the report when an open question round refuses its status change.

import { vi, describe, it, expect, beforeEach } from "vitest";

const mockTaskService = vi.hoisted(() => ({
  getTaskByUuid: vi.fn(),
  releaseTask: vi.fn(),
  updateTask: vi.fn(),
  isValidTaskStatusTransition: vi.fn(),
  reportCriteriaSelfCheck: vi.fn(),
  checkAcceptanceCriteriaGate: vi.fn(),
}));

const mockIdeaService = vi.hoisted(() => ({ getIdeaByUuid: vi.fn(), releaseIdea: vi.fn() }));
const mockActivityService = vi.hoisted(() => ({ createActivity: vi.fn() }));
const mockCommentService = vi.hoisted(() => ({ createComment: vi.fn() }));
const mockSessionService = vi.hoisted(() => ({ getSession: vi.fn(), heartbeatSession: vi.fn() }));
const mockPrisma = vi.hoisted(() => ({ prisma: { agentInstance: { findFirst: vi.fn() } } }));

vi.mock("@/lib/prisma", () => mockPrisma);
vi.mock("@/services/task.service", () => mockTaskService);
vi.mock("@/services/idea.service", () => mockIdeaService);
vi.mock("@/services/activity.service", () => mockActivityService);
vi.mock("@/services/comment.service", () => mockCommentService);
vi.mock("@/services/session.service", () => mockSessionService);
vi.mock("@/services/project.service", () => ({ projectExists: vi.fn() }));
vi.mock("@/services/proposal.service", () => ({}));
vi.mock("@/services/document.service", () => ({}));
vi.mock("@/services/elaboration.service", () => ({}));
vi.mock("@/services/agent.service", () => ({ getAgentByUuid: vi.fn() }));

type ToolHandler = (params: Record<string, unknown>) => Promise<unknown>;
const toolHandlers: Record<string, ToolHandler> = {};
const fakeMcpServer = {
  registerTool: (name: string, _meta: unknown, handler: ToolHandler) => {
    toolHandlers[name] = handler;
  },
};

import type { AgentAuthContext } from "@/types/auth";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { ApiError } from "@/lib/api-handler";
import { OpenQuestionRoundError } from "@/services/question-round-gate";

const COMPANY = "company-1";
const AGENT = "agent-acting";
const TASK = "task-1";

const AUTH: AgentAuthContext = {
  type: "agent",
  companyUuid: COMPANY,
  actorUuid: AGENT,
  ownerUuid: "owner-1",
  roles: ["developer"],
  permissions: ["task:write", "task:admin", "idea:write"],
  agentName: "Test Agent",
};

const ASSIGNEE_ME = { type: "agent", uuid: AGENT };

beforeEach(() => {
  vi.clearAllMocks();
  Object.keys(toolHandlers).forEach((k) => delete toolHandlers[k]);
  registerDeveloperTools(fakeMcpServer as never, AUTH);
  mockTaskService.updateTask.mockResolvedValue({ uuid: TASK, status: "to_verify" });
  mockActivityService.createActivity.mockResolvedValue({ uuid: "activity-1" });
  mockCommentService.createComment.mockResolvedValue({ uuid: "comment-1" });
  mockPrisma.prisma.agentInstance.findFirst.mockResolvedValue(null);
});

describe("chorus_report_work — status refused by an open question round", () => {
  beforeEach(() => {
    mockTaskService.getTaskByUuid.mockResolvedValue({
      uuid: TASK,
      status: "in_progress",
      projectUuid: "project-1",
      assigneeType: ASSIGNEE_ME.type,
      assigneeUuid: ASSIGNEE_ME.uuid,
    });
    mockTaskService.isValidTaskStatusTransition.mockReturnValue(true);
  });

  it("saves the report and returns the structured OPEN_QUESTION_ROUND error", async () => {
    const refusal = new OpenQuestionRoundError("round-9", "task", TASK, 9);
    mockTaskService.updateTask.mockRejectedValue(refusal);

    const result = (await toolHandlers["chorus_report_work"]({
      taskUuid: TASK, report: "all done", status: "to_verify",
    })) as { isError?: boolean; content: Array<{ text: string }> };

    expect(mockCommentService.createComment).toHaveBeenCalledWith(
      expect.objectContaining({ targetUuid: TASK, content: "all done" }),
    );
    expect(mockActivityService.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({ value: { report: "all done", statusUpdated: null } }),
    );
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({
      error: { code: "OPEN_QUESTION_ROUND", message: refusal.message, roundUuid: "round-9" },
      reportSaved: true,
    });
  });

  it("saves the report when the task was closed meanwhile", async () => {
    mockTaskService.updateTask.mockRejectedValue(new ApiError("CONFLICT", "Task changed during update", 409));

    const result = (await toolHandlers["chorus_report_work"]({
      taskUuid: TASK, report: "all done", status: "to_verify",
    })) as { isError?: boolean; content: Array<{ text: string }> };

    expect(mockCommentService.createComment).toHaveBeenCalledWith(expect.objectContaining({ content: "all done" }));
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({
      error: { code: "CONFLICT", message: "Task changed during update" },
      reportSaved: true,
    });
  });

  it("still throws other update failures before saving anything", async () => {
    mockTaskService.updateTask.mockRejectedValue(new Error("db down"));

    await expect(
      toolHandlers["chorus_report_work"]({ taskUuid: TASK, report: "x", status: "to_verify" }),
    ).rejects.toThrow("db down");
    expect(mockCommentService.createComment).not.toHaveBeenCalled();
  });
});
