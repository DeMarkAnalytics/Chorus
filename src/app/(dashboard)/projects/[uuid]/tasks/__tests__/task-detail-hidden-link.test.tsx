// @vitest-environment jsdom
// The Dependencies section of the task panel, with linked tasks in a project the viewer cannot access.
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({ dependencies: vi.fn() }));

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: vi.fn(),
  verifyTaskAction: vi.fn(),
  createTaskAction: vi.fn(),
  updateTaskFieldsAction: vi.fn(),
  deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: vi.fn().mockResolvedValue({ success: true, data: [], hasMore: false }),
}));
vi.mock("@/app/(dashboard)/pending/actions", () => ({ getTaskAcceptanceScopeAction: vi.fn() }));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: vi.fn(), selfCheckCriteriaAction: vi.fn(), resetCriterionAction: vi.fn(),
}));
vi.mock("../[taskUuid]/activity-actions", () => ({ getTaskActivitiesAction: vi.fn().mockResolvedValue({ activities: [] }) }));
vi.mock("../[taskUuid]/source-actions", () => ({
  getTaskSourceAction: vi.fn().mockResolvedValue(null),
  getTaskIdeaSourceAction: vi.fn().mockResolvedValue(null),
}));
vi.mock("../[taskUuid]/dependency-actions", () => ({
  getTaskDependenciesAction: mocks.dependencies,
  addTaskDependencyAction: vi.fn(),
  removeTaskDependencyAction: vi.fn(),
  getProjectTasksForDependencyAction: vi.fn().mockResolvedValue({ tasks: [] }),
}));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("../session-actions", () => ({ getTaskSessionsAction: vi.fn().mockResolvedValue({ success: true, data: [] }) }));
vi.mock("../assign-task-modal", () => ({ AssignTaskModal: () => null }));
vi.mock("@/components/unified-comments", () => ({ UnifiedComments: () => null }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/mention-renderer", () => ({ ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { HIDDEN_TASK_LINK } from "@/lib/task-links";
import { TaskDetailPanel } from "../task-detail-panel";

const task = {
  uuid: "task-1", title: "Ship badge", description: null, status: "open", priority: "medium",
  storyPoints: null, proposalUuid: null, ideaUuid: null, assignee: null,
};

beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

it("shows a neutral line without a status or a remove button for a link the viewer cannot access", async () => {
  mocks.dependencies.mockResolvedValue({
    dependsOn: [HIDDEN_TASK_LINK, { uuid: "a", title: "Visible upstream", status: "open" }],
    dependedBy: [HIDDEN_TASK_LINK],
  });
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <TaskDetailPanel task={task} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} />
    </NextIntlClientProvider>,
  );
  const lines = await screen.findAllByText("A task in a project you can't access");
  expect(lines).toHaveLength(2);
  const row = (element: HTMLElement) => element.closest(".bg-background")!;
  for (const line of lines) {
    expect(row(line).textContent).toBe("A task in a project you can't access");
    expect(row(line).querySelector("button")).toBeNull();
  }
  const visible = row(screen.getByText("Visible upstream"));
  expect(visible.textContent).toBe("Visible upstreamOpen");
  expect(visible.querySelector("button")).not.toBeNull();
});
