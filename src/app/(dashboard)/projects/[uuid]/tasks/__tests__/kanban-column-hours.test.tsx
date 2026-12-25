// @vitest-environment jsdom
// The hours in a column header are the total of its cards, without the digits that binary floating point adds to a sum.
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({
  getOpenQuestionTargetsAction: vi.fn(async () => ({ success: true, data: [] })),
  getQuestionRoundsAction: vi.fn(async () => ({ success: true, data: { rounds: [], open: false, pendingRoundUuid: null, viewer: { type: "user", uuid: "u" } } })),
}));
vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Droppable: ({ children, droppableId }: { children: (p: unknown, s: unknown) => React.ReactNode; droppableId: string }) =>
    <section aria-label={droppableId}>{children({ innerRef: () => {}, droppableProps: {}, placeholder: null }, { isDraggingOver: false })}</section>,
  Draggable: ({ children }: { children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <>{children({ draggableProps: {}, dragHandleProps: {} }, { isDragging: false })}</>,
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: () => {} }));
vi.mock("@/components/ui/presence-indicator", () => ({ PresenceIndicator: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("../actions", () => ({ moveTaskToColumnAction: vi.fn(), forceMoveTaskToColumnAction: vi.fn(), fetchBoardTasksAction: vi.fn() }));
vi.mock("../session-actions", () => ({ getBoardWorkerCountsAction: vi.fn(async () => ({ success: false })) }));
vi.mock("../task-detail-panel", () => ({ TaskDetailPanel: () => null }));

import { KanbanBoard } from "../kanban-board";

afterEach(cleanup);

const task = (uuid: string, status: string, storyPoints: number | null) => ({
  uuid, title: uuid, description: null, status, priority: "medium", storyPoints, proposalUuid: null, assignee: null,
});
/** Every text in the board that reads as hours, for example "0.3h". */
const hours = () => screen.getAllByText(/^[\d.e+-]+h$/).map((element) => element.textContent);

it.each<[string, (number | null)[], string[]]>([
  ["0.1 + 0.2 as 0.3", [0.1, 0.2], ["0.3h", "0.1h", "0.2h"]],
  ["0.7 + 0.1 as 0.8", [0.7, 0.1], ["0.8h", "0.7h", "0.1h"]],
  ["halves as they are", [0.5, 2, null], ["2.5h", "0.5h", "2h"]],
])("shows a column total of %s", (_name, points, shown) => {
  const tasks = points.map((storyPoints, index) => task(`t${index}`, "in_progress", storyPoints));
  render(
    <KanbanBoard projectUuid="p" initialBoard={{ tasks, hiddenDoneCount: 0, doneVisibleDays: 7 }} currentUserUuid="u" openQuestionTasks={new Set()} onTaskSelect={vi.fn()} onPanelClose={vi.fn()} onTaskUnavailable={vi.fn()} />,
  );
  expect(hours()).toEqual(shown);
});

it("shows no total for a column whose cards have no story points", () => {
  render(
    <KanbanBoard projectUuid="p" initialBoard={{ tasks: [task("t0", "in_progress", null), task("t1", "open", 0)], hiddenDoneCount: 0, doneVisibleDays: 7 }} currentUserUuid="u" openQuestionTasks={new Set()} onTaskSelect={vi.fn()} onPanelClose={vi.fn()} onTaskUnavailable={vi.fn()} />,
  );
  expect(screen.queryAllByText(/h$/)).toEqual([]);
});
