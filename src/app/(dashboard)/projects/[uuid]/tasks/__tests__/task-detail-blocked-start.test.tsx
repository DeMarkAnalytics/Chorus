// @vitest-environment jsdom
// The task detail panel shows the board's blocked dialog when a dependency stops a start.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";
import ja from "../../../../../../../messages/ja.json";
import ko from "../../../../../../../messages/ko.json";
import zh from "../../../../../../../messages/zh.json";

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
vi.mock("@/components/chorus-link", () => ({ ChorusLink: (props: React.ComponentProps<"a">) => <a {...props} /> }));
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

import { formatDateTime } from "@/lib/format-date";
import { TaskDetailPanel } from "../task-detail-panel";

const task = {
  uuid: "task-1", title: "Blocked work", description: null, status: "assigned", priority: "medium",
  storyPoints: null, proposalUuid: null, ideaUuid: null,
  assignee: { type: "user", uuid: "user-1", name: "Me", assignedAt: null, assignedBy: null },
};
const blockers = [{ hidden: true }, { uuid: "b1", title: "Visible blocker", status: "open", assignee: null, sessionCheckin: null }];
const onClose = vi.fn();

async function startWork(locale = "en", messages = en) {
  render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <TaskDetailPanel task={task} projectUuid="project-1" currentUserUuid="user-1" onClose={onClose} />
    </NextIntlClientProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: messages.tasks.startWork }));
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
    const dialog = within(await screen.findByRole("dialog", { name: en.tasks.manualStartBlocked }));
    expect(dialog.getByText("Visible blocker")).toBeTruthy();
    expect(dialog.getAllByText(en.tasks.hiddenLinkedTask)).toHaveLength(1);
    expect(mocks.toastError).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: en.common.cancel }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: en.tasks.manualStartBlocked })).toBeNull());
    expect(mocks.force).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says that only unfinished tasks hold the task back, without the flag's box", async () => {
    await startWork();
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText("“Blocked work” waits for 2 unfinished tasks.")).toBeTruthy();
    expect(dialog.queryByText(en.tasks.block.title)).toBeNull();
  });

  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("shows the flag, alone or with the unfinished tasks, in %s", async (locale, raw) => {
    const messages = raw as typeof en;
    const block = {
      reason: "The new logo is missing", since: "2030-01-02T08:00:00.000Z", until: "2030-01-05T08:00:00.000Z",
      waitingOn: { type: "agent", uuid: "a-1", name: "Marvin" }, pullRequest: null, setBy: { type: "user", uuid: "u-2", name: "Trillian" },
    };
    for (const [listed, key] of [[[], "startBlockedFlag"], [blockers, "startBlockedBoth"]] as const) {
      mocks.updateStatus.mockResolvedValue({ success: false, error: "TASK_BLOCKED", blocked: true, blockers: listed, block });
      await startWork(locale, messages);
      const box = await screen.findByRole("dialog", { name: messages.tasks.manualStartBlocked });
      const dialog = within(box);
      const text = createTranslator({ locale, messages, namespace: "tasks" })(key, { task: task.title, count: listed.length });
      expect(dialog.getByText(text)).toBeTruthy();
      expect(dialog.getByText(block.reason)).toBeTruthy();
      expect(dialog.getByText("Marvin")).toBeTruthy();
      expect(dialog.getByText(formatDateTime(block.until))).toBeTruthy();
      // Who set it and since when stay in the panel.
      expect(dialog.queryByText("Trillian")).toBeNull();
      expect(dialog.queryAllByText("Visible blocker")).toHaveLength(listed.length ? 1 : 0);
      expect(dialog.getByRole("button", { name: messages.tasks.manualStartAnyway })).toBeTruthy();
      cleanup();
    }
  });

  it("names the waiting set when the task's set stops the start, without a forced start", async () => {
    const set = {
      uuid: "s2", position: 2, title: "App", reason: null, state: "waiting", taskCount: { finished: 0, total: 1 }, allowed: null, earlierFinished: false, isMerged: false,
      waitingFor: { tasks: [{ uuid: "t0", title: "Build Library", status: "in_progress", setPosition: 1 }], pullRequests: [] },
    };
    mocks.updateStatus.mockResolvedValue({
      success: false, error: "Set 2 waits", blocked: true, blockers: [],
      setWaiting: { idea: { uuid: "i1", projectUuid: "project-1" }, set, sets: [], hasStarted: false, waits: true },
    });
    await startWork();
    const dialog = within(await screen.findByRole("dialog", { name: en.taskSets.blocked.title }));
    expect(dialog.getByText("“Blocked work” is in set 2, “App”. The tasks of this set can't start until every task in the earlier sets is finished and the recorded PRs are merged.")).toBeTruthy();
    expect(dialog.getByText("Set 2 waits for 1 task:")).toBeTruthy();
    expect(dialog.getByText("Build Library")).toBeTruthy();
    expect(dialog.getByRole("link", { name: en.taskSets.blocked.openIdea }).getAttribute("href")).toBe("/projects/project-1/dashboard?panel=i1&tab=overview#sets");
    expect(dialog.queryByRole("button", { name: en.tasks.manualStartAnyway })).toBeNull();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.force).not.toHaveBeenCalled();
  });

  it("starts the task with the board's forced move", async () => {
    mocks.force.mockResolvedValue({ success: true });
    await startWork();
    await userEvent.click(await screen.findByRole("button", { name: en.tasks.manualStartAnyway }));
    expect(mocks.force).toHaveBeenCalledExactlyOnceWith("task-1", "in_progress", "assigned");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("does not close the panel when the forced move ends after the panel has left the screen", async () => {
    let finish: (result: unknown) => void = () => {};
    mocks.force.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await startWork();
    await userEvent.click(await screen.findByRole("button", { name: en.tasks.manualStartAnyway }));
    expect(mocks.force).toHaveBeenCalledOnce();
    cleanup();
    await act(async () => finish({ success: true }));
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it.each([
    ["is refused", () => Promise.resolve({ success: false, error: "Task changed" })],
    ["can't reach the server", () => Promise.reject(new Error("Failed to fetch"))],
  ])("says so when the forced move %s, and stays open", async (_label, answer) => {
    mocks.force.mockImplementation(answer);
    await startWork();
    await userEvent.click(await screen.findByRole("button", { name: en.tasks.manualStartAnyway }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(en.common.genericError));
    expect(screen.getByRole("dialog", { name: en.tasks.manualStartBlocked })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not close the panel after a stale Start Work click and refreshes the task", async () => {
    mocks.updateStatus.mockResolvedValue({ success: false, reason: "statusChanged" });
    await startWork();
    expect(mocks.updateStatus).toHaveBeenCalledExactlyOnceWith("task-1", "in_progress", "assigned");
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(en.tasks.statusChanged);
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("dismisses the force dialog and refreshes when the blocked task has moved", async () => {
    mocks.force.mockResolvedValue({ success: false, reason: "statusChanged" });
    await startWork();
    await userEvent.click(await screen.findByRole("button", { name: en.tasks.manualStartAnyway }));
    expect(mocks.force).toHaveBeenCalledExactlyOnceWith("task-1", "in_progress", "assigned");
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(en.tasks.statusChanged);
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog", { name: en.tasks.manualStartBlocked })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("starts an unblocked task without a dialog", async () => {
    mocks.updateStatus.mockResolvedValue({ success: true });
    await startWork();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(screen.queryByRole("dialog", { name: en.tasks.manualStartBlocked })).toBeNull();
  });
});
