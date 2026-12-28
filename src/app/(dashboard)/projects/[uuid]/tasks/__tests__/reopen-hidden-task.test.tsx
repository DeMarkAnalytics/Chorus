// @vitest-environment jsdom
// A finished task hidden from the board is opened and reopened here with the real
// view toggle, board and panel. No live task event is ever delivered.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  isMobile: false,
  move: vi.fn(),
  fetchBoard: vi.fn(),
  lookup: vi.fn(),
  logError: vi.fn(),
}));
const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }));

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
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("@/lib/logger-client", () => ({ clientLogger: { error: mocks.logError } }));
vi.mock("@/components/ui/presence-indicator", () => ({
  PresenceIndicator: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/proposal-filter", () => ({ ProposalFilter: () => null }));
vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Droppable: ({ children }: { children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <>{children({ innerRef: () => {}, droppableProps: {}, placeholder: null }, { isDraggingOver: false })}</>,
  Draggable: ({ children }: { children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <>{children({ draggableProps: {}, dragHandleProps: {} }, { isDragging: false })}</>,
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("../actions", () => ({
  moveTaskToColumnAction: mocks.move,
  forceMoveTaskToColumnAction: vi.fn(),
  fetchBoardTasksAction: mocks.fetchBoard,
}));
vi.mock("../session-actions", () => ({
  getBoardWorkerCountsAction: vi.fn(async () => ({ success: false })),
  getTaskSessionsAction: vi.fn(async () => ({ success: true, data: [] })),
}));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: vi.fn(),
  verifyTaskAction: vi.fn(),
  createTaskAction: vi.fn(),
  updateTaskFieldsAction: vi.fn(),
  deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: vi.fn(async () => ({ success: true, data: [], hasMore: false })),
}));
vi.mock("@/app/(dashboard)/pending/actions", () => ({ getTaskAcceptanceScopeAction: vi.fn() }));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: vi.fn(), selfCheckCriteriaAction: vi.fn(), resetCriterionAction: vi.fn(),
}));
vi.mock("../[taskUuid]/activity-actions", () => ({ getTaskActivitiesAction: vi.fn(async () => ({ activities: [] })) }));
vi.mock("../[taskUuid]/source-actions", () => ({
  getTaskSourceAction: vi.fn(async () => null),
  getTaskIdeaSourceAction: vi.fn(async () => null),
}));
vi.mock("../[taskUuid]/dependency-actions", () => ({
  getTaskDependenciesAction: vi.fn(async () => ({ dependsOn: [], dependedBy: [] })),
  addTaskDependencyAction: vi.fn(),
  removeTaskDependencyAction: vi.fn(),
  getProjectTasksForDependencyAction: vi.fn(async () => ({ tasks: [] })),
}));
// The open panel reads its task's flag itself. Only the reads of the page count here.
vi.mock("../use-task-block", () => ({ useTaskBlock: () => ({ block: null, isFinished: true, showSaved: vi.fn() }) }));
vi.mock("../assign-task-modal", () => ({ AssignTaskModal: () => null }));
vi.mock("../dag-view", () => ({ DagView: () => null }));
vi.mock("@/components/unified-comments", () => ({ UnifiedComments: () => null }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => null }));
vi.mock("@/components/task-sets/sets-section", () => ({ SetsSection: () => null }));
vi.mock("@/components/task-sets/task-set-section", () => ({ TaskSetSection: () => null }));
vi.mock("@/components/branches/branches-section", () => ({ BranchesSection: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/mention-renderer", () => ({ ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { TaskViewToggle } from "../task-view-toggle";

const row = (uuid: string, title: string, status: string) => ({
  uuid, title, description: null, status, priority: "medium", storyPoints: null,
  proposalUuid: null, ideaUuid: null, assignee: null,
});
const hidden = row("hidden", "Finished long ago", "done");
// The list's 1,000 rows. The hidden task is not among them.
const firstThousand = Array.from({ length: 1000 }, (_, index) => row(`listed-${index}`, `Listed ${index}`, "done"));
const emptyBoard = { tasks: [], hiddenDoneCount: 1, doneVisibleDays: 7 } as never;
const found = (task = hidden, projectUuid = "p") =>
  ({ ok: true, status: 200, json: async () => ({ success: true, data: { ...task, project: { uuid: projectUuid, name: "P" } } }) });
const refused = (status: number) => ({ ok: false, status });

const view = (initialTasks: ReturnType<typeof row>[]) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <TaskViewToggle projectUuid="p" initialTasks={initialTasks} initialBoard={emptyBoard} initialScopeKey="" currentUserUuid="u" />
  </NextIntlClientProvider>
);
/** The narrow layout shows the list. Selecting once it has settled keeps the board's own read out of the count. */
async function renderList(tasks: ReturnType<typeof row>[], search = "?panel=hidden") {
  mocks.isMobile = true;
  const page = render(view(tasks));
  await act(async () => { window.history.replaceState(null, "", `/projects/p/tasks${search}`); });
  return page;
}
const reopenButton = () => screen.findByRole("button", { name: "Reopen" });
const column = (name: string) => screen.getByRole("heading", { name }).closest("div")!.parentElement!.parentElement!;

const originalReplaceState = window.history.replaceState;
const startAt = (search = "") => originalReplaceState.call(window.history, null, "", `/projects/p/tasks${search}`);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.isMobile = false;
  mocks.move.mockResolvedValue({ success: true });
  mocks.fetchBoard.mockResolvedValue({
    success: true, data: { tasks: [{ ...hidden, status: "open" }], hiddenDoneCount: 0, doneVisibleDays: 7 },
  });
  mocks.lookup.mockResolvedValue(found());
  startAt();
  window.history.replaceState = function (...args) {
    originalReplaceState.apply(window.history, args);
    window.dispatchEvent(new Event("test:url"));
  };
  vi.stubGlobal("fetch", mocks.lookup);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  window.history.replaceState = originalReplaceState;
  vi.unstubAllGlobals();
});

