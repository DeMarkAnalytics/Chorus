// @vitest-environment jsdom
// The task detail panel shows the board's blocked dialog when a dependency stops a start.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  updateStatus: vi.fn(),
  toastError: vi.fn(),
  force: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: mocks.updateStatus,
  verifyTaskAction: vi.fn(),
  createTaskAction: vi.fn(),
  updateTaskFieldsAction: vi.fn(),
  deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: vi.fn().mockResolvedValue({ success: true, data: [], hasMore: false }),
}));
vi.mock("@/app/(dashboard)/pending/actions", () => ({ getTaskAcceptanceScopeAction: vi.fn() }));
vi.mock("../actions", () => ({ moveTaskToColumnAction: vi.fn(), forceMoveTaskToColumnAction: mocks.force }));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: vi.fn(), selfCheckCriteriaAction: vi.fn(), resetCriterionAction: vi.fn(),
}));
vi.mock("../[taskUuid]/activity-actions", () => ({ getTaskActivitiesAction: vi.fn().mockResolvedValue({ activities: [] }) }));
vi.mock("../[taskUuid]/source-actions", () => ({
  getTaskSourceAction: vi.fn().mockResolvedValue(null),
  getTaskIdeaSourceAction: vi.fn().mockResolvedValue(null),
}));
vi.mock("../[taskUuid]/dependency-actions", () => ({
  getTaskDependenciesAction: vi.fn().mockResolvedValue({ dependsOn: [], dependedBy: [] }),
  addTaskDependencyAction: vi.fn(),
  removeTaskDependencyAction: vi.fn(),
  getProjectTasksForDependencyAction: vi.fn().mockResolvedValue({ tasks: [] }),
}));
vi.mock("../session-actions", () => ({ getTaskSessionsAction: vi.fn().mockResolvedValue({ success: true, data: [] }) }));
vi.mock("../assign-task-modal", () => ({ AssignTaskModal: () => null }));
vi.mock("@/components/unified-comments", () => ({ UnifiedComments: () => null }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/mention-renderer", () => ({ ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { TaskDetailPanel } from "../task-detail-panel";

const task = {
  uuid: "task-1", title: "Blocked work", description: null, status: "assigned", priority: "medium",
  storyPoints: null, proposalUuid: null, ideaUuid: null,
  assignee: { type: "user", uuid: "user-1", name: "Me", assignedAt: null, assignedBy: null },
};
const blockers = [{ hidden: true }, { uuid: "b1", title: "Visible blocker", status: "open", assignee: null, sessionCheckin: null }];
const onClose = vi.fn();

async function startWork() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <TaskDetailPanel task={task} projectUuid="project-1" currentUserUuid="user-1" onClose={onClose} />
    </NextIntlClientProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: en.tasks.startWork }));
}

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  mocks.updateStatus.mockResolvedValue({ success: false, error: "Dependencies not resolved", blocked: true, blockers });
});
afterEach(cleanup);

describe("TaskDetailPanel — start with unresolved dependencies", () => {
  it("lists the blockers, with a neutral line for a hidden one, and stays open", async () => {
    await startWork();
    const dialog = within(await screen.findByRole("dialog", { name: en.tasks.dependencyBlocked }));
    expect(dialog.getByText("Visible blocker")).toBeTruthy();
    expect(dialog.getAllByText(en.tasks.hiddenLinkedTask)).toHaveLength(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: en.common.cancel }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: en.tasks.dependencyBlocked })).toBeNull());
    expect(mocks.force).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("starts the task with the board's forced move", async () => {
    mocks.force.mockResolvedValue({ success: true });
    await startWork();
    await userEvent.click(await screen.findByRole("button", { name: en.tasks.forceMove }));
    expect(mocks.force).toHaveBeenCalledExactlyOnceWith("task-1", "in_progress");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it.each([
    ["is refused", () => Promise.resolve({ success: false, error: "Task changed" })],
    ["can't reach the server", () => Promise.reject(new Error("Failed to fetch"))],
  ])("says so when the forced move %s, and stays open", async (_label, answer) => {
    mocks.force.mockImplementation(answer);
    await startWork();
    await userEvent.click(await screen.findByRole("button", { name: en.tasks.forceMove }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(en.common.genericError));
    expect(screen.getByRole("dialog", { name: en.tasks.dependencyBlocked })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("starts an unblocked task without a dialog", async () => {
    mocks.updateStatus.mockResolvedValue({ success: true });
    await startWork();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(screen.queryByRole("dialog", { name: en.tasks.dependencyBlocked })).toBeNull();
  });
});
