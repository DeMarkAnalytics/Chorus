// @vitest-environment jsdom
//
// Task detail panel — what the edit form saves. It sends only the fields the user changed, each
// with the value the form loaded for it, and it keeps the typed text when the server refuses the save.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({ updateFields: vi.fn(), refresh: vi.fn() }));

vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({
  getOpenQuestionTargetsAction: vi.fn(async () => ({ success: true, data: [] })),
  getQuestionRoundsAction: vi.fn(async () => ({ success: true, data: { rounds: [], open: false, pendingRoundUuid: null, viewer: { type: "user", uuid: "u" } } })),
}));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: vi.fn(),
  createTaskAction: vi.fn(),
  updateTaskFieldsAction: mocks.updateFields,
  deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: vi.fn().mockResolvedValue({ success: true, data: [], hasMore: false }),
}));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: vi.fn(), selfCheckCriteriaAction: vi.fn(), resetCriterionAction: vi.fn(),
}));
vi.mock("../[taskUuid]/activity-actions", () => ({ getTaskActivitiesAction: vi.fn().mockResolvedValue({ activities: [] }) }));
vi.mock("../[taskUuid]/source-actions", () => ({
  getTaskSourceAction: vi.fn().mockResolvedValue(null),
  getTaskIdeaSourceAction: vi.fn().mockResolvedValue(null),
}));
vi.mock("../[taskUuid]/dependency-actions", () => ({
  getTaskDependenciesAction: vi.fn().mockResolvedValue({ dependsOn: [], dependedBy: [] }),
  addTaskDependencyAction: vi.fn(),
  removeTaskDependencyAction: vi.fn(),
  getProjectTasksForDependencyAction: vi.fn().mockResolvedValue({ tasks: [] }),
}));
vi.mock("../session-actions", () => ({ getTaskSessionsAction: vi.fn().mockResolvedValue({ success: true, data: [] }) }));
vi.mock("../assign-task-modal", () => ({ AssignTaskModal: () => null }));
vi.mock("@/components/unified-comments", () => ({ UnifiedComments: () => null }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/mention-renderer", () => ({ ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { TASK_STORY_POINTS_MAX, TASK_STORY_POINTS_MIN } from "@/lib/task-story-points";
import { TaskDetailPanel } from "../task-detail-panel";

const criterion = (uuid: string, description: string, marks = {}) => ({
  uuid, description, required: true, sortOrder: 0,
  devStatus: "pending", devEvidence: null, devMarkedAt: null, status: "pending", evidence: null, markedAt: null, ...marks,
});
const task = {
  uuid: "task-1",
  title: "Fix login",
  description: "Loaded text\n",
  status: "open",
  priority: "medium",
  storyPoints: 3,
  isDeploy: false,
  proposalUuid: null as string | null,
  ideaUuid: null as string | null,
  acceptanceCriteriaItems: [
    criterion("c-1", " builds ", { status: "passed", markedAt: "2026-12-01T10:00:00.000Z" }),
    criterion("c-2", "works", { required: false, devStatus: "failed", devMarkedAt: "2026-12-01T09:00:00.000Z" }),
  ],
  assignee: null,
};
/** What the form of `task` sends as loaded, each value only with a change to it. */
const loaded = {
  title: "Fix login",
  description: "Loaded text\n",
  criteria: [
    { uuid: "c-1", description: " builds ", required: true, status: "passed", devStatus: "pending", markedAt: "2026-12-01T10:00:00.000Z", devMarkedAt: null },
    { uuid: "c-2", description: "works", required: false, status: "pending", devStatus: "failed", markedAt: null, devMarkedAt: "2026-12-01T09:00:00.000Z" },
  ],
};

const panel = (shown: typeof task) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <TaskDetailPanel task={shown} projectUuid="project-1" currentUserUuid="user-1" onClose={vi.fn()} />
  </NextIntlClientProvider>
);
const title = () => screen.getByLabelText(en.tasks.titleLabel) as HTMLInputElement;
const description = () => screen.getByLabelText(en.tasks.descriptionLabel) as HTMLTextAreaElement;
const save = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: en.tasks.saveChanges }));
async function edit(shown = task) {
  const user = userEvent.setup();
  const view = render(panel(shown));
  await user.click(screen.getByRole("button", { name: en.common.edit }));
  return { user, view };
}

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  mocks.updateFields.mockResolvedValue({ success: true });
});
afterEach(cleanup);

