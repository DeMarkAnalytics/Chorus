// @vitest-environment jsdom
// Dropping a card from To Verify on Done asks for a confirmation only when a review warning applies.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BeforeCapture, DragUpdate, DropResult } from "@hello-pangea/dnd";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  move: vi.fn(),
  verify: vi.fn(),
  notice: vi.fn(),
  fetchBoard: vi.fn(),
  refetch: null as null | (() => Promise<void>),
  toast: vi.fn(),
  start: null as null | ((s: BeforeCapture) => void),
  update: null as null | ((u: DragUpdate) => void),
  end: null as null | ((r: DropResult) => Promise<void>),
}));

vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children, onBeforeCapture, onDragUpdate, onDragEnd }: {
    children: React.ReactNode; onBeforeCapture: (s: BeforeCapture) => void; onDragUpdate: (u: DragUpdate) => void;
    onDragEnd: (r: DropResult) => Promise<void>;
  }) => {
    mocks.start = onBeforeCapture;
    mocks.update = onDragUpdate;
    mocks.end = onDragEnd;
    return <div>{children}</div>;
  },
  Droppable: ({ children, droppableId }: { droppableId: string; children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <div data-testid={`column-${droppableId}`}>{children({ innerRef: () => {}, droppableProps: {}, placeholder: null }, { isDraggingOver: false })}</div>,
  Draggable: ({ children, isDragDisabled }: { isDragDisabled: boolean; children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <div data-testid="card" data-drag-disabled={isDragDisabled}>{children({ draggableProps: {}, dragHandleProps: {} }, { isDragging: false })}</div>,
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toast, info: vi.fn() } }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: (_: string, refetch: () => Promise<void>) => { mocks.refetch = refetch; } }));
vi.mock("@/components/ui/presence-indicator", () => ({ PresenceIndicator: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("@/app/(dashboard)/projects/review-notice", () => ({ loadReviewNotice: mocks.notice }));
vi.mock("@/app/(dashboard)/pending/actions", () => ({ getTaskAcceptanceScopeAction: vi.fn() }));
vi.mock("../actions", () => ({ moveTaskToColumnAction: mocks.move, forceMoveTaskToColumnAction: vi.fn(), fetchBoardTasksAction: mocks.fetchBoard }));
vi.mock("../[taskUuid]/actions", () => ({ verifyTaskAction: mocks.verify }));
vi.mock("../session-actions", () => ({ getBoardWorkerCountsAction: vi.fn(async () => ({ success: false })) }));
vi.mock("../task-detail-panel", () => ({ TaskDetailPanel: () => null }));
const pendingList = vi.hoisted(() => ({ refreshAll: vi.fn() }));
vi.mock("@/contexts/pending-count-context", () => ({
  usePendingCount: () => ({ count: 0, generation: 0, refresh: vi.fn(), refreshAll: pendingList.refreshAll }),
}));

import { KanbanBoard } from "../kanban-board";

const task = {
  uuid: "t1", title: "Add the month picker", description: null, status: "to_verify", priority: "medium",
  storyPoints: null, proposalUuid: null, assignee: null, acceptanceCriteriaItems: [{ required: true, status: "passed" }] as never,
};
const from = { droppableId: "to_verify", index: 0 };

function renderBoard(tasks = [task]) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <KanbanBoard projectUuid="p" initialBoard={{ tasks, hiddenDoneCount: 0, doneVisibleDays: 7 }} currentUserUuid="u" openQuestionTasks={new Set()} onTaskSelect={vi.fn()} onPanelClose={vi.fn()} onTaskUnavailable={vi.fn()} />
    </NextIntlClientProvider>,
  );
}
const pickUp = () => act(async () => mocks.start!({ draggableId: "t1", mode: "FLUID" }));
const hover = (column: string) => act(async () => mocks.update!({ draggableId: "t1", source: from, destination: { droppableId: column, index: 0 } } as DragUpdate));
const end = (draggableId: string, to = "done") => mocks.end!({ draggableId, source: from, destination: { droppableId: to, index: 0 } } as DropResult);
const drop = (to = "done") => act(() => end("t1", to));
const cardIn = (column: string) => within(screen.getByTestId(`column-${column}`)).queryByText(task.title) !== null;

describe("KanbanBoard — dropping a card on Done", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchBoard.mockResolvedValue({ success: false });
    mocks.move.mockResolvedValue({ success: true });
  });
  afterEach(cleanup);

  it("moves the card at once when no warning applies, with the status loaded while it is over Done", async () => {
    mocks.notice.mockResolvedValue(null);
    renderBoard();
    await pickUp();
    await hover("in_progress");
    expect(mocks.notice).not.toHaveBeenCalled();
    await hover("done");
    expect(mocks.notice).toHaveBeenCalledWith("task", "t1");
    await drop();
    expect(mocks.notice).toHaveBeenCalledTimes(1);
    expect(mocks.move).toHaveBeenCalledWith("t1", "done", "p", "to_verify");
    expect(cardIn("done")).toBe(true);
    expect(screen.queryByTestId("verify-task-dialog")).toBeNull();
  });

  it.each(["selfReview", "noPass", "loadFailed"] as const)("opens the Verify dialog for %s and moves the card only once it is confirmed", async (kind) => {
    mocks.notice.mockResolvedValue(kind);
    mocks.verify.mockResolvedValue({ success: true });
    renderBoard();
    await pickUp();
    await drop();
    const dialog = within(screen.getByTestId("verify-task-dialog"));
    expect(dialog.getByTestId("review-notice")).toBeTruthy();
    expect(dialog.getByText("1/1 acceptance criteria passed")).toBeTruthy();
    expect(cardIn("to_verify")).toBe(true);
    expect(mocks.verify).not.toHaveBeenCalled();

    fireEvent.click(dialog.getByTestId("verify-task-confirm"));
    await waitFor(() => expect(cardIn("done")).toBe(true));
    expect(mocks.verify).toHaveBeenCalledWith("t1", "to_verify");
    expect(mocks.move).not.toHaveBeenCalled();
    expect(mocks.fetchBoard).toHaveBeenCalled();
    expect(screen.queryByTestId("verify-task-dialog")).toBeNull();
  });

  it.each([false, true])("unlocks a dropped card after the deadline (task finished meanwhile: %s)", async (finished) => {
    const { loadReviewNotice, REVIEW_NOTICE_TIMEOUT_MS } =
      await vi.importActual<typeof import("@/app/(dashboard)/projects/review-notice")>("@/app/(dashboard)/projects/review-notice");
    mocks.notice.mockImplementation(loadReviewNotice);
    const request = vi.fn((_url: string, { signal }: RequestInit) => new Promise((_resolve, reject) => {
      signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
    }));
    vi.stubGlobal("fetch", request);
    mocks.verify.mockResolvedValue({ success: true });
    vi.useFakeTimers();
    try {
      renderBoard();
      let dropped!: Promise<void>;
      await act(async () => { dropped = end("t1"); });
      expect(screen.getByTestId("card").dataset.dragDisabled).toBe("true");
      expect(screen.queryByTestId("verify-task-dialog")).toBeNull();

      if (finished) {
        mocks.fetchBoard.mockResolvedValue({
          success: true,
          data: { tasks: [{ ...task, status: "done" }], hiddenDoneCount: 0, doneVisibleDays: 7 },
        });
        await act(async () => { await mocks.refetch!(); });
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REVIEW_NOTICE_TIMEOUT_MS);
        await dropped;
      });

      expect(screen.getByTestId("card").dataset.dragDisabled).toBe("false");
      if (finished) {
        expect(screen.queryByTestId("verify-task-dialog")).toBeNull();
        expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(en.tasks.statusChanged);
        expect(mocks.fetchBoard).toHaveBeenCalledTimes(2);
        expect(mocks.verify).not.toHaveBeenCalled();
        expect(mocks.move).not.toHaveBeenCalled();
        return;
      }
      const dialog = within(screen.getByTestId("verify-task-dialog"));
      expect(dialog.getByText("Could not load the review status.")).toBeTruthy();
      expect(dialog.getByText("1/1 acceptance criteria passed")).toBeTruthy();
      expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
      await act(async () => { fireEvent.click(dialog.getByTestId("verify-task-confirm")); });
      expect(mocks.verify).toHaveBeenCalledExactlyOnceWith("t1", "to_verify");
      expect(cardIn("done")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("finishes a drop without a review warning after leaving the board", async () => {
    const notice = Promise.withResolvers<null>();
    mocks.notice.mockReturnValue(notice.promise);
    renderBoard();
    let dropped!: Promise<void>;
    await act(async () => { dropped = end("t1"); });
    cleanup();
    await act(async () => {
      notice.resolve(null);
      await dropped;
    });
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith("t1", "done", "p", "to_verify");
  });

  it("leaves the card where it is on Cancel", async () => {
    mocks.notice.mockResolvedValue("noPass");
    renderBoard();
    await drop();
    fireEvent.click(screen.getByText(en.pending.dialog.cancel));
    await waitFor(() => expect(screen.queryByTestId("verify-task-dialog")).toBeNull());
    expect(cardIn("to_verify")).toBe(true);
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.move).not.toHaveBeenCalled();
  });

  it("keeps the card and the dialog when the verification is refused", async () => {
    mocks.notice.mockResolvedValue("noPass");
    mocks.verify.mockResolvedValue({ success: false, error: "Task is not in to_verify status" });
    renderBoard();
    await drop();
    fireEvent.click(screen.getByTestId("verify-task-confirm"));
    expect((await screen.findByRole("alert")).textContent).toBe("Task is not in to_verify status");
    expect(cardIn("to_verify")).toBe(true);
  });

  it("can't be dragged again while its status loads, and says so when the task changed meanwhile", async () => {
    const notice = Promise.withResolvers<null>();
    mocks.notice.mockReturnValue(notice.promise);
    mocks.move.mockResolvedValue({ success: false, error: "Task status changed", reason: "statusChanged" });
    renderBoard();
    await pickUp();
    let dropped!: Promise<void>;
    await act(async () => { dropped = end("t1"); });
    expect(screen.getByTestId("card").dataset.dragDisabled).toBe("true");
    expect(mocks.move).not.toHaveBeenCalled();

    await act(async () => { notice.resolve(null); await dropped; });
    expect(screen.getByTestId("card").dataset.dragDisabled).toBe("false");
    expect(mocks.toast).toHaveBeenCalledWith(en.tasks.statusChanged);
    expect(cardIn("to_verify")).toBe(true);
    expect(mocks.fetchBoard).toHaveBeenCalled();
  });

  it.each(["open", "assigned", "in_progress"])("submits a card shown as %s only while the task still has that status", async (status) => {
    renderBoard([{ ...task, status }]);
    await drop();
    expect(mocks.move).toHaveBeenCalledWith("t1", "done", "p", status);
    expect(mocks.notice).not.toHaveBeenCalled();
    expect(cardIn("to_verify")).toBe(true);
  });

  it("keeps each card locked until its own status is there", async () => {
    const first = Promise.withResolvers<null>();
    const second = Promise.withResolvers<null>();
    mocks.notice.mockImplementation((_type: string, uuid: string) => (uuid === "t1" ? first : second).promise);
    mocks.move.mockResolvedValue({ success: false, error: "no" });
    renderBoard([task, { ...task, uuid: "t2", title: "Second" }]);
    const locked = () => screen.getAllByTestId("card").map((card) => card.dataset.dragDisabled);
    let drops!: Promise<void>[];
    await act(async () => { drops = [end("t1")]; });
    await act(async () => { drops.push(end("t2")); });
    expect(locked()).toEqual(["true", "true"]);
    await act(async () => { second.resolve(null); await drops[1]; });
    expect(locked()).toEqual(["true", "false"]);
    await act(async () => { first.resolve(null); await drops[0]; });
    expect(locked()).toEqual(["false", "false"]);
  });

  it("asks about a second card only after the first one is answered", async () => {
    const second = Promise.withResolvers<"noPass">();
    mocks.notice.mockImplementation((_type: string, uuid: string) => uuid === "t1" ? Promise.resolve("noPass") : second.promise);
    mocks.verify.mockResolvedValueOnce({ success: false, error: "refused" }).mockResolvedValue({ success: true });
    renderBoard([task, { ...task, uuid: "t2", title: "Second" }]);
    const dialog = () => screen.getByTestId("verify-task-dialog").textContent;
    let dropped!: Promise<void>;
    await act(async () => { dropped = end("t2"); });
    await drop();
    fireEvent.click(screen.getByTestId("verify-task-confirm"));
    await screen.findByRole("alert");
    await act(async () => { second.resolve("noPass"); await dropped; });
    expect(dialog()).toContain(task.title);

    fireEvent.click(screen.getByTestId("verify-task-confirm"));
    await waitFor(() => expect(dialog()).toContain("Second"));
    expect(mocks.verify.mock.calls).toEqual([["t1", "to_verify"], ["t1", "to_verify"]]);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByText(en.pending.dialog.cancel));
    await waitFor(() => expect(screen.queryByTestId("verify-task-dialog")).toBeNull());
    expect(mocks.verify).toHaveBeenCalledTimes(2);
  });

  // The card may have been finished during the drag, so the column it came from doesn't matter.
  it.each(["to_verify", "done"])("leaves a finished task alone when its card is dropped on Done from %s", async (droppableId) => {
    renderBoard([{ ...task, status: "done" }]);
    await act(() => mocks.end!({ draggableId: "t1", source: { droppableId, index: 0 }, destination: { droppableId: "done", index: 1 } } as DropResult));
    expect(mocks.move).not.toHaveBeenCalled();
    expect(mocks.notice).not.toHaveBeenCalled();
  });

  it("asks again on the next drag", async () => {
    mocks.notice.mockResolvedValueOnce("noPass").mockResolvedValueOnce(null);
    renderBoard();
    await pickUp();
    await hover("done");
    await drop();
    fireEvent.click(screen.getByText(en.pending.dialog.cancel));
    await waitFor(() => expect(screen.queryByTestId("verify-task-dialog")).toBeNull());
    await pickUp();
    await drop();
    expect(cardIn("done")).toBe(true);
  });

  it("does not wait for the review status on a move to another column", async () => {
    mocks.notice.mockReturnValue(new Promise(() => {}));
    renderBoard();
    await pickUp();
    await hover("done");
    await drop("in_progress");
    expect(mocks.move).toHaveBeenCalledWith("t1", "in_progress", "p", "to_verify");
    expect(cardIn("in_progress")).toBe(true);
  });
});

