// @vitest-environment jsdom
//
// Task detail panel — "Mark as verified" opens the shared VerifyTaskDialog with
// the AcceptanceScope (add-pending-actions-view D7) instead of verifying in one
// click. Confirm goes through the AC-gated verifyTaskAction (the same server
// path as the Pending inline verify).
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  updateStatus: vi.fn(),
  verify: vi.fn(),
  loadScope: vi.fn(),
  refresh: vi.fn(),
  mark: vi.fn(),
  reset: vi.fn(),
  toastError: vi.fn(),
  refreshPending: vi.fn(),
}));

vi.mock("@/contexts/pending-count-context", () => ({
  usePendingCount: () => ({ count: 0, generation: 0, refresh: vi.fn(), refreshAll: mocks.refreshPending }),
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: mocks.updateStatus,
  verifyTaskAction: mocks.verify,
  createTaskAction: vi.fn(),
  updateTaskFieldsAction: vi.fn(),
  deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: vi.fn().mockResolvedValue({ success: true, data: [], hasMore: false }),
}));
vi.mock("@/app/(dashboard)/pending/actions", () => ({ getTaskAcceptanceScopeAction: mocks.loadScope }));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: mocks.mark, selfCheckCriteriaAction: vi.fn(), resetCriterionAction: mocks.reset,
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

const criterion = (uuid: string, required: boolean, status: string) => ({
  uuid, description: `AC ${uuid}`, required, devStatus: "passed", devEvidence: null, status, evidence: null, sortOrder: 0,
});

const toVerifyTask = {
  uuid: "task-1",
  title: "Ship badge",
  description: null,
  status: "to_verify",
  priority: "medium",
  storyPoints: null,
  proposalUuid: null as string | null,
  ideaUuid: null as string | null,
  acceptanceCriteriaItems: [criterion("a", true, "passed"), criterion("b", true, "pending"), criterion("c", false, "pending")],
  assignee: null,
};

const onClose = vi.fn();
const onStatusRefused = vi.fn();
function renderPanel(task: typeof toVerifyTask) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <TaskDetailPanel task={task} projectUuid="project-1" currentUserUuid="user-1" onClose={onClose} onStatusRefused={onStatusRefused} />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

