// @vitest-environment jsdom
// Reopen in the task detail panel uses the same server action as dragging a card to To Do.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  updateStatus: vi.fn(),
  toastError: vi.fn(),
  move: vi.fn(),
  refresh: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: mocks.updateStatus,
  verifyTaskAction: vi.fn(),
  createTaskAction: mocks.create,
  updateTaskFieldsAction: vi.fn(),
  deleteTaskAction: mocks.remove,
  getTaskIdeaOptionsAction: vi.fn().mockResolvedValue({ success: true, data: [], hasMore: false }),
}));
vi.mock("@/app/(dashboard)/pending/actions", () => ({ getTaskAcceptanceScopeAction: vi.fn() }));
vi.mock("../actions", () => ({ moveTaskToColumnAction: mocks.move }));
const pendingList = vi.hoisted(() => ({ refreshAll: vi.fn() }));
vi.mock("@/contexts/pending-count-context", () => ({
  usePendingCount: () => ({ count: 0, generation: 0, refresh: vi.fn(), refreshAll: pendingList.refreshAll }),
}));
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
const onStatusRefused = vi.fn();
function renderPanel(status: string) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <TaskDetailPanel task={{ ...task, status }} projectUuid="project-1" currentUserUuid="user-1" onClose={onClose} onStatusRefused={onStatusRefused} />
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
    expect(onStatusRefused).not.toHaveBeenCalled();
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
    expect(onStatusRefused).toHaveBeenCalledOnce();
  });

  it.each(["closed", "open", "assigned", "in_progress", "to_verify"])("offers no Reopen on a %s task", (status) => {
    renderPanel(status);
    expect(screen.getByText("Finished work")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
  });
});

describe("TaskDetailPanel — a status change and the Pending page", () => {
  /** Clicks Reopen, one of the status changes of the panel. The save stays open until the returned function is called. */
  async function reopenWithOpenSave() {
    let finish: (result: unknown) => void = () => {};
    mocks.move.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const view = renderPanel("done");
    await userEvent.click(screen.getByRole("button", { name: "Reopen" }));
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith("task-1", "todo", "project-1", "done");
    return { view, finish };
  }

  it("has the Pending page read its list again after the change", async () => {
    const { finish } = await reopenWithOpenSave();
    expect(pendingList.refreshAll).not.toHaveBeenCalled();
    await act(async () => finish({ success: true }));
    expect(pendingList.refreshAll).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("reads again, and does not close, when the panel has left the screen by the end of the save", async () => {
    const { view, finish } = await reopenWithOpenSave();
    view.unmount();
    await act(async () => finish({ success: true }));
    expect(pendingList.refreshAll).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("leaves the Pending list alone when the change is refused", async () => {
    const { finish } = await reopenWithOpenSave();
    await act(async () => finish({ success: false, error: "refused" }));
    expect(pendingList.refreshAll).not.toHaveBeenCalled();
  });
});

describe("TaskDetailPanel — a create or a delete that ends after the panel was left", () => {
  /** A save that stays open until `finish` is called. */
  function openSave(action: ReturnType<typeof vi.fn>) {
    let finish: (result: unknown) => void = () => {};
    action.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    return (result: unknown) => act(async () => finish(result));
  }
  async function create() {
    const finish = openSave(mocks.create);
    const view = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <TaskDetailPanel task={null} projectUuid="project-1" currentUserUuid="user-1" onClose={onClose} />
      </NextIntlClientProvider>,
    );
    await userEvent.type(screen.getByLabelText(en.tasks.titleLabel), "New work");
    await userEvent.click(screen.getByRole("button", { name: en.common.create }));
    expect(mocks.create).toHaveBeenCalledOnce();
    return { view, finish: () => finish({ success: true, taskUuid: "task-2" }) };
  }
  async function remove() {
    const finish = openSave(mocks.remove);
    const view = renderPanel("done");
    await userEvent.click(document.querySelector("svg.lucide-trash-2")!.closest("button")!);
    await userEvent.click(await screen.findByRole("button", { name: en.common.delete }));
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("task-1", "project-1");
    return { view, finish: () => finish({ success: true }) };
  }

  it.each([["create", create], ["delete", remove]])("closes the panel after a %s while it is shown", async (_name, save) => {
    const { finish } = await save();
    expect(onClose).not.toHaveBeenCalled();
    await finish();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it.each([["create", create], ["delete", remove]])("does not close after a %s when the panel has left the screen", async (_name, save) => {
    const { view, finish } = await save();
    view.unmount();
    await finish();
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it.each([["create", create], ["delete", remove]])("does not close after a %s when the browser is at another address", async (_name, save) => {
    const { finish } = await save();
    const opened = window.location.pathname;
    window.history.replaceState(null, "", "/pending");
    try {
      await finish();
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, "", opened);
    }
  });
});
