// @vitest-environment jsdom
// A board card shows the task's flag, its unfinished dependencies, or both.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";
import ja from "../../../../../../../messages/ja.json";
import ko from "../../../../../../../messages/ko.json";
import zh from "../../../../../../../messages/zh.json";

const mocks = vi.hoisted(() => ({ fetchBoard: vi.fn(), refetch: null as null | (() => Promise<void>) }));

vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Droppable: ({ children }: { children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <>{children({ innerRef: () => {}, droppableProps: {}, placeholder: null }, { isDraggingOver: false })}</>,
  Draggable: ({ children, draggableId }: { children: (p: unknown, s: unknown) => React.ReactNode; draggableId: string }) =>
    <div data-testid={draggableId}>{children({ draggableProps: {}, dragHandleProps: {} }, { isDragging: false })}</div>,
}));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityTypeEvent: (_: string, refetch: () => Promise<void>) => { mocks.refetch = refetch; },
}));
vi.mock("@/components/ui/presence-indicator", () => ({
  PresenceIndicator: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("../actions", () => ({ moveTaskToColumnAction: vi.fn(), forceMoveTaskToColumnAction: vi.fn(), fetchBoardTasksAction: mocks.fetchBoard }));
vi.mock("../session-actions", () => ({ getBoardWorkerCountsAction: vi.fn(async () => ({ success: false })) }));
vi.mock("../task-detail-panel", () => ({ TaskDetailPanel: () => null }));

import { KanbanBoard } from "../kanban-board";

const REASON = "Waiting for the photos of the new office\nThey arrive next week";
const block = { reason: REASON, waitingOn: null, until: null, pullRequest: null, since: "2030-01-02T08:00:00.000Z", setBy: null };
const dependsOn = [{ uuid: "b1", title: "Pick a photographer", status: "open" }];
const task = {
  uuid: "both", title: "Office page", description: null, status: "assigned", priority: "medium",
  storyPoints: null, proposalUuid: null, assignee: null,
};
const board = (...tasks: object[]) => ({ tasks: tasks as (typeof task)[], hiddenDoneCount: 0, doneVisibleDays: 7 });

function renderBoard(messages: typeof en, locale: string, ...tasks: object[]) {
  render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <KanbanBoard projectUuid="p" initialBoard={board(...tasks)} currentUserUuid="u" openQuestionTasks={new Set()} onTaskSelect={vi.fn()} onPanelClose={vi.fn()} onTaskUnavailable={vi.fn()} />
    </NextIntlClientProvider>,
  );
}
/** The text of the whole element, with the line breaks of a reason. */
const line = (text: string) => (_content: string, node: Element | null) => node?.tagName === "SPAN" && node.textContent === text;

globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
afterEach(cleanup);

describe("blocked cards on the board", () => {
  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("shows both kinds of block on one card, in %s", (locale, raw) => {
    const messages = raw as typeof en;
    renderBoard(messages, locale,
      { ...task, block, dependsOn },
      { ...task, uuid: "flag", block },
      { ...task, uuid: "waits", dependsOn },
      { ...task, uuid: "free", block: null });
    const flagLine = messages.tasks.block.cardReason.replace("{reason}", REASON);
    const waitLine = messages.tasks.blockedBy.replace("{tasks}", "Pick a photographer");
    const shown = (uuid: string) => {
      const card = within(screen.getByTestId(uuid));
      return [card.queryAllByText(line(flagLine)).length, card.queryAllByText(waitLine).length];
    };
    expect(shown("both")).toEqual([1, 1]);
    expect(shown("flag")).toEqual([1, 0]);
    expect(shown("waits")).toEqual([0, 1]);
    expect(shown("free")).toEqual([0, 0]);
  });

  it("cuts the reason to one line and shows all of it in a tooltip", async () => {
    renderBoard(en, "en", { ...task, block });
    const reason = screen.getByText(line(`Blocked: ${REASON}`));
    expect(reason.className).toContain("truncate");
    await userEvent.hover(reason);
    expect((await screen.findByRole("tooltip")).textContent).toBe(REASON);
  });

  it("shows and drops the line when a live event brings the task with or without the flag", async () => {
    renderBoard(en, "en", { ...task, block: null });
    mocks.fetchBoard.mockResolvedValue({ success: true, data: board({ ...task, block }) });
    await act(async () => { await mocks.refetch!(); });
    expect(screen.getByText(line(`Blocked: ${REASON}`))).toBeTruthy();
    mocks.fetchBoard.mockResolvedValue({ success: true, data: board({ ...task, block: null }) });
    await act(async () => { await mocks.refetch!(); });
    expect(screen.getByText("Office page")).toBeTruthy();
    expect(screen.queryByText(/^Blocked:/)).toBeNull();
  });
});

it("names the pull request that a card waits for, as text because the whole card opens the task", () => {
  const pullRequest = { url: "https://github.com/acme/mail-kit/pull/32", name: "acme/mail-kit#32", host: "GitHub", status: "open", problem: null };
  renderBoard(en, "en", { ...task, block: { ...block, pullRequest } }, { ...task, uuid: "plain", block });
  const card = within(screen.getByTestId("both"));
  expect(card.getByText("mail-kit #32")).toBeTruthy();
  expect(card.getByText("Waiting for review")).toBeTruthy();
  expect(card.queryByRole("link")).toBeNull();
  expect(within(screen.getByTestId("plain")).queryByText("Waiting for review")).toBeNull();
});