describe("TaskDetailPanel — verify confirm dialog", () => {
  it("opens the dialog with the AC scope and only verifies (via the gated action) on confirm", async () => {
    const user = userEvent.setup();
    mocks.verify.mockResolvedValue({ success: true });
    renderPanel({ ...toVerifyTask, acceptanceCriteriaItems: [criterion("a", true, "passed"), criterion("c", false, "pending")] });

    await user.click(screen.getByTestId("task-mark-verified"));
    const dialog = await screen.findByTestId("verify-task-dialog");
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(within(dialog).getByTestId("acceptance-scope")).toBeTruthy();
    expect(within(dialog).getByText("1/2 acceptance criteria passed")).toBeTruthy();
    // Scope is computed from the task's own criteria; nothing is fetched.
    expect(mocks.loadScope).not.toHaveBeenCalled();

    await user.click(within(dialog).getByTestId("verify-task-confirm"));
    await waitFor(() => expect(mocks.verify).toHaveBeenCalledWith("task-1", "to_verify"));
    expect(mocks.updateStatus).not.toHaveBeenCalled();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("surfaces the AC-gate refusal for an unmet required criterion and keeps the task open", async () => {
    const user = userEvent.setup();
    const gateError = "Not all required acceptance criteria are passed. Required: 2, Passed: 1, Failed: 0, Pending: 1";
    mocks.verify.mockResolvedValue({ success: false, error: gateError });
    renderPanel(toVerifyTask);

    await user.click(screen.getByTestId("task-mark-verified"));
    const dialog = await screen.findByTestId("verify-task-dialog");
    expect(within(dialog).getByText("1/3 acceptance criteria passed")).toBeTruthy();
    expect(within(dialog).getByText("1 required criterion not yet passed")).toBeTruthy();

    await user.click(within(dialog).getByTestId("verify-task-confirm"));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(gateError);
    expect(mocks.verify).toHaveBeenCalledWith("task-1", "to_verify");
    // The ungated status path is never used to finish a task from the panel.
    expect(mocks.updateStatus).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("refreshes a stale task and explains why verification was refused", async () => {
    const user = userEvent.setup();
    mocks.verify.mockResolvedValue({ success: false, reason: "statusChanged" });
    renderPanel(toVerifyTask);

    await user.click(screen.getByTestId("task-mark-verified"));
    const dialog = await screen.findByTestId("verify-task-dialog");
    await user.click(within(dialog).getByTestId("verify-task-confirm"));
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(en.tasks.statusChanged);
    expect(screen.queryByTestId("verify-task-dialog")).toBeNull();
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("cancel closes without verifying", async () => {
    const user = userEvent.setup();
    renderPanel(toVerifyTask);
    await user.click(screen.getByTestId("task-mark-verified"));
    const dialog = await screen.findByTestId("verify-task-dialog");
    await user.click(within(dialog).getByRole("button", { name: en.pending.dialog.cancel }));
    await waitFor(() => expect(screen.queryByTestId("verify-task-dialog")).toBeNull());
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("keeps the dialog open and shows the server error on failure", async () => {
    const user = userEvent.setup();
    mocks.verify.mockResolvedValue({ success: false, error: "Failed to verify task" });
    renderPanel(toVerifyTask);
    await user.click(screen.getByTestId("task-mark-verified"));
    const dialog = await screen.findByTestId("verify-task-dialog");
    await user.click(within(dialog).getByTestId("verify-task-confirm"));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("Failed to verify task");
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("TaskDetailPanel — a criterion change refused because the task moved", () => {
  it.each([
    ["Fail", "pending", mocks.mark],
    ["Undo", "passed", mocks.reset],
  ])("%s says so and reloads", async (button, status, action) => {
    action.mockResolvedValue({ success: false, error: "refused", reason: "statusChanged" });
    renderPanel({ ...toVerifyTask, acceptanceCriteriaItems: [criterion("a", true, status)] });
    await userEvent.click(screen.getByRole("button", { name: new RegExp(button) }));
    expect(action).toHaveBeenCalledOnce();
    expect(action.mock.calls[0].at(-1)).toBe("to_verify");
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(en.tasks.statusChanged);
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(onStatusRefused).toHaveBeenCalledOnce();
  });
});

describe("TaskDetailPanel — a verification and the Pending page", () => {
  const verifiable = { ...toVerifyTask, acceptanceCriteriaItems: [criterion("a", true, "passed")] };
  /** Confirms the verification. The save stays open until the returned function is called. */
  async function confirmWithOpenSave() {
    let finish: (result: unknown) => void = () => {};
    mocks.verify.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const user = userEvent.setup();
    const view = renderPanel(verifiable);
    await user.click(screen.getByTestId("task-mark-verified"));
    await user.click(within(await screen.findByTestId("verify-task-dialog")).getByTestId("verify-task-confirm"));
    await waitFor(() => expect(mocks.verify).toHaveBeenCalledTimes(1));
    return { view, finish };
  }
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("has the Pending page read its list again first, then closes the panel and refreshes", async () => {
    const { finish } = await confirmWithOpenSave();
    expect(mocks.refreshPending).not.toHaveBeenCalled();
    await act(async () => finish({ success: true }));
    expect(mocks.refreshPending).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.refreshPending.mock.invocationCallOrder[0]).toBeLessThan(onClose.mock.invocationCallOrder[0]);
  });

  it("does not close a panel that has left the screen when the save ends, and still reads again", async () => {
    const { view, finish } = await confirmWithOpenSave();
    // The person closes the panel and goes to the Pending page. Closing it now would set the address of the task page.
    view.unmount();
    await act(async () => finish({ success: true }));
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.refreshPending).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not close the panel when the browser is at another address by the end of the save", async () => {
    const { finish } = await confirmWithOpenSave();
    // The Back button: the address changes at once, and this page can stay on the screen until the save ends.
    window.history.replaceState(null, "", "/pending");
    await act(async () => finish({ success: true }));
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.refreshPending).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("leaves the Pending list alone when the verification is refused", async () => {
    const { finish } = await confirmWithOpenSave();
    await act(async () => finish({ success: false, error: "Failed to verify task" }));
    expect(mocks.refreshPending).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
