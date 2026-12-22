// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/projects/p/tasks",
}));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
// Mobile renders the list view.
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/hooks/use-panel-url", () => ({
  usePanelUrl: () => ({ selectedId: null, openPanel: vi.fn(), closePanel: vi.fn() }),
}));
vi.mock("@/hooks/use-open-question-targets", () => ({ useOpenQuestionTargets: () => new Set(["t1"]) }));
vi.mock("@/components/proposal-filter", () => ({ ProposalFilter: () => null }));
vi.mock("../kanban-board", () => ({ KanbanBoard: () => null }));
vi.mock("../dag-view", () => ({ DagView: () => null }));
vi.mock("../task-detail-panel", () => ({ TaskDetailPanel: () => null }));

import { TaskViewToggle } from "../task-view-toggle";

const task = (uuid: string, title: string) => ({
  uuid, title, description: null, status: "in_progress", priority: "medium", storyPoints: null, proposalUuid: null, assignee: null,
});

describe("TaskViewToggle list view", () => {
  it("badges only the tasks with an open question round", () => {
    render(<TaskViewToggle initialBoard={{ tasks: [], hiddenDoneCount: 0, doneVisibleDays: 7 }} projectUuid="p" initialTasks={[task("t1", "Asked"), task("t2", "Quiet")] as never} currentUserUuid="u" />);
    const card = (title: string) => screen.getByText(title).closest("[data-slot=card]") as HTMLElement;
    expect(within(card("Asked")).queryByTestId("questions-pending-badge")).toBeTruthy();
    expect(within(card("Quiet")).queryByTestId("questions-pending-badge")).toBeNull();
  });
});
