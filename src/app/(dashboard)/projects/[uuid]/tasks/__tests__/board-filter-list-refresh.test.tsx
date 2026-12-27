// @vitest-environment jsdom
// Changing a filter on the board, then narrowing to the list, must show current tasks.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
  isMobile: false,
  refresh: vi.fn(),
  subscribe: vi.fn(),
  replace: vi.fn(),
  fetchBoard: vi.fn(),
  fetchTasks: vi.fn(),
}));
const router = vi.hoisted(() => ({ refresh: mocks.refresh, replace: mocks.replace, push: vi.fn() }));

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
// Like Next, publish history.replaceState changes through useSearchParams.
vi.mock("next/navigation", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  return {
    useRouter: () => router,
    usePathname: () => "/projects/p/tasks",
    useSearchParams: () => {
      const search = useSyncExternalStore((notify) => {
        window.addEventListener("test:url", notify);
        return () => window.removeEventListener("test:url", notify);
      }, () => window.location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => router }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mocks.isMobile }));
vi.mock("@/hooks/use-open-question-targets", () => ({ useOpenQuestionTargets: () => new Set() }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: mocks.subscribe }));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("@/components/ui/presence-indicator", () => ({
  PresenceIndicator: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("../actions", () => ({
  moveTaskToColumnAction: vi.fn(),
  forceMoveTaskToColumnAction: vi.fn(),
  fetchBoardTasksAction: mocks.fetchBoard,
  fetchTasksAction: mocks.fetchTasks,
}));
vi.mock("../session-actions", () => ({ getBoardWorkerCountsAction: vi.fn(async () => ({ success: false })) }));
vi.mock("../[taskUuid]/source-actions", () => ({ getTaskIdeaSourceAction: vi.fn(async () => null) }));
vi.mock("../dag-view", () => ({ DagView: () => null }));
vi.mock("../task-detail-panel", () => ({ TaskDetailPanel: () => null }));

import { TaskViewToggle } from "../task-view-toggle";

const before = {
  uuid: "t1", title: "Old title", description: null, status: "in_progress", priority: "medium",
  storyPoints: null, proposalUuid: "prop-1", assignee: null,
};
const after = { ...before, title: "New title", status: "done" };
const board = (task: typeof before) => ({ tasks: [task], hiddenDoneCount: 0, doneVisibleDays: 7 }) as never;

const originalReplaceState = window.history.replaceState;
// Server props keep their identity until the next server render.
const serverTasks = new Map([before, after].map((task) => [task, [task]]));
const view = (task: typeof before) => (
  <TaskViewToggle projectUuid="p" initialTasks={serverTasks.get(task)!} initialBoard={board(task)} initialScopeKey="" currentUserUuid="u" />
);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isMobile = false;
  originalReplaceState.call(window.history, null, "", "/projects/p/tasks");
  window.history.replaceState = function (...args) {
    originalReplaceState.apply(window.history, args);
    window.dispatchEvent(new Event("test:url"));
  };
  mocks.fetchBoard.mockResolvedValue({ success: true, data: board(after) });
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    json: async () => ({ success: true, data: [{ uuid: "prop-1", title: "Proposal one", sequenceNumber: 1, taskCount: 1 }] }),
  })));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  window.history.replaceState = originalReplaceState;
  vi.unstubAllGlobals();
});

async function toggleProposal() {
  if (!screen.queryByRole("option")) await userEvent.click(screen.getByRole("combobox"));
  await userEvent.click(await screen.findByRole("option", { name: /Proposal one/ }));
}

async function narrow(rerender: (ui: React.ReactElement) => void) {
  mocks.isMobile = true;
  await act(async () => { rerender(view(before)); });
}

describe("list view after a board filter change", () => {
  it("refreshes the list on leaving the board, and only the board while on it", async () => {
    const { rerender } = render(view(before));
    await toggleProposal();
    await waitFor(() => expect(screen.getByText("New title")).toBeTruthy());
    expect(mocks.fetchBoard).toHaveBeenCalledOnce();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();

    await narrow(rerender);
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(mocks.fetchBoard).toHaveBeenCalledOnce();

    await act(async () => { rerender(view(after)); });
    expect(screen.getByText("New title")).toBeTruthy();
    expect(screen.getAllByText("status.done").length).toBeGreaterThan(1);
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("refreshes after a filter is set and cleared again", async () => {
    const { rerender } = render(view(before));
    await toggleProposal();
    await toggleProposal();
    expect(window.location.search).toBe("");
    await narrow(rerender);
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("asks again when opening a task drops the pending refresh, until new tasks arrive", async () => {
    const { rerender } = render(view(before));
    await toggleProposal();
    await narrow(rerender);
    expect(mocks.refresh).toHaveBeenCalledOnce();

    await userEvent.click(screen.getByText("Old title"));
    expect(window.location.search).toContain("panel=t1");
    expect(mocks.refresh).toHaveBeenCalledTimes(2);

    await act(async () => { rerender(view(after)); });
    await act(async () => { window.history.replaceState(null, "", "/projects/p/tasks?proposalUuids=prop-1"); });
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
  });

  it("still refreshes when a server render landed on the board after the filter change", async () => {
    const { rerender } = render(view(before));
    await toggleProposal();
    await act(async () => { rerender(view(after)); });
    mocks.isMobile = true;
    await act(async () => { rerender(view(after)); });
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("leaves the URL and pending refresh alone when New Task opens with no task selected", async () => {
    const { rerender } = render(view(before));
    await toggleProposal();
    await narrow(rerender);
    const replaceState = vi.spyOn(window.history, "replaceState");
    await userEvent.click(screen.getByRole("button", { name: "tasks.newTask" }));
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("does not refresh when no board filter changed", async () => {
    const { rerender } = render(view(before));
    await narrow(rerender);
    expect(screen.getByText("Old title")).toBeTruthy();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("list view after a live task update", () => {
  function emitTaskUpdate() {
    const [entityType, onEvent] = mocks.subscribe.mock.lastCall!;
    expect(entityType).toBe("task");
    act(() => onEvent({ projectUuid: "p", entityUuid: before.uuid, action: "updated" }));
  }

  it("applies the latest read across a panel URL change and discards the older result", async () => {
    mocks.isMobile = true;
    let finishFirstRead!: (value: { success: true; data: (typeof before)[] }) => void;
    let finishLatestRead!: typeof finishFirstRead;
    mocks.fetchTasks
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirstRead = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishLatestRead = resolve; }));
    render(view(before));

    emitTaskUpdate();
    emitTaskUpdate();
    expect(mocks.fetchTasks).toHaveBeenCalledTimes(2);

    await userEvent.click(screen.getByText("Old title"));
    expect(window.location.search).toContain("panel=t1");
    await act(async () => finishLatestRead({ success: true, data: [after] }));
    await act(async () => finishFirstRead({ success: true, data: [before] }));

    expect(screen.getByText("New title")).toBeTruthy();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("reads the list on return when a task changed while the DAG was open", async () => {
    mocks.isMobile = true;
    mocks.fetchTasks.mockResolvedValueOnce({ success: true, data: [after] });
    render(view(before));
    await userEvent.click(screen.getByRole("button", { name: "tasks.dagView" }));
    emitTaskUpdate();
    expect(mocks.fetchTasks).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "tasks.listView" }));
    expect(await screen.findByText("New title")).toBeTruthy();
    expect(mocks.fetchTasks).toHaveBeenCalledOnce();
  });
});