describe("KanbanBoard — a move and the Pending page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchBoard.mockResolvedValue({ success: false });
  });
  afterEach(cleanup);

  /** Drops the card that waits for verification on In Progress. The save stays open until `save` is resolved. */
  async function moveWithOpenSave() {
    const save = Promise.withResolvers<{ success: boolean; error?: string }>();
    mocks.move.mockReturnValue(save.promise);
    renderBoard();
    let dropped!: Promise<void>;
    await act(async () => { dropped = end("t1", "in_progress"); });
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith("t1", "in_progress", "p", "to_verify");
    return { save, dropped };
  }

  it("has the Pending page read its list again after a move, also after leaving the board during the save", async () => {
    const { save, dropped } = await moveWithOpenSave();
    expect(pendingList.refreshAll).not.toHaveBeenCalled();
    cleanup();
    await act(async () => {
      save.resolve({ success: true });
      await dropped;
    });
    expect(pendingList.refreshAll).toHaveBeenCalledTimes(1);
  });

  it("leaves the Pending list alone when the move is refused", async () => {
    const { save, dropped } = await moveWithOpenSave();
    await act(async () => {
      save.resolve({ success: false, error: "refused" });
      await dropped;
    });
    expect(pendingList.refreshAll).not.toHaveBeenCalled();
  });

  it("has the Pending page read its list again after a verification on the board, also after leaving it during the save", async () => {
    mocks.notice.mockResolvedValue("noPass");
    const save = Promise.withResolvers<{ success: boolean }>();
    mocks.verify.mockReturnValue(save.promise);
    renderBoard();
    await pickUp();
    await drop();
    fireEvent.click(within(screen.getByTestId("verify-task-dialog")).getByTestId("verify-task-confirm"));
    await waitFor(() => expect(mocks.verify).toHaveBeenCalledTimes(1));
    expect(pendingList.refreshAll).not.toHaveBeenCalled();
    cleanup();
    await act(async () => save.resolve({ success: true }));
    expect(pendingList.refreshAll).toHaveBeenCalledTimes(1);
  });
});