describe("TaskDetailPanel — saving the edit form", { timeout: 20_000 }, () => {
  it("limits the story points field to the shared range", async () => {
    await edit();
    const points = screen.getByLabelText(en.tasks.storyPointsLabel);
    expect([points.getAttribute("min"), points.getAttribute("max")]).toEqual([String(TASK_STORY_POINTS_MIN), String(TASK_STORY_POINTS_MAX)]);
  });

  it("sends only the title when only the title changed, with what the form loaded", async () => {
    const { user } = await edit();
    await user.clear(title());
    await user.type(title(), "Fix sign-in");
    await save(user);

    await waitFor(() => expect(mocks.updateFields).toHaveBeenCalledTimes(1));
    expect(mocks.updateFields).toHaveBeenCalledWith({ taskUuid: "task-1", projectUuid: "project-1", title: "Fix sign-in", loaded: { title: loaded.title } });
  });

  it("sends the text and the criteria when the user changed them, and nothing else", async () => {
    const { user } = await edit();
    await user.type(description(), "More");
    await user.type(screen.getByDisplayValue("works"), " on a phone");
    await save(user);

    await waitFor(() => expect(mocks.updateFields).toHaveBeenCalledTimes(1));
    expect(mocks.updateFields).toHaveBeenCalledWith({
      taskUuid: "task-1", projectUuid: "project-1", description: "Loaded text\nMore",
      acceptanceCriteriaItems: [{ description: "builds", required: true }, { description: "works on a phone", required: false }],
      loaded: { description: loaded.description, criteria: loaded.criteria },
    });
  });

  it("sends no field and no loaded value when the user changed nothing, whitespace around the text aside", async () => {
    const { user } = await edit();
    await user.type(description(), "  ");
    await save(user);

    await waitFor(() => expect(mocks.updateFields).toHaveBeenCalledWith({ taskUuid: "task-1", projectUuid: "project-1" }));
  });

  it("sends a cleared text as no text, and loads no text as null", async () => {
    const { user, view } = await edit();
    await user.clear(description());
    await save(user);
    await waitFor(() => expect(mocks.updateFields).toHaveBeenCalledWith(expect.objectContaining({ description: null })));

    view.unmount();
    const empty = await edit({ ...task, uuid: "task-2", description: null as unknown as string });
    await empty.user.type(description(), "First text");
    await save(empty.user);
    await waitFor(() => expect(mocks.updateFields).toHaveBeenLastCalledWith(expect.objectContaining({
      taskUuid: "task-2", description: "First text", loaded: { description: null },
    })));
  });

  it("shows that the task changed and keeps the typed text when the save is refused", async () => {
    mocks.updateFields.mockResolvedValue({ success: false, error: "Task changed after it was loaded.", reason: "changedSinceLoaded" });
    const { user } = await edit();
    await user.type(description(), "My long answer");
    await save(user);

    expect(await screen.findByText(en.tasks.changedSinceLoaded)).toBeTruthy();
    expect(description().value).toBe("Loaded text\nMy long answer");
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("keeps the form and the typed text when the task changes while the form is open", async () => {
    const { user, view } = await edit();
    await user.type(description(), "Mine");

    view.rerender(panel({
      ...task, title: "Theirs", description: "Their text",
      acceptanceCriteriaItems: [criterion("c-3", "theirs")],
    }));

    expect(description().value).toBe("Loaded text\nMine");
    expect(title().value).toBe("Fix login");
    await save(user);
    // The save names what this form loaded, so the server can refuse it.
    await waitFor(() => expect(mocks.updateFields).toHaveBeenCalledWith({
      taskUuid: "task-1", projectUuid: "project-1", description: "Loaded text\nMine", loaded: { description: loaded.description },
    }));
  });

  it("closes the form when the panel shows another task", async () => {
    const { view } = await edit();

    view.rerender(panel({ ...task, uuid: "task-2", title: "Other task" }));

    await waitFor(() => expect(screen.queryByLabelText(en.tasks.titleLabel)).toBeNull());
    expect(screen.getByRole("button", { name: en.common.edit })).toBeTruthy();
  });
});

describe("TaskDetailPanel — story points in the header", () => {
  const headerText = (storyPoints: number | null) => {
    render(panel({ ...task, storyPoints } as typeof task));
    const text = screen.getByRole("heading", { name: "Fix login" }).parentElement!.textContent;
    cleanup();
    return text;
  };

  it("shows the hours for an estimate above 0, and nothing for 0 or none", () => {
    const none = headerText(null);
    expect(headerText(3)).toContain("3h");
    expect(none).not.toContain("3h");
    expect(headerText(0)).toBe(none);
  });
});