describe("Reopen from the task panel on the board", () => {
  it("reloads the board at once, with no live event", async () => {
    startAt("?panel=hidden");
    render(view([hidden]));
    expect(within(column("To Do")).queryByText(hidden.title)).toBeNull();
    expect(mocks.fetchBoard).not.toHaveBeenCalled();

    await userEvent.click(await reopenButton());

    expect(mocks.move).toHaveBeenCalledExactlyOnceWith("hidden", "todo", "p", "done");
    await waitFor(() => expect(within(column("To Do")).getByText(hidden.title)).toBeTruthy());
    expect(mocks.fetchBoard).toHaveBeenCalledExactlyOnceWith("p", null);
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
    expect(window.location.search).toBe("");
  });
});

describe("a task outside the list's 1,000 rows", () => {
  it("opens from a link and can be reopened there", async () => {
    startAt("?panel=hidden");
    render(view(firstThousand));
    await userEvent.click(await reopenButton());

    expect(mocks.lookup).toHaveBeenCalledExactlyOnceWith("/api/tasks/hidden", expect.any(Object));
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith("hidden", "todo", "p", "done");
    await waitFor(() => expect(within(column("To Do")).getByText(hidden.title)).toBeTruthy());
  });

  it("opens in the list view too", async () => {
    await renderList([row("listed", "Listed", "open")]);
    await userEvent.click(await reopenButton());
    expect(mocks.lookup).toHaveBeenCalledExactlyOnceWith("/api/tasks/hidden", expect.any(Object));
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith("hidden", "todo", "p", "done");
    expect(mocks.fetchBoard).not.toHaveBeenCalled();
  });

  it("opens from a link on a narrow screen, where the board gives way to the list", async () => {
    mocks.isMobile = true;
    startAt("?panel=hidden");
    render(view([]));
    await userEvent.click(await reopenButton());
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith("hidden", "todo", "p", "done");
    expect(mocks.fetchBoard).not.toHaveBeenCalled();
  });

  it("does not open from a link on a narrow screen when the read is refused", async () => {
    mocks.isMobile = true;
    mocks.lookup.mockResolvedValue(refused(404));
    startAt("?panel=hidden");
    await act(async () => { render(view([])); });
    expect(mocks.lookup).toHaveBeenCalledWith("/api/tasks/hidden", expect.any(Object));
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
    expect(window.location.search).toBe("?panel=hidden");
  });

  it("gives way to a task selected while the New Task panel is open", async () => {
    render(view(firstThousand));
    await userEvent.click(screen.getByRole("button", { name: "New Task" }));
    expect(screen.getByRole("button", { name: "Create" })).toBeTruthy();

    await act(async () => { window.history.replaceState(null, "", "/projects/p/tasks?panel=hidden"); });
    await reopenButton();
    expect(screen.queryByRole("button", { name: "Create" })).toBeNull();
  });

  it("keeps a refused board task closed when switching to DAG with a stale list copy", async () => {
    const validation = Promise.withResolvers<ReturnType<typeof refused>>();
    mocks.lookup.mockReturnValueOnce(validation.promise);
    startAt("?panel=hidden");
    render(view([hidden]));
    await reopenButton();

    await act(async () => { validation.resolve(refused(404)); });
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "DAG" }));
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
    expect(window.location.search).toBe("?panel=hidden");
  });

  it("reopens a readable linked task when the board filter that excluded it is cleared", async () => {
    mocks.fetchBoard.mockImplementation(async (_projectUuid, scope) => ({
      success: true,
      data: { tasks: scope ? [] : [hidden], hiddenDoneCount: 0, doneVisibleDays: 7 },
    }));
    startAt("?panel=hidden&proposalUuids=other");
    await act(async () => { render(view([hidden])); });

    expect(mocks.lookup).toHaveBeenCalledWith("/api/tasks/hidden", expect.any(Object));
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
    expect(window.location.search).toBe("?panel=hidden&proposalUuids=other");

    await act(async () => { window.history.replaceState(null, "", "/projects/p/tasks?panel=hidden"); });
    expect(await reopenButton()).toBeTruthy();
  });

  it("keeps a refused linked task closed when clearing the board filter", async () => {
    mocks.lookup.mockResolvedValue(refused(404));
    startAt("?panel=hidden&proposalUuids=other");
    await act(async () => { render(view([hidden])); });

    await act(async () => { window.history.replaceState(null, "", "/projects/p/tasks?panel=hidden"); });
    await userEvent.click(screen.getByRole("button", { name: "DAG" }));
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
  });

  it("restores the create panel when a selected task link is refused", async () => {
    const validation = Promise.withResolvers<ReturnType<typeof refused>>();
    mocks.lookup.mockReturnValueOnce(validation.promise);
    render(view([]));
    await userEvent.click(screen.getByRole("button", { name: "New Task" }));
    expect(screen.getByRole("button", { name: "Create" })).toBeTruthy();

    await act(async () => { window.history.replaceState(null, "", "/projects/p/tasks?panel=hidden"); });
    expect(screen.queryByRole("button", { name: "Create" })).toBeNull();
    await act(async () => { validation.resolve(refused(404)); });
    expect(screen.getByRole("button", { name: "Create" })).toBeTruthy();
    expect(window.location.search).toBe("?panel=hidden");
  });

  it.each([
    ["the viewer is signed out", refused(401)],
    ["the viewer may not access it", refused(403)],
    ["it is missing or in a project the viewer cannot see", refused(404)],
    ["it belongs to another project", found(hidden, "other")],
  ])("keeps the panel closed and preserves the URL when %s", async (_label, response) => {
    mocks.lookup.mockResolvedValue(response);
    startAt("?panel=hidden&tab=comments");
    await act(async () => { render(view(firstThousand)); });
    expect(window.location.search).toBe("?panel=hidden&tab=comments");
    expect(mocks.lookup).toHaveBeenCalledExactlyOnceWith("/api/tasks/hidden", expect.any(Object));
    expect(screen.queryByText(hidden.title)).toBeNull();
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
  });

  it("dismisses an open task after a delayed 404 without writing to history", async () => {
    const { rerender } = await renderList([]);
    await reopenButton();

    const validation = Promise.withResolvers<ReturnType<typeof refused>>();
    mocks.lookup.mockReturnValueOnce(validation.promise);
    const replaceState = vi.spyOn(window.history, "replaceState");
    try {
      rerender(view([]));
      expect(screen.getByRole("button", { name: "Reopen" })).toBeTruthy();

      // A pending App Router navigation still has the old URL until its response arrives.
      await act(async () => { validation.resolve(refused(404)); });
      expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
      expect(replaceState).not.toHaveBeenCalled();
    } finally {
      replaceState.mockRestore();
    }
  });

  it("reads the task again after a server render", async () => {
    const { rerender } = await renderList([]);
    expect(await screen.findByText(hidden.title)).toBeTruthy();

    mocks.lookup.mockResolvedValue(found({ ...hidden, title: "Renamed since" }));
    rerender(view([]));
    expect(await screen.findByText("Renamed since")).toBeTruthy();
    expect(mocks.lookup).toHaveBeenCalledTimes(2);
  });

  it("keeps the open task and the URL when a later read fails", async () => {
    const { rerender } = await renderList([]);
    await reopenButton();

    mocks.lookup.mockResolvedValueOnce(refused(500));
    rerender(view([]));
    await waitFor(() => expect(mocks.lookup).toHaveBeenCalledTimes(2));
    mocks.lookup.mockRejectedValueOnce(new Error("offline"));
    rerender(view([]));
    await waitFor(() => expect(mocks.logError).toHaveBeenCalledExactlyOnceWith("Failed to load selected task:", expect.any(Error)));

    expect(screen.getByRole("button", { name: "Reopen" })).toBeTruthy();
    expect(window.location.search).toBe("?panel=hidden");
  });

  it("ignores reads that end after another task was selected", async () => {
    let refuse!: (response: ReturnType<typeof refused>) => void;
    let fail!: (error: Error) => void;
    mocks.lookup
      .mockReturnValueOnce(new Promise((resolve) => { refuse = resolve; }))
      .mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const listed = [row("listed", "Listed", "done")];
    const { rerender } = await renderList(listed);
    rerender(view([...listed]));
    expect(mocks.lookup).toHaveBeenCalledTimes(2);

    await act(async () => { window.history.replaceState(null, "", "/projects/p/tasks?panel=listed"); });
    await act(async () => {
      refuse(refused(404));
      fail(new Error("aborted"));
    });
    expect(window.location.search).toBe("?panel=listed");
    expect(screen.getByRole("button", { name: "Reopen" })).toBeTruthy();
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it("starts from a fresh read when the same task is opened again", async () => {
    await renderList([]);
    await reopenButton();
    await act(async () => { window.history.replaceState(null, "", "/projects/p/tasks"); });

    mocks.lookup.mockReturnValue(new Promise(() => {}));
    await act(async () => { window.history.replaceState(null, "", "/projects/p/tasks?panel=hidden"); });
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
  });

  it("does not read a card the board already holds", async () => {
    const card = row("card", "On the board", "done");
    startAt("?panel=card");
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <TaskViewToggle projectUuid="p" initialTasks={firstThousand} initialBoard={{ tasks: [card], hiddenDoneCount: 0, doneVisibleDays: 7 } as never} initialScopeKey="" currentUserUuid="u" />
      </NextIntlClientProvider>,
    );
    await reopenButton();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it("does not read a task the list already holds", async () => {
    const listed = firstThousand.slice(990);
    const { rerender } = await renderList(listed, "?panel=listed-999");
    await reopenButton();
    rerender(view([...listed]));
    await reopenButton();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });
});
