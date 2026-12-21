// @vitest-environment jsdom
//
// Task detail: the assignee box is the reassign trigger (replaces the footer Assign button).
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";
import { ProjectAccessProvider, type ProjectAccessLevel } from "@/contexts/project-access-context";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
if (typeof Element !== "undefined" && !Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
}

vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({
  getQuestionRoundsAction: vi.fn().mockResolvedValue({ success: true, data: { rounds: [], open: false, pendingRoundUuid: null, viewer: { type: "user", uuid: "user-1" } } }),
  answerQuestionRoundAction: vi.fn(), resolveQuestionRoundAction: vi.fn(), withdrawQuestionRoundAction: vi.fn(),
}));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: vi.fn(), createTaskAction: vi.fn(), updateTaskFieldsAction: vi.fn(), deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: vi.fn().mockResolvedValue({ success: true, data: [] }),
}));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: vi.fn(), selfCheckCriteriaAction: vi.fn(), resetCriterionAction: vi.fn(),
}));
vi.mock("../[taskUuid]/activity-actions", () => ({ getTaskActivitiesAction: vi.fn().mockResolvedValue({ activities: [] }) }));
vi.mock("../[taskUuid]/source-actions", () => ({ getTaskSourceAction: vi.fn(), getTaskIdeaSourceAction: vi.fn() }));
vi.mock("../[taskUuid]/dependency-actions", () => ({
  getTaskDependenciesAction: vi.fn().mockResolvedValue({ dependsOn: [], dependedBy: [] }),
  addTaskDependencyAction: vi.fn(), removeTaskDependencyAction: vi.fn(),
  getProjectTasksForDependencyAction: vi.fn().mockResolvedValue({ tasks: [] }),
}));
vi.mock("../session-actions", () => ({ getTaskSessionsAction: vi.fn().mockResolvedValue({ success: true, data: [] }) }));
vi.mock("../assign-task-modal", () => ({ AssignTaskModal: () => <div data-testid="assign-modal" /> }));
vi.mock("@/components/unified-comments", () => ({ UnifiedComments: () => <div data-testid="comments" /> }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/mention-renderer", () => ({ ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/agent-presence", () => ({ AssigneeInstanceLine: () => null }));

import { TaskDetailPanel } from "../task-detail-panel";

const baseTask = {
  uuid: "task-1", title: "Reassign task", description: "Body", status: "assigned", priority: "medium",
  storyPoints: null, proposalUuid: null as string | null, ideaUuid: null as string | null, acceptanceCriteriaItems: [],
  assignee: { type: "agent", uuid: "agent-1", name: "Homer", assignedAt: "2026-12-21T22:35:10.296Z", assignedBy: null },
};

function renderPanel(status = "assigned", level: ProjectAccessLevel = "editor", assignee: typeof baseTask.assignee | null = baseTask.assignee) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ProjectAccessProvider accessLevel={level}>
        <TaskDetailPanel task={{ ...baseTask, status, assignee }} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} />
      </ProjectAccessProvider>
    </NextIntlClientProvider>,
  );
}

const reassignButton = () => screen.queryByRole("button", { name: en.common.reassign });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("TaskDetailPanel assignee reassign trigger", () => {
  it("opens the assign modal when an editor clicks the assignee box", async () => {
    renderPanel();
    expect(screen.queryByTestId("assign-modal")).toBeNull();
    await userEvent.click(reassignButton()!);
    expect(screen.getByTestId("assign-modal")).toBeTruthy();
  });

  it("labels the trigger Assign on an unassigned task", async () => {
    renderPanel("open", "editor", null);
    const trigger = screen.getByRole("button", { name: en.common.assign });
    expect(trigger.textContent).toContain(en.common.unassigned);
    await userEvent.click(trigger);
    expect(screen.getByTestId("assign-modal")).toBeTruthy();
  });

  it.each(["done", "closed"])("renders a non-clickable assignee box on a %s task", (status) => {
    renderPanel(status);
    expect(reassignButton()).toBeNull();
    expect(screen.getByText("Homer")).toBeTruthy();
  });

  it("renders a non-clickable assignee box for a viewer", () => {
    renderPanel("assigned", "viewer");
    expect(reassignButton()).toBeNull();
    expect(screen.getByText("Homer")).toBeTruthy();
  });

  it("no longer renders a footer Assign button next to an assigned task's Reassign box", () => {
    renderPanel();
    expect(screen.queryByRole("button", { name: en.common.assign })).toBeNull();
    expect(screen.getAllByRole("button", { name: en.common.reassign })).toHaveLength(1);
  });

  it("keeps the assignedAt timestamp on the Agent line", () => {
    renderPanel();
    expect(screen.getByText(/^Agent • .*2026/)).toBeTruthy();
  });
});
