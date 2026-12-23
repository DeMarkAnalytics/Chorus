// @vitest-environment jsdom
// Reopen in the task detail panel uses the same server action as dragging a card to To Do.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  updateStatus: vi.fn(),
  toastError: vi.fn(),
  move: vi.fn(),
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
vi.mock("../actions", () => ({ moveTaskToColumnAction: mocks.move }));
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
  uuid: "task-1", title: "Finished work", description: null, status: "done", priority: "medium",
  storyPoints: null, proposalUuid: null, ideaUuid: null, assignee: null,
};
const onClose = vi.fn();
const onReopenRefused = vi.fn();
function renderPanel(status: string) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <TaskDetailPanel task={{ ...task, status }} projectUuid="project-1" currentUserUuid="user-1" onClose={onClose} onReopenRefused={onReopenRefused} />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

describe("TaskDetailPanel — Reopen", () => {
  it("moves a done task to To Do through the board action", async () => {
    mocks.move.mockResolvedValue({ success: true });
    renderPanel("done");
    await userEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith("task-1", "todo", "project-1", "done");
    expect(mocks.updateStatus).not.toHaveBeenCalled();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(onReopenRefused).not.toHaveBeenCalled();
  });

  it("keeps typed edits when a server refresh delivers the same task", async () => {
    const criteria = () => [{ uuid: "ac", description: "Works", required: true, devStatus: "pending", devEvidence: null, status: "pending", evidence: null, sortOrder: 0 }];
    const panel = () => (
      <NextIntlClientProvider locale="en" messages={en}>
        <TaskDetailPanel task={{ ...task, acceptanceCriteriaItems: criteria() }} projectUuid="project-1" currentUserUuid="user-1" onClose={onClose} />
      </NextIntlClientProvider>
    );
    const { rerender } = render(panel());
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.type(screen.getByDisplayValue("Finished work"), " typed");
    rerender(panel());
    expect(screen.getByDisplayValue("Finished work typed")).toBeTruthy();
  });

  it.each(["statusChanged", "designTaskStaysFinished"] as const)("keeps the panel open, explains the refusal (%s) and refreshes", async (reason) => {
    mocks.move.mockResolvedValue({ success: false, error: "Failed to move task", reason });
    renderPanel("done");
    await userEvent.click(screen.getByRole("button", { name: "Reopen" }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(en.tasks[reason]));
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(onReopenRefused).toHaveBeenCalledOnce();
  });

  it.each(["closed", "open", "assigned", "in_progress", "to_verify"])("offers no Reopen on a %s task", (status) => {
    renderPanel(status);
    expect(screen.getByText("Finished work")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
  });
});
