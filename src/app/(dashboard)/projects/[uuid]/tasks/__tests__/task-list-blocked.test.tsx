// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  openPanel: vi.fn(),
  fetchTasks: vi.fn(),
  subscribe: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: mocks.refresh }),
  usePathname: () => "/projects/p/tasks",
}));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: mocks.subscribe }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("@/hooks/use-panel-url", () => ({
  usePanelUrl: () => ({ selectedId: null, openPanel: mocks.openPanel }),
}));
vi.mock("@/hooks/use-open-question-targets", () => ({ useOpenQuestionTargets: () => new Set() }));
vi.mock("@/components/proposal-filter", () => ({ ProposalFilter: () => null }));
vi.mock("../actions", () => ({ fetchTasksAction: mocks.fetchTasks }));
vi.mock("../kanban-board", () => ({ KanbanBoard: () => null }));
vi.mock("../dag-view", () => ({ DagView: () => null }));
vi.mock("../task-detail-panel", () => ({ TaskDetailPanel: () => null }));

import { TaskViewToggle } from "../task-view-toggle";
import type { ComponentProps } from "react";

const task = {
  uuid: "map", title: "Print the trail map", description: null, status: "open",
  priority: "medium", storyPoints: null, proposalUuid: null, assignee: null,
};
const block = {
  reason: "Waiting for the printer", since: "2030-01-02T08:00:00.000Z",
  waitingOn: null, until: null, pullRequest: null, setBy: null,
};
const unfinished = { uuid: "route", title: "Check the trail route", status: "in_progress" };
const ignored = [
  { uuid: "copy", title: "Proofread the trail map", status: "done" },
  { uuid: "permit", title: "Check the trail permit", status: "closed" },
  { hidden: true as const },
];

function list(initialTasks: ComponentProps<typeof TaskViewToggle>["initialTasks"]) {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      <TaskViewToggle
        projectUuid="p"
        initialBoard={{ tasks: [], hiddenDoneCount: 0, doneVisibleDays: 7 }}
        initialTasks={initialTasks}
        currentUserUuid="u"
      />
    </NextIntlClientProvider>
  );
}

function row(title: string) {
  return within(screen.getByRole("heading", { name: title }).closest<HTMLElement>("[data-slot=card]")!);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("shows the manual reason, visible unfinished tasks, both, or neither in each row", () => {
  render(list([
    { ...task, block, dependsOn: ignored },
    { ...task, uuid: "signs", title: "Print trail signs", dependsOn: [unfinished, ...ignored] },
    { ...task, uuid: "guide", title: "Print the guide", block, dependsOn: [unfinished] },
    { ...task, uuid: "notes", title: "Print the field notes", block: null, dependsOn: ignored },
  ]));
  const reason = "Blocked: Waiting for the printer";
  const waiting = "Blocked by: Check the trail route";

  expect(row(task.title).getByText(reason)).toBeTruthy();
  expect(row(task.title).queryByText(/^Blocked by:/)).toBeNull();
  expect(row("Print trail signs").getByText(waiting)).toBeTruthy();
  expect(row("Print trail signs").queryByText(reason)).toBeNull();
  expect(row("Print the guide").getByText(reason)).toBeTruthy();
  expect(row("Print the guide").getByText(waiting)).toBeTruthy();
  expect(row("Print the field notes").queryByText(/^Blocked/)).toBeNull();

  fireEvent.click(row("Print the guide").getByText(reason));
  expect(mocks.openPanel).toHaveBeenCalledWith("guide");
  fireEvent.click(row("Print trail signs").getByText(waiting));
  expect(mocks.openPanel).toHaveBeenCalledWith("signs");
});

it("refreshes the open list when the flag is set, changed, or cleared", async () => {
  render(list([task]));
  for (const change of [block, { ...block, reason: "Waiting for new ink" }, null]) {
    const [entityType, onEvent] = mocks.subscribe.mock.lastCall!;
    expect(entityType).toBe("task");
    mocks.fetchTasks.mockResolvedValueOnce({ success: true, data: [{ ...task, block: change }] });
    await act(async () => onEvent({ projectUuid: "p", entityUuid: task.uuid, action: "updated" }));

    const reason = row(task.title).queryByText(/^Blocked:/);
    expect(reason?.textContent ?? null).toBe(change ? `Blocked: ${change.reason}` : null);
  }
  expect(mocks.fetchTasks).toHaveBeenCalledTimes(3);
});

it("names the pull request that a row waits for, as text because the whole row opens the task", () => {
  const pullRequest = { url: "https://github.com/acme/mail-kit/pull/32", name: "acme/mail-kit#32", host: "GitHub", status: "changes_requested" as const, problem: null };
  render(list([{ ...task, block: { ...block, pullRequest } }]));
  expect(row(task.title).getByText("Changes requested")).toBeTruthy();
  expect(row(task.title).queryByRole("link")).toBeNull();
  fireEvent.click(row(task.title).getByText("mail-kit #32"));
  expect(mocks.openPanel).toHaveBeenCalledWith("map");
});
