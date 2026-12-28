// @vitest-environment jsdom
// An event for the waiting task, sent when its dependency in another project changes, redraws the blocker line.
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({ isMobile: false, fetchBoard: vi.fn(), fetchTasks: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => {
  const router = { refresh: mocks.refresh, replace: vi.fn(), push: vi.fn() };
  const params = new URLSearchParams();
  return { useSearchParams: () => params, useRouter: () => router, usePathname: () => "/projects/p/tasks" };
});
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mocks.isMobile }));
vi.mock("@/hooks/use-open-question-targets", () => ({ useOpenQuestionTargets: () => new Set() }));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("@/components/ui/presence-indicator", () => ({
  PresenceIndicator: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/proposal-filter", () => ({ ProposalFilter: () => null }));
vi.mock("../actions", () => ({
  moveTaskToColumnAction: vi.fn(),
  forceMoveTaskToColumnAction: vi.fn(),
  fetchBoardTasksAction: mocks.fetchBoard,
  fetchTasksAction: mocks.fetchTasks,
}));
vi.mock("../session-actions", () => ({ getBoardWorkerCountsAction: vi.fn(async () => ({ success: false })) }));
vi.mock("../dag-view", () => ({ DagView: () => null }));
vi.mock("../task-detail-panel", () => ({ TaskDetailPanel: () => null }));

import { RealtimeProvider } from "@/contexts/realtime-context";
import { TaskViewToggle } from "../task-view-toggle";

const waiting = (status: string) => ({
  uuid: "waiting", title: "Print the map", description: null, status: "assigned", priority: "medium",
  storyPoints: null, proposalUuid: null, assignee: null,
  dependsOn: [{ uuid: "route", title: "Check the route", status }],
});
const board = (status: string) => ({ tasks: [waiting(status)], hiddenDoneCount: 0, doneVisibleDays: 7 }) as never;

let send: (event: object) => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("EventSource", class {
    onmessage?: (message: { data: string }) => void;
    constructor() { send = (event) => this.onmessage!({ data: JSON.stringify(event) }); }
    close() {}
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each([["board", false], ["phone list", true]])("updates the line on the %s in both directions", async (_view, isMobile) => {
  mocks.isMobile = isMobile;
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <RealtimeProvider projectUuid="p">
        <TaskViewToggle projectUuid="p" initialTasks={[waiting("in_progress")]} initialBoard={board("in_progress")} initialScopeKey="" currentUserUuid="u" />
      </RealtimeProvider>
    </NextIntlClientProvider>,
  );
  await act(async () => {});
  const line = () => screen.queryByText("Blocked by: Check the route");
  expect(line()).toBeTruthy();

  for (const status of ["done", "in_progress"]) {
    mocks.fetchBoard.mockResolvedValue({ success: true, data: board(status) });
    mocks.fetchTasks.mockResolvedValue({ success: true, data: [waiting(status)] });
    await act(async () => {
      send({ companyUuid: "c", projectUuid: "p", entityType: "task", entityUuid: "waiting", action: "updated" });
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(Boolean(line())).toBe(status !== "done");
  }
  expect(mocks.refresh).not.toHaveBeenCalled();
});
