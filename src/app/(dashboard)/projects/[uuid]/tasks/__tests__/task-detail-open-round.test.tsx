// @vitest-environment jsdom
//
// Task detail: the Questions section mounts, and Submit for verify is disabled with a tooltip while a round is open.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  createTask: vi.fn(),
  updateFields: vi.fn(),
  ideaOptions: vi.fn(),
  ideaSource: vi.fn(),
  proposalSource: vi.fn(),
  refresh: vi.fn(),
}));

const rounds = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({
  getQuestionRoundsAction: rounds.get,
  answerQuestionRoundAction: vi.fn(), resolveQuestionRoundAction: vi.fn(), withdrawQuestionRoundAction: vi.fn(),
}));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: vi.fn(),
  createTaskAction: mocks.createTask,
  updateTaskFieldsAction: mocks.updateFields,
  deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: mocks.ideaOptions,
}));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: vi.fn(), selfCheckCriteriaAction: vi.fn(), resetCriterionAction: vi.fn(),
}));
vi.mock("../[taskUuid]/activity-actions", () => ({ getTaskActivitiesAction: vi.fn().mockResolvedValue({ activities: [] }) }));
vi.mock("../[taskUuid]/source-actions", () => ({
  getTaskSourceAction: mocks.proposalSource,
  getTaskIdeaSourceAction: mocks.ideaSource,
}));
vi.mock("../[taskUuid]/dependency-actions", () => ({
  getTaskDependenciesAction: vi.fn().mockResolvedValue({ dependsOn: [], dependedBy: [] }),
  addTaskDependencyAction: vi.fn(),
  removeTaskDependencyAction: vi.fn(),
  getProjectTasksForDependencyAction: vi.fn().mockResolvedValue({ tasks: [] }),
}));
vi.mock("../session-actions", () => ({ getTaskSessionsAction: vi.fn().mockResolvedValue({ success: true, data: [] }) }));
vi.mock("../assign-task-modal", () => ({ AssignTaskModal: () => null }));
const commentCountReport = vi.hoisted(() => ({ value: 2 as number | null }));
vi.mock("@/components/unified-comments", () => ({
  UnifiedComments: ({ onCountChange }: { onCountChange?: (n: number) => void }) => {
    React.useEffect(() => {
      if (commentCountReport.value !== null) onCountChange?.(commentCountReport.value);
    }, [onCountChange]);
    return <div data-testid="comments" />;
  },
}));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/mention-renderer", () => ({ ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { TaskDetailPanel } from "../task-detail-panel";

const task = {
  uuid: "task-1", title: "Interview task", description: "Body text", status: "in_progress", priority: "medium",
  storyPoints: null, proposalUuid: null as string | null, ideaUuid: null as string | null, acceptanceCriteriaItems: [],
  assignee: { type: "user", uuid: "user-1", name: "Me", assignedAt: null, assignedBy: null },
};

const pendingRound = {
  uuid: "round-uuid", targetType: "task", targetUuid: "task-1", roundNumber: 4, status: "pending_answers", isAppended: false,
  createdBy: { type: "agent", uuid: "agent-1" }, addressees: [], validatedAt: null, resolvedAt: null, resolvedByUuid: null,
  withdrawnAt: null, createdAt: "2026-12-10T00:00:00Z",
  questions: [{ uuid: "q", questionId: "q1", text: "Which levels?", category: "scope", required: true,
    options: [{ id: "a", label: "Three" }, { id: "b", label: "Two" }], answer: null, issue: null }],
};

function state(open: boolean) {
  return { success: true, data: {
    rounds: open ? [pendingRound] : [], open, pendingRoundUuid: open ? pendingRound.uuid : null, viewer: { type: "user", uuid: "user-1" },
  } };
}

function renderPanel() {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <TaskDetailPanel task={task} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} />
    </NextIntlClientProvider>,
  );
}

const submitButton = () => screen.getByRole("button", { name: en.tasks.submitForReview });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ideaOptions.mockResolvedValue({ success: true, data: [] });
});
afterEach(cleanup);

describe("TaskDetailPanel with question rounds", () => {
  it("mounts the Questions panel and disables Submit for verify with a tooltip naming the round", async () => {
    rounds.get.mockResolvedValue(state(true));
    renderPanel();
    expect(await screen.findByTestId("question-rounds-section")).toBeTruthy();
    expect(rounds.get).toHaveBeenCalledWith("task", "task-1");
    expect(screen.getByText("Which levels?")).toBeTruthy();
    await waitFor(() => expect((submitButton() as HTMLButtonElement).disabled).toBe(true));
    const message = en.questions.submitBlocked.replace("{number}", "4");
    expect(screen.getByTestId("open-round-submit-tooltip").getAttribute("aria-label")).toBe(message);
  });

  it("keeps Submit for verify disabled until the first round lookup returns", async () => {
    let finish: (v: unknown) => void = () => {};
    rounds.get.mockReturnValue(new Promise((r) => { finish = r; }));
    renderPanel();
    await waitFor(() => expect(rounds.get).toHaveBeenCalled());
    expect((submitButton() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish(state(false)));
    await waitFor(() => expect((submitButton() as HTMLButtonElement).disabled).toBe(false));
  });

  it("disables Submit again on a task switch until the new task's lookup returns", async () => {
    rounds.get.mockResolvedValueOnce(state(false));
    const view = renderPanel();
    await waitFor(() => expect((submitButton() as HTMLButtonElement).disabled).toBe(false));

    let finish: (v: unknown) => void = () => {};
    rounds.get.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    view.rerender(
      <NextIntlClientProvider locale="en" messages={en}>
        <TaskDetailPanel task={{ ...task, uuid: "task-2" }} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} />
      </NextIntlClientProvider>,
    );
    expect((submitButton() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish(state(false)));
    await waitFor(() => expect((submitButton() as HTMLButtonElement).disabled).toBe(false));
  });

  it("keeps Submit for verify enabled, with no Questions section, when no round exists", async () => {
    rounds.get.mockResolvedValue(state(false));
    renderPanel();
    await waitFor(() => expect((submitButton() as HTMLButtonElement).disabled).toBe(false));
    expect(rounds.get).toHaveBeenCalled();
    expect(screen.queryByTestId("question-rounds-section")).toBeNull();
    expect(screen.queryByTestId("open-round-submit-tooltip")).toBeNull();
  });
});
