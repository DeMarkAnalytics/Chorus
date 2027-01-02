// @vitest-environment jsdom
// A kanban move the server refuses without a dialog (e.g. OPEN_QUESTION_ROUND) shows its error.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import type { BeforeCapture, DropResult } from "@hello-pangea/dnd";

const mocks = vi.hoisted(() => ({
  move: vi.fn(),
  force: vi.fn(),
  fetchBoard: vi.fn(),
  fetchWorkerCounts: vi.fn<() => Promise<{ success: boolean; data?: Record<string, number> }>>(async () => ({ success: false })),
  refetch: null as null | (() => Promise<void>),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  detail: vi.fn(),
  refuseReopen: undefined as undefined | (() => void),
  onBeforeCapture: null as null | ((r: BeforeCapture) => void),
  onDragEnd: null as null | ((r: DropResult) => Promise<void>),
}));

vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({
  getOpenQuestionTargetsAction: vi.fn(async () => ({ success: true, data: [] })),
  getQuestionRoundsAction: vi.fn(async () => ({ success: true, data: { rounds: [], open: false, pendingRoundUuid: null, viewer: { type: "user", uuid: "u" } } })),
}));
vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children, onBeforeCapture, onDragEnd }: {
    children: React.ReactNode; onBeforeCapture: (r: BeforeCapture) => void; onDragEnd: (r: DropResult) => Promise<void>;
  }) => {
    mocks.onBeforeCapture = onBeforeCapture;
    mocks.onDragEnd = onDragEnd;
    return <div>{children}</div>;
  },
  Droppable: ({ children }: { children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <>{children({ innerRef: () => {}, droppableProps: {}, placeholder: null }, { isDraggingOver: false })}</>,
  Draggable: ({ children }: { children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <>{children({ draggableProps: {}, dragHandleProps: {} }, { isDragging: false })}</>,
}));
vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError, info: mocks.toastInfo, success: vi.fn() } }));
// Formatted evidence text asks the real `useChorusHref` whether a link is a Chorus address.
vi.mock("@/components/chorus-link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/chorus-link")>()),
  ChorusLink: (props: React.ComponentProps<"a">) => <a {...props} />,
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: { count: number }) =>
    key === "tasks.doneHidden" ? `${values?.count} older hidden` : key,
}));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityTypeEvent: (_: string, refetch: () => Promise<void>) => { mocks.refetch = refetch; },
}));
vi.mock("@/components/ui/presence-indicator", () => ({
  PresenceIndicator: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("../actions", () => ({
  moveTaskToColumnAction: mocks.move,
  forceMoveTaskToColumnAction: mocks.force,
  fetchBoardTasksAction: mocks.fetchBoard,
}));
vi.mock("../session-actions", () => ({ getBoardWorkerCountsAction: mocks.fetchWorkerCounts }));
vi.mock("../task-detail-panel", () => ({
  TaskDetailPanel: ({ task, onStatusRefused }: { task: { title: string }; onStatusRefused?: () => void }) => {
    mocks.detail(task);
    mocks.refuseReopen = onStatusRefused;
    return <aside>{task.title}</aside>;
  },
}));

import { HIDDEN_TASK_LINK } from "@/lib/task-links";
import type { TaskLink } from "@/services/task.service";
import { KanbanBoard } from "../kanban-board";

const task = {
  uuid: "t1", title: "T", description: null, status: "in_progress", priority: "medium",
  storyPoints: null, proposalUuid: null, assignee: null,
};

async function drag(to: string, from = "in_progress", status = task.status) {
  render(
    <KanbanBoard projectUuid="p" initialBoard={{ tasks: [{ ...task, status }], hiddenDoneCount: 0, doneVisibleDays: 7 }} currentUserUuid="u" openQuestionTasks={new Set()} onTaskSelect={vi.fn()} onPanelClose={vi.fn()} onTaskUnavailable={vi.fn()} />,
  );
  await act(async () => {
    await mocks.onDragEnd!({
      draggableId: "t1",
      source: { droppableId: from, index: 0 },
      destination: { droppableId: to, index: from === to ? 1 : 0 },
    } as DropResult);
  });
}

describe("KanbanBoard — refused move", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it("renders guarded verification Markdown when unresolved criteria refuse a move", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const image = "https://shots.example/receipt.png";
    try {
      mocks.move.mockResolvedValue({
        success: false,
        gateBlocked: true,
        unresolvedCriteria: [{
          uuid: "criterion-1", description: "Show **literal** marks", required: true, status: "failed",
          evidence: `#### Receipt check\n\n- **Order lines** match the \`receipt\`.\n\n![Receipt](${image})\n\n| Order |\n| --- |\n| 1042 |`,
        }],
      });
      await drag("to_verify");
      const dialog = screen.getByRole("dialog");
      const evidence = within(dialog);
      expect(evidence.getByText("Show **literal** marks").children).toHaveLength(0);
      expect(evidence.getByRole("heading", { level: 4 }).textContent).toBe("Receipt check");
      expect(evidence.getByRole("listitem").querySelector("[data-streamdown=strong]")?.textContent).toBe("Order lines");
      expect(evidence.getByRole("listitem").querySelector("code")?.textContent).toBe("receipt");
      expect(evidence.getByRole("table").textContent).toContain("1042");
      const fullscreen = evidence.getByTitle("View fullscreen");
      expect(fullscreen.matches('[data-streamdown="table-wrapper"] button[title="View fullscreen"]')).toBe(true);
      expect(fullscreen.closest("[class*='View_fullscreen']")).toHaveClass(
        "[&_[data-streamdown=table-wrapper]_button[title='View_fullscreen']]:hidden",
      );
      expect(evidence.getByTestId("outside-host").textContent).toContain("shots.example");
      expect(evidence.getByRole("button", { name: "imageNotLoaded" }).dataset.streamdown).toBe("link");
      expect(dialog.querySelector("[src], [srcset]")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["visible link", "[Receipt](https://example.com/receipt)"],
    ["clipped link", `${"Evidence paragraph.\n\n".repeat(8)}[Receipt](https://example.com/receipt)`],
    ["Show more", "Evidence paragraph.\n\n".repeat(8)],
  ])("focuses Dismiss before the %s and closes on Enter", async (_case, evidence) => {
    const user = userEvent.setup();
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(160);
    try {
      mocks.move.mockResolvedValue({
        success: false,
        gateBlocked: true,
        unresolvedCriteria: [{ uuid: "criterion-1", description: "Check the receipt", required: true, status: "failed", evidence }],
      });
      await drag("to_verify");

      const dialog = screen.getByRole("dialog");
      const dismiss = within(dialog).getByRole("button", { name: "acceptanceCriteria.dismiss" });
      const list = within(dialog).getByText("Check the receipt").closest(".overflow-y-auto");
      expect(list).toHaveClass("min-h-0", "flex-1");
      expect(list!.scrollTop).toBe(0);
      expect(list).not.toContainElement(within(dialog).getByRole("heading"));
      expect(list).not.toContainElement(dismiss);
      expect(document.activeElement).toBe(dismiss);

      await user.keyboard("{Enter}");
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      height.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it.each([1, 2])("dismisses %i evidence link confirmations before the criteria dialog on Escape", async (count) => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    try {
      mocks.move.mockResolvedValue({
        success: false,
        gateBlocked: true,
        unresolvedCriteria: [{
          uuid: "criterion-1", description: "Check the receipt", required: true, status: "failed",
          evidence: Array.from({ length: count }, (_, i) => `[Receipt ${i + 1}](https://example.com/receipt/${i + 1})`).join("\n\n"),
        }],
      });
      await drag("to_verify");
      const dialog = screen.getByRole("dialog");
      const links = within(dialog).getAllByRole("button", { name: /^Receipt / });
      for (const link of links) {
        link.focus();
        fireEvent.click(link);
      }
      const selector = '[data-streamdown="link-safety-modal"]';
      const confirmations = dialog.querySelectorAll<HTMLElement>(selector);
      expect(confirmations).toHaveLength(count);
      const cancel = within(confirmations[count - 1]).getByRole("button", { name: "Close" });
      cancel.focus();
      expect(document.activeElement).toBe(cancel);

      fireEvent.keyDown(cancel, { key: "Escape" });
      expect(dialog.querySelectorAll(selector)).toHaveLength(0);
      expect(screen.getByRole("dialog")).toBe(dialog);

      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps a reorder of an assigned card inside To Do local", async () => {
    await drag("todo", "todo", "assigned");
    expect(mocks.move).not.toHaveBeenCalled();
  });

  it.each(["todo", "in_progress", "to_verify", "done"])("guards a stale drop on %s and refreshes the board", async (column) => {
    mocks.move.mockResolvedValue({ success: false, reason: "statusChanged" });
    mocks.fetchBoard.mockResolvedValue({
      success: true, data: { tasks: [{ ...task, status: "done" }], hiddenDoneCount: 0, doneVisibleDays: 7 },
    });
    await drag(column);
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith("t1", column, "p", "in_progress");
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("tasks.statusChanged");
    expect(mocks.fetchBoard).toHaveBeenCalledExactlyOnceWith("p", null);
    const done = screen.getByRole("heading", { name: "status.done" }).parentElement!.parentElement!.parentElement!;
    expect(within(done).getByText("T")).toBeTruthy();
  });

  it("reloads after a conflict unrelated to status and shows the localized fallback", async () => {
    const message = "common.genericError";
    mocks.move.mockResolvedValue({ success: false, error: message, refreshBoard: true });
    mocks.fetchBoard.mockResolvedValue({ success: false });
    await drag("todo");
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(message);
    expect(mocks.fetchBoard).toHaveBeenCalledExactlyOnceWith("p", null);
  });

  it.each([true, false])("refuses a drop after a board refresh changes the card during the drag (still visible: %s)", async (visible) => {
    const initialBoard = { tasks: [task], hiddenDoneCount: 0, doneVisibleDays: 7 };
    const tasks = visible ? [{ ...task, status: "done" }] : [];
    mocks.fetchBoard.mockResolvedValue({ success: true, data: { ...initialBoard, tasks } });
    render(
      <KanbanBoard projectUuid="p" initialBoard={initialBoard} currentUserUuid="u" openQuestionTasks={new Set()} onTaskSelect={vi.fn()} onPanelClose={vi.fn()} onTaskUnavailable={vi.fn()} />,
    );
    const start = { draggableId: "t1", mode: "FLUID" } as const;
    await act(async () => { mocks.onBeforeCapture!(start); });
    await act(async () => { await mocks.refetch!(); });
    await act(async () => {
      await mocks.onDragEnd!({
        ...start,
        source: { droppableId: "in_progress", index: 0 },
        destination: { droppableId: "todo", index: 0 },
        combine: null,
        reason: "DROP",
        type: "DEFAULT",
      });
    });
    expect(mocks.move).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith("tasks.statusChanged");
    expect(mocks.fetchBoard).toHaveBeenCalledTimes(2);
  });

  it("sends the finished status when intentionally dragging to To Do", async () => {
    mocks.move.mockResolvedValue({ success: true });
    mocks.fetchBoard.mockResolvedValue({ success: false });
    await drag("todo", "done", "done");
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith("t1", "todo", "p", "done");
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("shows the task in To Do when the server clears its owner and the refresh fails", async () => {
    mocks.move.mockResolvedValue({ success: true, needsAssignee: true });
    mocks.fetchBoard.mockResolvedValue({ success: false });
    await drag("in_progress", "to_verify", "to_verify");
    const todo = screen.getByRole("heading", { name: "status.todo" }).parentElement!.parentElement!.parentElement!;
    expect(within(todo).getByText("T")).toBeTruthy();
    expect(mocks.toastInfo).toHaveBeenCalledWith("tasks.needsAssignee");
    expect(mocks.fetchBoard).toHaveBeenCalled();
  });

  it("toasts the OPEN_QUESTION_ROUND message and does not refetch", async () => {
    const message = "Task t1 has an open question round (round-1); answer or close it first.";
    mocks.move.mockResolvedValue({ success: false, error: message });
    await drag("to_verify");
    expect(mocks.toastError).toHaveBeenCalledWith(message);
    expect(mocks.fetchBoard).not.toHaveBeenCalled();
  });

  it("toasts the translated reason when the refusal names the open round", async () => {
    mocks.move.mockResolvedValue({ success: false, error: "OPEN_QUESTION_ROUND: raw", openRoundNumber: 2 });
    await drag("to_verify");
    expect(mocks.toastError).toHaveBeenCalledWith("questions.submitBlocked");
  });

  it("opens the blocked dialog with a neutral line for a blocker the viewer cannot access", async () => {
    const blocker = { uuid: "b1", title: "Visible blocker", status: "open", assignee: null, sessionCheckin: null };
    mocks.move.mockResolvedValue({
      success: false, error: "Dependencies not resolved", blocked: true, blockers: [HIDDEN_TASK_LINK, blocker, HIDDEN_TASK_LINK],
    });
    await drag("todo");
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getAllByText("tasks.hiddenLinkedTask")).toHaveLength(2);
    expect(dialog.getByText("Visible blocker")).toBeTruthy();
    expect(dialog.getAllByText(/^status\./)).toHaveLength(1);
    expect(dialog.getByText("tasks.manualStartBlocked")).toBeTruthy();
    expect(dialog.getByText("tasks.startBlockedDependencies")).toBeTruthy();
    expect(dialog.getByText("tasks.manualStartAnyway")).toBeTruthy();
  });

  it("shows the flag and the unfinished tasks of a refused start in one dialog", async () => {
    const blocker = { uuid: "b1", title: "Visible blocker", status: "open", assignee: null, sessionCheckin: null };
    const block = { reason: "Waiting for the logo", waitingOn: null, until: null, pullRequest: null, since: "2030-01-02T08:00:00.000Z", setBy: null };
    mocks.move.mockResolvedValue({ success: false, error: "TASK_BLOCKED", blocked: true, blockers: [blocker], block });
    await drag("todo");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("tasks.startBlockedBoth")).toBeTruthy();
    expect(dialog.getByText("Waiting for the logo")).toBeTruthy();
    expect(dialog.getByText("Visible blocker")).toBeTruthy();
  });

  it("names the waiting set of a refused start, without a forced move", async () => {
    const set = {
      uuid: "s2", position: 2, title: "App", reason: null, state: "waiting", taskCount: { finished: 0, total: 1 }, allowed: null, earlierFinished: false, isMerged: false,
      waitingFor: { tasks: [{ uuid: "t0", title: "Build Library", status: "in_progress", setPosition: 1 }], pullRequests: [] },
    };
    mocks.move.mockResolvedValue({
      success: false, error: "Set 2 waits", blocked: true, blockers: [],
      setWaiting: { idea: { uuid: "i1", projectUuid: "p" }, set, sets: [], hasStarted: false, waits: true },
    });
    await drag("in_progress", "todo", "assigned");
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("taskSets.blocked.title")).toBeTruthy();
    expect(dialog.getByText("taskSets.blocked.set")).toBeTruthy();
    expect(dialog.getByText("App")).toBeTruthy();
    expect(dialog.getByText("Build Library")).toBeTruthy();
    expect(dialog.getByRole("link", { name: "taskSets.blocked.openIdea" }).getAttribute("href")).toBe("/projects/p/dashboard?panel=i1&tab=overview#sets");
    expect(dialog.queryByText("tasks.manualStartAnyway")).toBeNull();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.force).not.toHaveBeenCalled();
  });

  it("forces the blocked move and refetches the board", async () => {
    mocks.move.mockResolvedValue({ success: false, error: "Dependencies not resolved", blocked: true, blockers: [HIDDEN_TASK_LINK] });
    mocks.force.mockResolvedValue({ success: true });
    mocks.fetchBoard.mockResolvedValue({ success: true, data: { tasks: [], hiddenDoneCount: 0, doneVisibleDays: 7 } });
    await drag("todo");
    await act(async () => { screen.getByText("tasks.manualStartAnyway").click(); });
    expect(mocks.force).toHaveBeenCalledExactlyOnceWith("t1", "in_progress", "in_progress");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.fetchBoard).toHaveBeenCalled();
  });

  it("does not mark a card as blocked by a link without a status", async () => {
    mocks.move.mockResolvedValue({ success: true });
    const linked = (dependsOn: TaskLink[]) => (
      <KanbanBoard projectUuid="p" initialBoard={{ tasks: [{ ...task, dependsOn }], hiddenDoneCount: 0, doneVisibleDays: 7 }} currentUserUuid="u" openQuestionTasks={new Set()} onTaskSelect={vi.fn()} onPanelClose={vi.fn()} onTaskUnavailable={vi.fn()} />
    );
    render(linked([HIDDEN_TASK_LINK]));
    expect(screen.queryByText("tasks.blockedBy")).toBeNull();
    cleanup();
    render(linked([HIDDEN_TASK_LINK, { uuid: "b1", title: "Visible blocker", status: "open" }]));
    expect(screen.getByText("tasks.blockedBy")).toBeTruthy();
  });

  it("keeps the gate dialog for a criteria refusal, without a toast", async () => {
    mocks.move.mockResolvedValue({ success: false, error: "gate", gateBlocked: true, unresolvedCriteria: [] });
    await drag("to_verify");
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(screen.getByText("acceptanceCriteria.dismiss")).toBeTruthy();
  });
});

describe("KanbanBoard — scoped Done window", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("uses board data on load and refreshes its cards and hidden count on scope changes and task events", async () => {
    const oldTask = { ...task, uuid: "old", title: "Older finished task", status: "closed" };
    const lookup = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { ...oldTask, ideaUuid: "idea", project: { uuid: "p" } } }),
    });
    vi.stubGlobal("fetch", lookup);
    const visible = { ...task, uuid: "recent", title: "Recently finished task", status: "done" };
    const props = {
      projectUuid: "p",
      initialBoard: { tasks: [visible], hiddenDoneCount: 1, doneVisibleDays: 7 },
      currentUserUuid: "u",
      openQuestionTasks: new Set<string>(),
      selectedTaskUuid: oldTask.uuid,
      selectedListTask: oldTask,
      onTaskSelect: vi.fn(),
      onPanelClose: vi.fn(),
      onTaskUnavailable: vi.fn(),
    };
    const { rerender } = render(<KanbanBoard {...props} />);
    expect(screen.getByText(visible.title)).toBeTruthy();
    expect(screen.getByText("1 older hidden")).toBeTruthy();
    expect(within(screen.getByRole("complementary")).getByText(oldTask.title)).toBeTruthy();
    expect(screen.getAllByText(oldTask.title)).toHaveLength(1);
    expect(mocks.fetchBoard).not.toHaveBeenCalled();

    const scope = { proposalUuids: ["proposal"], ideaUuid: "idea" };
    const rememberBoard = vi.fn();
    mocks.fetchBoard.mockResolvedValueOnce({
      success: true, data: { tasks: [], hiddenDoneCount: 1, doneVisibleDays: 7 },
    });
    await act(async () => { rerender(<KanbanBoard {...props} scope={scope} onBoardLoaded={rememberBoard} />); });
    expect(mocks.fetchBoard).toHaveBeenLastCalledWith("p", scope);
    expect(rememberBoard).toHaveBeenLastCalledWith(
      { tasks: [], hiddenDoneCount: 1, doneVisibleDays: 7 }, "proposalUuids=proposal&ideaUuid=idea",
    );
    expect(screen.queryByText(visible.title)).toBeNull();

    mocks.fetchBoard.mockResolvedValueOnce({
      success: true,
      data: { tasks: [{ ...oldTask, status: "open" }], hiddenDoneCount: 0, doneVisibleDays: 7 },
    });
    await act(async () => { await mocks.refetch?.(); });
    expect(mocks.fetchBoard).toHaveBeenLastCalledWith("p", scope);
    expect(screen.getAllByText(oldTask.title)).toHaveLength(2);
    expect(screen.getByText("status.todo").closest("h3")?.parentElement?.textContent).toBe("status.todo1");
    expect(screen.queryByText(/older hidden/)).toBeNull();

    // The event causing this read can concern another task if SSE coalesces
    // a deletion and an update.
    const validation = Promise.withResolvers<{ status: number }>();
    lookup.mockReturnValueOnce(validation.promise);
    mocks.fetchBoard.mockResolvedValueOnce({
      success: true, data: { tasks: [], hiddenDoneCount: 0, doneVisibleDays: 7 },
    });
    await act(async () => { await mocks.refetch?.(); });
    expect(lookup).toHaveBeenLastCalledWith("/api/tasks/old", expect.any(Object));
    expect(within(screen.getByRole("complementary")).getByText(oldTask.title)).toBeTruthy();

    // Finishing validation must not call the URL writer while a route is pending.
    await act(async () => { validation.resolve({ status: 404 }); });
    expect(props.onPanelClose).not.toHaveBeenCalled();
    expect(props.onTaskUnavailable).toHaveBeenCalledExactlyOnceWith(oldTask.uuid, undefined);
  });
  it("refetches the current scope when a move started under the old scope finishes", async () => {
    const oldScope = { proposalUuids: ["old"], ideaUuid: null };
    const newScope = { proposalUuids: ["new"], ideaUuid: null };
    const props = {
      projectUuid: "p",
      initialBoard: { tasks: [task], hiddenDoneCount: 0, doneVisibleDays: 7 },
      currentUserUuid: "u",
      openQuestionTasks: new Set<string>(),
      onTaskSelect: vi.fn(),
      onPanelClose: vi.fn(),
      onTaskUnavailable: vi.fn(),
    };
    let finishMove!: (result: { success: boolean }) => void;
    mocks.move.mockReturnValue(new Promise((resolve) => { finishMove = resolve; }));
    mocks.fetchBoard.mockResolvedValue({ success: true, data: { ...props.initialBoard, tasks: [] } });
    const { rerender } = render(<KanbanBoard {...props} scope={oldScope} initialScopeKey="proposalUuids=old" />);

    let moveCompletion: Promise<void> | undefined;
    act(() => {
      moveCompletion = mocks.onDragEnd?.({
        draggableId: task.uuid,
        source: { droppableId: "in_progress", index: 0 },
        destination: { droppableId: "to_verify", index: 0 },
      } as DropResult);
    });
    await act(async () => { rerender(<KanbanBoard {...props} scope={newScope} initialScopeKey="proposalUuids=old" />); });
    await act(async () => {
      finishMove({ success: true });
      await moveCompletion;
    });
    expect(mocks.fetchBoard.mock.calls).toEqual([["p", newScope], ["p", newScope]]);
  });

  it.each([
    { initialScopeKey: "proposalUuids=old", refreshOnMount: false },
    { initialScopeKey: "proposalUuids=new", refreshOnMount: true },
  ])("refreshes on mount with %o when the snapshot may be stale", async (snapshotProps) => {
    const props = {
      projectUuid: "p",
      initialBoard: { tasks: [task], hiddenDoneCount: 7, doneVisibleDays: 7 },
      currentUserUuid: "u",
      openQuestionTasks: new Set<string>(),
      onTaskSelect: vi.fn(),
      onPanelClose: vi.fn(),
      onTaskUnavailable: vi.fn(),
    };
    const scope = { proposalUuids: ["new"], ideaUuid: null };
    mocks.fetchBoard.mockResolvedValue({
      success: true, data: { tasks: [], hiddenDoneCount: 0, doneVisibleDays: 7 },
    });
    await act(async () => { render(<KanbanBoard {...props} scope={scope} {...snapshotProps} />); });
    expect(mocks.fetchBoard).toHaveBeenCalledOnce();
    expect(mocks.fetchBoard).toHaveBeenCalledWith("p", scope);
    expect(screen.queryByText("7 older hidden")).toBeNull();
  });

  it("loads cached-card badges before a remount refresh and retains them when a later read fails", async () => {
    let finishMount!: (result: { success: boolean }) => void;
    let finishBadges!: (result: { success: boolean; data?: Record<string, number> }) => void;
    mocks.fetchBoard
      .mockReturnValueOnce(new Promise((resolve) => { finishMount = resolve; }))
      .mockResolvedValueOnce({ success: false });
    mocks.fetchWorkerCounts.mockReturnValueOnce(new Promise((resolve) => { finishBadges = resolve; }));
    render(<React.StrictMode><KanbanBoard
      projectUuid="p"
      initialBoard={{ tasks: [task], hiddenDoneCount: 2, doneVisibleDays: 7 }}
      refreshOnMount
      currentUserUuid="u"
      openQuestionTasks={new Set()}
      onTaskSelect={vi.fn()}
      onPanelClose={vi.fn()}
      onTaskUnavailable={vi.fn()}
    /></React.StrictMode>);
    expect(mocks.fetchBoard).toHaveBeenCalledOnce();
    expect(mocks.fetchWorkerCounts).toHaveBeenCalledOnce();
    expect(mocks.fetchWorkerCounts).toHaveBeenCalledWith("p", [task.uuid]);
    expect(mocks.fetchWorkerCounts.mock.invocationCallOrder[0]).toBeLessThan(mocks.fetchBoard.mock.invocationCallOrder[0]);
    await act(async () => { await mocks.refetch?.(); });
    await act(async () => { finishBadges({ success: true, data: { [task.uuid]: 1 } }); });
    expect(screen.getByText("sessions.workerCount")).toBeTruthy();
    await act(async () => { finishMount({ success: false }); });
    expect(screen.getByText(task.title)).toBeTruthy();
    expect(screen.getByText("2 older hidden")).toBeTruthy();
    expect(screen.getByText("sessions.workerCount")).toBeTruthy();
  });

  it("retains an overlapping card's badge when a new scope's badge read fails", async () => {
    const overlapping = { ...task, proposalUuid: "new" };
    const props = {
      projectUuid: "p",
      initialBoard: { tasks: [overlapping], hiddenDoneCount: 0, doneVisibleDays: 7 },
      currentUserUuid: "u",
      openQuestionTasks: new Set<string>(),
      onTaskSelect: vi.fn(),
      onPanelClose: vi.fn(),
      onTaskUnavailable: vi.fn(),
    };
    mocks.fetchWorkerCounts
      .mockResolvedValueOnce({ success: true, data: { [task.uuid]: 1 } })
      .mockResolvedValueOnce({ success: false });
    mocks.fetchBoard.mockResolvedValue({ success: true, data: props.initialBoard });
    const { rerender } = render(<KanbanBoard {...props} />);
    expect(await screen.findByText("sessions.workerCount")).toBeTruthy();

    await act(async () => {
      rerender(<KanbanBoard {...props} scope={{ proposalUuids: ["new"], ideaUuid: null }} />);
    });
    expect(mocks.fetchWorkerCounts).toHaveBeenCalledTimes(2);
    expect(screen.getByText("sessions.workerCount")).toBeTruthy();
  });

  it("ignores a late intermediate badge response while the latest filter loads", async () => {
    const overlapping = { ...task, ideaUuid: "shared" };
    const props = {
      projectUuid: "p",
      initialBoard: { tasks: [overlapping], hiddenDoneCount: 0, doneVisibleDays: 7 },
      currentUserUuid: "u",
      openQuestionTasks: new Set<string>(),
      onTaskSelect: vi.fn(),
      onPanelClose: vi.fn(),
      onTaskUnavailable: vi.fn(),
    };
    const intermediate = Promise.withResolvers<{ success: boolean; data: Record<string, number> }>();
    const latest = Promise.withResolvers<{ success: boolean; data: typeof props.initialBoard }>();
    mocks.fetchWorkerCounts
      .mockResolvedValueOnce({ success: true, data: { [task.uuid]: 1 } })
      .mockReturnValueOnce(intermediate.promise)
      .mockResolvedValueOnce({ success: false });
    mocks.fetchBoard
      .mockResolvedValueOnce({ success: true, data: { ...props.initialBoard, tasks: [] } })
      .mockReturnValueOnce(latest.promise);
    const { rerender } = render(<KanbanBoard {...props} />);
    expect(await screen.findByText("sessions.workerCount")).toBeTruthy();

    await act(async () => {
      rerender(<KanbanBoard {...props} scope={{ proposalUuids: ["other"], ideaUuid: null }} />);
    });
    expect(mocks.fetchWorkerCounts).toHaveBeenCalledTimes(2);
    await act(async () => {
      rerender(<KanbanBoard {...props} scope={{ proposalUuids: [], ideaUuid: "shared" }} />);
    });
    await act(async () => { intermediate.resolve({ success: true, data: {} }); });
    await act(async () => { latest.resolve({ success: true, data: props.initialBoard }); });
    expect(screen.getByText("sessions.workerCount")).toBeTruthy();
  });

  it("keeps an open detail current after its finished card ages out", async () => {
    const listTask = { ...task, status: "done", title: "Original list title" };
    const boardTask = { ...listTask, title: "Newer card title", acceptanceCriteriaItems: [] };
    const detail = { ...boardTask, title: "Current detail title", project: { uuid: "p" }, acceptanceCriteriaItems: [] };
    let finishLookup!: (response: unknown) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { finishLookup = resolve; })));
    render(<KanbanBoard
      projectUuid="p"
      initialBoard={{ tasks: [boardTask], hiddenDoneCount: 0, doneVisibleDays: 7 }}
      selectedTaskUuid={boardTask.uuid}
      currentUserUuid="u"
      openQuestionTasks={new Set()}
      onTaskSelect={vi.fn()}
      onPanelClose={vi.fn()}
      onTaskUnavailable={vi.fn()}
    />);
    const panel = within(screen.getByRole("complementary"));
    expect(panel.getByText(boardTask.title)).toBeTruthy();

    mocks.fetchBoard.mockResolvedValue({
      success: true, data: { tasks: [], hiddenDoneCount: 1, doneVisibleDays: 7 },
    });
    await act(async () => { await mocks.refetch?.(); });
    expect(panel.getByText(boardTask.title)).toBeTruthy();
    expect(screen.queryByText(listTask.title)).toBeNull();

    await act(async () => { finishLookup({ ok: true, json: async () => ({ data: detail }) }); });
    expect(panel.getByText(detail.title)).toBeTruthy();
    expect(mocks.detail.mock.lastCall?.[0].acceptanceCriteriaItems).toBe(boardTask.acceptanceCriteriaItems);
  });

  it("shows the current status after a refused reopen without a task event", async () => {
    const done = { ...task, status: "done" };
    render(<KanbanBoard
      projectUuid="p"
      initialBoard={{ tasks: [done], hiddenDoneCount: 0, doneVisibleDays: 7 }}
      selectedTaskUuid={done.uuid}
      currentUserUuid="u"
      openQuestionTasks={new Set()}
      onTaskSelect={vi.fn()}
      onPanelClose={vi.fn()}
      onTaskUnavailable={vi.fn()}
    />);
    expect(mocks.detail.mock.lastCall?.[0].status).toBe("done");

    mocks.fetchBoard.mockResolvedValue({
      success: true, data: { tasks: [{ ...done, status: "closed" }], hiddenDoneCount: 0, doneVisibleDays: 7 },
    });
    await act(async () => { mocks.refuseReopen?.(); });
    expect(mocks.detail.mock.lastCall?.[0].status).toBe("closed");
  });

  it("hides the previous scope during a failed filter change", async () => {
    const props = {
      projectUuid: "p",
      initialBoard: { tasks: [task], hiddenDoneCount: 2, doneVisibleDays: 7 },
      currentUserUuid: "u",
      openQuestionTasks: new Set<string>(),
      onTaskSelect: vi.fn(),
      onPanelClose: vi.fn(),
      onTaskUnavailable: vi.fn(),
    };
    const { rerender } = render(<KanbanBoard {...props} />);
    let finishRead!: (result: { success: boolean }) => void;
    mocks.fetchBoard.mockReturnValue(new Promise((resolve) => { finishRead = resolve; }));
    rerender(<KanbanBoard {...props} scope={{ proposalUuids: ["new"], ideaUuid: null }} />);
    expect(screen.queryByText(task.title)).toBeNull();
    expect(screen.queryByText("2 older hidden")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("tasks.loadingTasks");
    await act(async () => { finishRead({ success: false }); });
    expect(screen.getByRole("alert").textContent).toBe("common.genericError");
    expect(screen.queryByText(task.title)).toBeNull();
  });

  it.each([true, false])("keeps the selected detail mounted during a failed scope change with a list seed: %s", async (hasListSeed) => {
    const selected = { ...task, ideaUuid: "idea" };
    const props = {
      projectUuid: "p",
      initialBoard: { tasks: [selected], hiddenDoneCount: 0, doneVisibleDays: 7 },
      currentUserUuid: "u",
      openQuestionTasks: new Set<string>(),
      selectedTaskUuid: selected.uuid,
      selectedListTask: hasListSeed ? { ...selected, title: "Older list title" } : undefined,
      onTaskSelect: vi.fn(),
      onPanelClose: vi.fn(),
      onTaskUnavailable: vi.fn(),
    };
    const lookup = vi.fn().mockResolvedValue({
      ok: true, json: async () => ({ data: { ...selected, project: { uuid: "p" } } }),
    });
    vi.stubGlobal("fetch", lookup);
    let finishRead!: (result: { success: boolean }) => void;
    mocks.fetchBoard.mockReturnValue(new Promise((resolve) => { finishRead = resolve; }));
    const { rerender } = render(<KanbanBoard {...props} />);
    const panel = screen.getByRole("complementary");

    await act(async () => { rerender(<KanbanBoard {...props} scope={{ proposalUuids: [], ideaUuid: "idea" }} />); });
    expect(screen.getByRole("status").textContent).toBe("tasks.loadingTasks");
    expect(screen.getByRole("complementary")).toBe(panel);
    expect(panel.textContent).toBe(selected.title);
    expect(lookup).toHaveBeenCalledWith(`/api/tasks/${selected.uuid}`, expect.any(Object));
    await act(async () => { finishRead({ success: false }); });
    expect(screen.getByRole("alert").textContent).toBe("common.genericError");
    expect(screen.getByRole("complementary")).toBe(panel);
  });

  it("does not restore an older list copy when the last known task is outside the new scope", async () => {
    const recent = { ...task, title: "Fresh title", proposalUuid: "old" };
    const props = {
      projectUuid: "p",
      initialBoard: { tasks: [recent], hiddenDoneCount: 0, doneVisibleDays: 7 },
      currentUserUuid: "u",
      openQuestionTasks: new Set<string>(),
      selectedTaskUuid: recent.uuid,
      selectedListTask: { ...recent, title: "Stale title", proposalUuid: "new" },
      onTaskSelect: vi.fn(),
      onPanelClose: vi.fn(),
      onTaskUnavailable: vi.fn(),
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    mocks.fetchBoard.mockResolvedValue({ success: false });
    const { rerender } = render(<KanbanBoard {...props} />);
    expect(screen.getByRole("complementary").textContent).toBe(recent.title);

    await act(async () => {
      rerender(<KanbanBoard {...props} scope={{ proposalUuids: ["new"], ideaUuid: null }} />);
    });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByText("Stale title")).toBeNull();
  });

  it.each([
    { refusal: { gateBlocked: true, unresolvedCriteria: [] }, toast: undefined, switchedView: false },
    { refusal: { error: "An open question blocks the move", openRoundNumber: 2 }, toast: "questions.submitBlocked", switchedView: false },
    { refusal: { error: "An open question blocks the move", openRoundNumber: 2 }, toast: "questions.submitBlocked", switchedView: true },
  ])("handles a late move refusal after navigation: $refusal, view change: $switchedView", async ({ refusal, toast, switchedView }) => {
    const props = {
      projectUuid: "p",
      initialBoard: { tasks: [task], hiddenDoneCount: 0, doneVisibleDays: 7 },
      currentUserUuid: "u",
      openQuestionTasks: new Set<string>(),
      onTaskSelect: vi.fn(),
      onPanelClose: vi.fn(),
      onTaskUnavailable: vi.fn(),
    };
    let finishMove!: (result: unknown) => void;
    mocks.move.mockReturnValue(new Promise((resolve) => { finishMove = resolve; }));
    mocks.fetchBoard.mockResolvedValue({ success: true, data: { ...props.initialBoard, tasks: [] } });
    const { rerender, unmount } = render(<KanbanBoard {...props} />);
    let moveCompletion: Promise<void> | undefined;
    act(() => {
      moveCompletion = mocks.onDragEnd?.({
        draggableId: task.uuid,
        source: { droppableId: "in_progress", index: 0 },
        destination: { droppableId: "to_verify", index: 0 },
      } as DropResult);
    });
    if (switchedView) {
      unmount();
    } else {
      await act(async () => { rerender(<KanbanBoard {...props} scope={{ proposalUuids: ["new"], ideaUuid: null }} />); });
    }
    await act(async () => {
      finishMove({ success: false, ...refusal });
      await moveCompletion;
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    if (toast) {
      expect(mocks.toastError).toHaveBeenCalledWith(toast);
    } else {
      expect(mocks.toastError).not.toHaveBeenCalled();
    }
  });

});

describe("KanbanBoard — story points on a card", () => {
  afterEach(cleanup);
  const cardText = (storyPoints: number | null) => {
    render(
      <KanbanBoard projectUuid="p" initialBoard={{ tasks: [{ ...task, storyPoints }], hiddenDoneCount: 0, doneVisibleDays: 7 }} currentUserUuid="u" openQuestionTasks={new Set()} onTaskSelect={vi.fn()} onPanelClose={vi.fn()} onTaskUnavailable={vi.fn()} />,
    );
    const text = screen.getByRole("heading", { name: "T" }).parentElement!.textContent;
    cleanup();
    return text;
  };

  it("shows the hours for an estimate above 0, and nothing for 0 or none", () => {
    const none = cardText(null);
    expect(cardText(5)).toContain("5h");
    expect(none).not.toContain("5h");
    expect(cardText(0)).toBe(none);
  });
});

// The total of a column's cards, without the digits that binary floating point adds to a sum.
describe("KanbanBoard — hours in a column header", () => {
  afterEach(cleanup);
  const renderBoard = (cards: [status: string, storyPoints: number | null][]) => {
    const tasks = cards.map(([status, storyPoints], index) => ({ ...task, uuid: `t${index}`, status, storyPoints }));
    render(
      <KanbanBoard projectUuid="p" initialBoard={{ tasks, hiddenDoneCount: 0, doneVisibleDays: 7 }} currentUserUuid="u" openQuestionTasks={new Set()} onTaskSelect={vi.fn()} onPanelClose={vi.fn()} onTaskUnavailable={vi.fn()} />,
    );
  };

  it.each<[string, (number | null)[], string[]]>([
    ["0.1 + 0.2 as 0.3", [0.1, 0.2], ["0.3h", "0.1h", "0.2h"]],
    ["0.7 + 0.1 as 0.8", [0.7, 0.1], ["0.8h", "0.7h", "0.1h"]],
    ["halves as they are", [0.5, 2, null], ["2.5h", "0.5h", "2h"]],
  ])("shows a column total of %s", (_name, points, shown) => {
    renderBoard(points.map((storyPoints) => ["in_progress", storyPoints]));
    // Every text in the board that reads as hours: the column total, then its cards.
    expect(screen.getAllByText(/^[\d.e+-]+h$/).map((element) => element.textContent)).toEqual(shown);
  });

  it("shows no total for a column whose cards have no story points", () => {
    renderBoard([["in_progress", null], ["open", 0]]);
    expect(screen.queryAllByText(/h$/)).toEqual([]);
  });
});
