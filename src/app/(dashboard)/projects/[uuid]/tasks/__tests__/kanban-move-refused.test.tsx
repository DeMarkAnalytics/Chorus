// @vitest-environment jsdom
// A kanban move the server refuses without a dialog (e.g. OPEN_QUESTION_ROUND) shows its error.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { DropResult } from "@hello-pangea/dnd";

const mocks = vi.hoisted(() => ({
  move: vi.fn(),
  fetchTasks: vi.fn(),
  toastError: vi.fn(),
  onDragEnd: null as null | ((r: DropResult) => Promise<void>),
}));

vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({
  getOpenQuestionTargetsAction: vi.fn(async () => ({ success: true, data: [] })),
  getQuestionRoundsAction: vi.fn(async () => ({ success: true, data: { rounds: [], open: false, pendingRoundUuid: null, viewer: { type: "user", uuid: "u" } } })),
}));
vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children, onDragEnd }: { children: React.ReactNode; onDragEnd: (r: DropResult) => Promise<void> }) => {
    mocks.onDragEnd = onDragEnd;
    return <div>{children}</div>;
  },
  Droppable: ({ children }: { children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <>{children({ innerRef: () => {}, droppableProps: {}, placeholder: null }, { isDraggingOver: false })}</>,
  Draggable: () => null,
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: vi.fn() } }));
vi.mock("next-intl", () => ({ useTranslations: () => (k: string) => k }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: () => {} }));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("../actions", () => ({
  moveTaskToColumnAction: mocks.move,
  forceMoveTaskToColumnAction: vi.fn(),
  fetchTasksAction: mocks.fetchTasks,
}));
vi.mock("../session-actions", () => ({ getBatchWorkerCountsAction: vi.fn(async () => ({ success: true, data: {} })) }));
vi.mock("../task-detail-panel", () => ({ TaskDetailPanel: () => null }));

import { KanbanBoard } from "../kanban-board";

const task = {
  uuid: "t1", title: "T", description: null, status: "in_progress", priority: "medium",
  storyPoints: null, proposalUuid: null, assignee: null,
};

async function drag(to: string) {
  render(
    <KanbanBoard projectUuid="p" initialTasks={[task]} currentUserUuid="u" openQuestionTasks={new Set()} onTaskSelect={vi.fn()} onPanelClose={vi.fn()} />,
  );
  await act(async () => {
    await mocks.onDragEnd!({
      draggableId: "t1",
      source: { droppableId: "in_progress", index: 0 },
      destination: { droppableId: to, index: 0 },
    } as DropResult);
  });
}

describe("KanbanBoard — refused move", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it("toasts the OPEN_QUESTION_ROUND message and does not refetch", async () => {
    const message = "Task t1 has an open question round (round-1); answer or close it first.";
    mocks.move.mockResolvedValue({ success: false, error: message });
    await drag("to_verify");
    expect(mocks.toastError).toHaveBeenCalledWith(message);
    expect(mocks.fetchTasks).not.toHaveBeenCalled();
  });

  it("toasts the translated reason when the refusal names the open round", async () => {
    mocks.move.mockResolvedValue({ success: false, error: "OPEN_QUESTION_ROUND: raw", openRoundNumber: 2 });
    await drag("to_verify");
    expect(mocks.toastError).toHaveBeenCalledWith("questions.submitBlocked");
  });

  it("keeps the gate dialog for a criteria refusal, without a toast", async () => {
    mocks.move.mockResolvedValue({ success: false, error: "gate", gateBlocked: true, unresolvedCriteria: [] });
    await drag("to_verify");
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(screen.getByText("acceptanceCriteria.dismiss")).toBeTruthy();
  });
});
