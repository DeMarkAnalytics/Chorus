// @vitest-environment jsdom
// "Questions pending" badge on the task kanban, proposal kanban, document grid and idea list cards.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  openTargets: vi.fn(),
  typeListeners: new Map<string, Array<() => void>>(),
}));

vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({
  getOpenQuestionTargetsAction: mocks.openTargets,
}));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityTypeEvent: (type: string, cb: () => void) => {
    mocks.typeListeners.set(type, [...(mocks.typeListeners.get(type) ?? []), cb]);
  },
  useRealtimeEntityEvent: () => {},
}));
vi.mock("@/components/ui/presence-indicator", () => ({
  PresenceIndicator: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/export-dropdown", () => ({ ExportDropdown: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/user-identity-avatar", () => ({ UserIdentityAvatar: () => null }));
vi.mock("@/components/ui/agent-avatar", () => ({ AgentAvatar: () => null }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/app/(dashboard)/projects/[uuid]/proposals/actions", () => ({ fetchProposalsAction: vi.fn(async () => ({ success: false })) }));
vi.mock("@/app/(dashboard)/projects/[uuid]/references-actions", () => ({ listReferencesAction: vi.fn() }));
vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Droppable: ({ children }: { children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <>{children({ innerRef: () => {}, droppableProps: {}, placeholder: null }, { isDraggingOver: false })}</>,
  Draggable: ({ children }: { children: (p: unknown, s: unknown) => React.ReactNode }) =>
    <>{children({ innerRef: () => {}, draggableProps: {}, dragHandleProps: {} }, { isDragging: false })}</>,
}));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("@/app/(dashboard)/projects/[uuid]/tasks/actions", () => ({
  moveTaskToColumnAction: vi.fn(), forceMoveTaskToColumnAction: vi.fn(), fetchBoardTasksAction: vi.fn(async () => ({ success: false })),
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/tasks/session-actions", () => ({
  getBoardWorkerCountsAction: vi.fn(async () => ({ success: false })),
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/tasks/task-detail-panel", () => ({ TaskDetailPanel: () => null }));

import { QuestionsPendingBadge } from "@/components/questions-pending-badge";
import { KanbanBoard } from "@/app/(dashboard)/projects/[uuid]/tasks/kanban-board";
import { ProposalKanban } from "@/app/(dashboard)/projects/[uuid]/proposals/proposal-kanban";
import { DocumentGrid } from "@/app/(dashboard)/projects/[uuid]/documents/document-grid";
import { IdeaCard } from "@/app/(dashboard)/projects/[uuid]/dashboard/idea-card";
import { OpenQuestionIdeasContext } from "@/app/(dashboard)/projects/[uuid]/dashboard/open-question-ideas-context";

const BADGE = messages.questions.pendingBadge;
const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="en" messages={messages}>{ui}</NextIntlClientProvider>);
const openFor = (uuids: string[]) => mocks.openTargets.mockResolvedValue({ success: true, data: uuids });
const card = (title: string) => screen.getByText(title).closest("[data-slot=card]") as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.typeListeners.clear();
});
afterEach(cleanup);

describe("QuestionsPendingBadge", () => {
  it("shows the label as a warning: a person has to answer", () => {
    wrap(<QuestionsPendingBadge />);
    const badge = screen.getByTestId("questions-pending-badge");
    expect(badge.textContent).toBe(BADGE);
    const classes = badge.className.split(" ");
    expect(classes).toEqual(expect.arrayContaining(["border-warning-border", "bg-warning-surface", "text-warning-text"]));
    // The roles change with the theme themselves, and the outline is not switched off.
    expect(classes.filter((name) => /^dark:(?:bg|text|border)-/.test(name) || name === "border-0" || name === "border-transparent")).toEqual([]);
  });
});

describe("task kanban", () => {
  const task = (uuid: string, title: string) => ({
    uuid, title, description: null, status: "in_progress", priority: "medium", storyPoints: null, proposalUuid: null, assignee: null,
  });

  it("badges only the tasks in the open-round set", () => {
    wrap(<KanbanBoard projectUuid="p" initialBoard={{ tasks: [task("t1", "Asked"), task("t2", "Quiet")], hiddenDoneCount: 0, doneVisibleDays: 7 }} currentUserUuid="u" openQuestionTasks={new Set(["t1"])} onTaskSelect={vi.fn()} onPanelClose={vi.fn()} onTaskUnavailable={vi.fn()} />);
    expect(within(card("Asked")).queryByText(BADGE)).toBeTruthy();
    expect(within(card("Quiet")).queryByText(BADGE)).toBeNull();
  });
});

describe("proposal kanban", () => {
  it("badges only the proposals with an open round", async () => {
    openFor(["p1"]);
    const proposal = (uuid: string, title: string) => ({
      uuid, title, description: null, status: "draft", inputType: "idea", inputUuids: [], documentDrafts: [], taskDrafts: [],
      createdByType: "agent", createdBy: null, createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z",
    });
    wrap(<ProposalKanban projectUuid="p" proposals={[proposal("p1", "Asked"), proposal("p2", "Quiet")] as never} />);
    await waitFor(() => expect(within(card("Asked")).queryByText(BADGE)).toBeTruthy());
    expect(mocks.openTargets).toHaveBeenCalledWith("p", "proposal");
    expect(within(card("Quiet")).queryByText(BADGE)).toBeNull();

    // The round was resolved: the next proposal event clears the badge.
    openFor([]);
    await act(async () => mocks.typeListeners.get("proposal")!.forEach((cb) => cb()));
    await waitFor(() => expect(within(card("Asked")).queryByText(BADGE)).toBeNull());
  });
});

describe("document grid", () => {
  it("badges only the documents with an open round", async () => {
    openFor(["d1"]);
    const doc = (uuid: string, title: string) => ({ uuid, title, type: "prd", version: 1, updatedAt: "2026-12-10T00:00:00Z" });
    wrap(<DocumentGrid projectUuid="p" documents={[doc("d1", "Asked"), doc("d2", "Quiet")]} />);
    await waitFor(() => expect(within(card("Asked")).queryByText(BADGE)).toBeTruthy());
    expect(mocks.openTargets).toHaveBeenCalledWith("p", "document");
    expect(within(card("Quiet")).queryByText(BADGE)).toBeNull();
  });
});

describe("idea list", () => {
  const idea = (uuid: string, title: string) => ({
    uuid, title, status: "elaborating", derivedStatus: "elaborating", badgeHint: null, createdAt: "2026-12-10T00:00:00Z",
  });

  it("badges an idea only when the list marks it as having an open round", () => {
    wrap(
      <OpenQuestionIdeasContext.Provider value={new Set(["i1"])}>
        <IdeaCard idea={idea("i1", "Asked")} />
        <IdeaCard idea={idea("i2", "Quiet")} />
      </OpenQuestionIdeasContext.Provider>,
    );
    expect(screen.getAllByText(BADGE)).toHaveLength(1);
    expect(screen.getByText("Asked").parentElement!.textContent).toContain(BADGE);
  });

  it("shows no badge outside a providing list", () => {
    wrap(<IdeaCard idea={idea("i1", "Asked")} />);
    expect(screen.queryByText(BADGE)).toBeNull();
  });
});
